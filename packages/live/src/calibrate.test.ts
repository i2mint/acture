import { describe, expect, it } from 'vitest';
import { calibrate } from './calibrate.js';
import { createLiveMapper } from './mapping.js';
import type { LiveBinding, LiveEvent, UserLiveMap } from './types.js';

const HOUR = 3_600_000;
const bindings: LiveBinding[] = [
  { on: ['next', 'go'], command: 'routine.next' },
  { on: 'stop', command: 'routine.stop', minScore: 0.6 },
];
const at = (label: string, score: number, t: number, source = 'voice'): LiveEvent => ({ source, label, score, t });
/** Detections far enough apart that each is its own firing. */
const spaced = (label: string, scores: number[], source?: string) => scores.map((s, i) => at(label, s, i * 10_000, source));
const run = (trace: LiveEvent[], extra: Partial<Parameters<typeof calibrate>[1]> = {}) =>
  calibrate(trace, { bindings, targetFaPerHour: 1, durationMs: HOUR, ...extra });

describe('calibrate', () => {
  it('raises a threshold just enough to meet the target', () => {
    const result = run(spaced('next', [0.55, 0.62, 0.705, 0.9]));
    expect(result.tuning).toEqual([{ label: 'next', source: 'voice', minScore: 0.71 }]);
    expect(result.labels).toEqual([{ label: 'next', source: 'voice', fired: 4, minScore: 0.71, firedAfter: 1, met: true }]);
  });

  it('proposes nothing for a label within its allowance, and ignores labels no binding takes', () => {
    const result = run([...spaced('next', [0.8]), ...spaced('banana', [0.99, 0.99, 0.99])]);
    expect(result).toMatchObject({ tuning: [], labels: [{ label: 'next', fired: 1, met: true }] });
    expect(result.labels).toHaveLength(1);
  });

  it('allows as many as the target and the length of the trace make', () => {
    const trace = spaced('next', [0.55, 0.65, 0.75, 0.85]);
    expect(run(trace, { targetFaPerHour: 2, durationMs: 2 * HOUR }).tuning).toEqual([]);
    expect(run(trace, { targetFaPerHour: 2 }).tuning[0]!.minScore).toBeCloseTo(0.66);
    expect(run(trace, { targetFaPerHour: 0 }).tuning[0]!.minScore).toBeCloseTo(0.86);
  });

  it('counts firings as the gate does: a burst is one', () => {
    const burst = [0, 100, 200].map((t) => at('next', 0.9, t));
    expect(run(burst)).toMatchObject({ tuning: [], labels: [{ fired: 1 }] });
  });

  it('keeps each source to its own threshold, and the proposal holds in the app', () => {
    const trace = [...spaced('next', [0.55, 0.65, 0.75]), ...spaced('next', [0.95], 'hand')];
    const { tuning } = run(trace);
    expect(tuning).toEqual([{ label: 'next', source: 'voice', minScore: 0.66 }]);
    const mapper = createLiveMapper(bindings, { userMap: { version: 1, tuning } });
    expect(trace.filter((e) => mapper(e).length > 0).map((e) => [e.source, e.score])).toEqual([['voice', 0.75], ['hand', 0.95]]);
  });

  it('never goes under a threshold already in force, and keeps the user’s other settings', () => {
    const userMap: UserLiveMap = { version: 1, tuning: [{ label: 'stop', source: 'voice', minScore: 0.8, cooldownMs: 5 }] };
    const { tuning } = run(spaced('stop', [0.85, 0.82, 0.3]), { userMap });
    expect(tuning).toEqual([{ label: 'stop', source: 'voice', minScore: 0.83, cooldownMs: 5 }]);
  });

  it('reads tuning in the order the gate does: the source’s own entry wins', () => {
    const own = { label: 'next', source: 'voice', minScore: 0.5 };
    const general = { label: 'next', minScore: 0.9 };
    for (const tuning of [[own, general], [general, own]]) {
      expect(run(spaced('next', [0.55, 0.62, 0.7]), { userMap: { version: 1, tuning } }).tuning[0]!.minScore).toBe(0.63);
    }
  });

  it('never loosens the stricter of two bindings on one label', () => {
    const two: LiveBinding[] = [{ on: 'next', command: 'a' }, { on: 'next', command: 'b', minScore: 0.9 }];
    expect(run(spaced('next', [0.55, 0.6, 0.65]), { bindings: two }).tuning[0]!.minScore).toBe(0.9);
  });

  it('counts under the app’s gate and the user’s own triggers', () => {
    expect(run(spaced('next', [0.55, 0.6]), { gate: { minScore: 0.7 } })).toMatchObject({ tuning: [], labels: [{ fired: 0 }] });
    expect(run(spaced('next', [0.75, 0.8]), { gate: { minScore: 0.7 } }).tuning[0]!.minScore).toBe(0.76);
    const userMap: UserLiveMap = { version: 1, overrides: { 'routine.next': { kind: 'replace', triggers: [{ on: 'vai' }] } } };
    expect(run([...spaced('next', [0.9, 0.9]), ...spaced('vai', [0.55, 0.6])], { userMap }).tuning).toEqual([{ label: 'vai', source: 'voice', minScore: 0.56 }]);
  });

  it('counts every firing, also ones the app would fold into one command', () => {
    const quick: LiveBinding[] = [{ on: 'next', command: 'a', cooldownMs: 0, graceMs: 0 }];
    expect(run([at('next', 0.9, 0), at('next', 0.9, 100)], { bindings: quick }).labels[0]!.fired).toBe(2);
  });

  it('keeps a setting of the user’s for every source out of the source’s entry', () => {
    const userMap: UserLiveMap = { version: 1, tuning: [{ label: 'next', cooldownMs: 5 }] };
    expect(run(spaced('next', [0.55, 0.6]), { userMap }).tuning).toEqual([{ label: 'next', source: 'voice', minScore: 0.56 }]);
  });

  it('replays each recording on its own, and refuses two joined into one', () => {
    const early = [at('next', 0.55, 3 * HOUR)];
    const later = spaced('next', [0.9, 0.9, 0.9, 0.9, 0.9]);
    const result = calibrate([early, later], { bindings, targetFaPerHour: 0.5, durationMs: 6 * HOUR });
    expect(result.labels[0]!.fired).toBe(6);
    expect(result.tuning[0]!.minScore).toBe(0.91);
    expect(() => run([...early, ...later])).toThrow('its own list');
    expect(() => run([at('next', 0.9, 30_000), at('next', 0.9, 0)])).not.toThrow(); // a late report
  });

  it('says so when no threshold is enough', () => {
    const result = run(spaced('next', [1, 1, 1]));
    expect(result).toMatchObject({ tuning: [], labels: [{ fired: 3, firedAfter: 3, met: false }] });
  });

  it('says whether the trace is long enough to mean the target', () => {
    expect(run([], { durationMs: 2.9 * HOUR }).enoughAudio).toBe(false);
    expect(run([], { durationMs: 3 * HOUR }).enoughAudio).toBe(true);
    expect(run([], { targetFaPerHour: 0, durationMs: 100 * HOUR }).enoughAudio).toBe(false);
  });

  it('refuses numbers that mean nothing', () => {
    for (const bad of [{ targetFaPerHour: -1 }, { targetFaPerHour: NaN }, { durationMs: 0 }, { durationMs: Infinity }, { step: 0 }, { step: 0.0001 }]) {
      expect(() => run([], bad)).toThrow(RangeError);
    }
  });
});
