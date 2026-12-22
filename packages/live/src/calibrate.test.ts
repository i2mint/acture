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

  it('says so when no threshold is enough', () => {
    const result = run(spaced('next', [1, 1, 1]));
    expect(result).toMatchObject({ tuning: [], labels: [{ fired: 3, firedAfter: 3, met: false }] });
  });

  it('says whether the trace is long enough to mean the target', () => {
    expect(run([], { durationMs: HOUR }).enoughAudio).toBe(false);
    expect(run([], { durationMs: 3 * HOUR }).enoughAudio).toBe(true);
    expect(run([], { targetFaPerHour: 0, durationMs: 100 * HOUR }).enoughAudio).toBe(false);
  });

  it('refuses numbers that mean nothing', () => {
    for (const bad of [{ targetFaPerHour: -1 }, { targetFaPerHour: NaN }, { durationMs: 0 }, { durationMs: Infinity }, { step: 0 }]) {
      expect(() => run([], bad)).toThrow(RangeError);
    }
  });
});
