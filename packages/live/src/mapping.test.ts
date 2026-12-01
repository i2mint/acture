import { describe, expect, it } from 'vitest';
import {
  createLiveMapper,
  detectConflicts,
  paramsFor,
  resolveBindings,
  sanitizeUserMap,
  vocabulary,
} from './mapping.js';
import type { LiveBinding, LiveEvent } from './types.js';

const ev = (label: string, t: number, score = 1, source = 'voice', values?: Record<string, number>): LiveEvent =>
  values ? { source, label, t, score, values } : { source, label, t, score };

const fired = (m: ReturnType<typeof createLiveMapper>, events: LiveEvent[]): string[] =>
  events.flatMap((e) => m(e).map((d) => `${d.command}@${d.event.t}`));

const transport: LiveBinding[] = [
  { on: 'play', command: 'player.play' },
  { on: 'pause', command: 'player.pause' },
  { on: ['next', 'skip'], command: 'player.next' },
  { on: 'previous', command: 'player.previous' },
];

describe('createLiveMapper: one-shot detections (keywords)', () => {
  it('fires on the leading edge and dedupes hits of the same utterance', () => {
    const m = createLiveMapper(transport);
    expect(fired(m, [ev('next', 0), ev('next', 100), ev('next', 250)])).toEqual(['player.next@0']);
  });

  it('fires again for a new utterance after the cooldown', () => {
    const m = createLiveMapper(transport);
    expect(fired(m, [ev('next', 0), ev('next', 1500)])).toEqual(['player.next@0', 'player.next@1500']);
  });

  it('holds back a second utterance inside the cooldown', () => {
    const m = createLiveMapper(transport);
    expect(fired(m, [ev('next', 0), ev('next', 600)])).toEqual(['player.next@0']);
  });

  it('ignores scores below the threshold', () => {
    const m = createLiveMapper(transport);
    expect(fired(m, [ev('play', 0, 0.3)])).toEqual([]);
    expect(fired(m, [ev('play', 10, 0.6)])).toEqual(['player.play@10']);
  });

  it('matches synonyms and different commands independently', () => {
    const m = createLiveMapper(transport);
    expect(fired(m, [ev('skip', 0), ev('pause', 50)])).toEqual(['player.next@0', 'player.pause@50']);
  });

  it('ignores labels nothing is bound to', () => {
    expect(fired(createLiveMapper(transport), [ev('banana', 0)])).toEqual([]);
  });

  it('respects a binding source restriction', () => {
    const m = createLiveMapper([{ on: 'next', source: 'hand', command: 'player.next' }]);
    expect(fired(m, [ev('next', 0, 1, 'voice'), ev('next', 10, 1, 'hand')])).toEqual(['player.next@10']);
  });
});

describe('createLiveMapper: frame-wise detections (gestures)', () => {
  const swipe: LiveBinding = {
    on: 'open_palm',
    source: 'hand',
    command: 'player.pause',
    minScore: 0.8,
    releaseScore: 0.6,
    holdMs: 300,
  };
  const frames = (scores: number[], dt = 100, label = 'open_palm') =>
    scores.map((s, i) => ev(label, i * dt, s, 'hand'));

  it('dwell: fires only after the label has been present for holdMs', () => {
    const m = createLiveMapper([swipe]);
    expect(fired(m, frames([0.9, 0.9, 0.9, 0.9, 0.9]))).toEqual(['player.pause@300']);
  });

  it('a short flash shorter than the dwell does not fire', () => {
    const m = createLiveMapper([swipe]);
    expect(fired(m, frames([0.9, 0.9, 0.2, 0.2, 0.9]))).toEqual([]);
  });

  it('hysteresis: a dip between release and on thresholds keeps presence', () => {
    const m = createLiveMapper([swipe]);
    // 0.7 is below minScore (0.8) but above releaseScore (0.6): still present.
    expect(fired(m, frames([0.9, 0.7, 0.7, 0.7]))).toEqual(['player.pause@300']);
  });

  it('fires once per presence, however long it is held', () => {
    const m = createLiveMapper([{ ...swipe, cooldownMs: 0 }]);
    expect(fired(m, frames(Array(30).fill(0.95)))).toEqual(['player.pause@300']);
  });

  it('release then re-present fires again', () => {
    const m = createLiveMapper([{ ...swipe, cooldownMs: 0 }]);
    const seq = [...frames([0.9, 0.9, 0.9, 0.9]), ...frames([0.1], 100).map((e) => ({ ...e, t: 400 })),
      ...frames([0.9, 0.9, 0.9, 0.9]).map((e) => ({ ...e, t: e.t + 500 }))];
    expect(fired(m, seq)).toEqual(['player.pause@300', 'player.pause@800']);
  });

  it('grace: tracking loss longer than graceMs ends the presence', () => {
    const m = createLiveMapper([{ ...swipe, graceMs: 150, cooldownMs: 0 }]);
    // present at 0..100, gap until 400 (> grace), so the dwell restarts at 400.
    const seq = [ev('open_palm', 0, 0.9, 'hand'), ev('open_palm', 100, 0.9, 'hand'),
      ev('open_palm', 400, 0.9, 'hand'), ev('open_palm', 500, 0.9, 'hand'), ev('open_palm', 600, 0.9, 'hand'), ev('open_palm', 700, 0.9, 'hand')];
    expect(fired(m, seq)).toEqual(['player.pause@700']);
  });
});

describe('createLiveMapper: arbitration and params', () => {
  it('the same command from two sources within dedupMs dispatches once', () => {
    const m = createLiveMapper([
      { on: 'next', source: 'voice', command: 'player.next' },
      { on: 'swipe_left', source: 'hand', command: 'player.next' },
    ]);
    expect(fired(m, [ev('next', 0), ev('swipe_left', 200, 1, 'hand')])).toEqual(['player.next@0']);
  });

  it('dedupMs: 0 lets both through', () => {
    const m = createLiveMapper(
      [
        { on: 'next', source: 'voice', command: 'player.next' },
        { on: 'swipe_left', source: 'hand', command: 'player.next' },
      ],
      { dedupMs: 0 },
    );
    expect(fired(m, [ev('next', 0), ev('swipe_left', 200, 1, 'hand')])).toHaveLength(2);
  });

  it('paramsFrom reads event values, score and time over static params', () => {
    const b: LiveBinding = {
      on: 'tempo',
      command: 'player.rate',
      params: { mode: 'follow', rate: 1 },
      paramsFrom: { rate: 'speed', confidence: '$score', at: '$t', missing: 'nope' },
    };
    expect(paramsFor(b, ev('tempo', 42, 0.8, 'motion', { speed: 1.25 }))).toEqual({
      mode: 'follow',
      rate: 1.25,
      confidence: 0.8,
      at: 42,
    });
  });

  it('global gate defaults apply to bindings without their own', () => {
    const m = createLiveMapper(transport, { gate: { minScore: 0.9 } });
    expect(fired(m, [ev('play', 0, 0.8)])).toEqual([]);
  });

  it('reset forgets presence and cooldowns', () => {
    const m = createLiveMapper(transport);
    fired(m, [ev('next', 0)]);
    m.reset();
    expect(fired(m, [ev('next', 100)])).toEqual(['player.next@100']);
  });
});

describe('user map', () => {
  it('replace, add and remove apply per command; untouched commands keep their bindings', () => {
    const out = resolveBindings(transport, {
      version: 1,
      overrides: {
        'player.play': { kind: 'replace', triggers: [{ on: 'go' }] },
        'player.next': { kind: 'add', triggers: [{ on: 'onward' }] },
        'player.previous': { kind: 'remove' },
      },
    });
    expect(out.map((b) => [b.command, b.on])).toEqual([
      ['player.play', 'go'],
      ['player.pause', 'pause'],
      ['player.next', ['next', 'skip']],
      ['player.next', 'onward'],
    ]);
  });

  it('an override can bind a command the developer left unbound', () => {
    const out = resolveBindings(transport, {
      version: 1,
      overrides: { 'player.restart': { kind: 'add', triggers: [{ on: 'again' }] } },
    });
    expect(out.at(-1)).toEqual({ on: 'again', command: 'player.restart' });
  });

  it('per-label tuning raises a threshold for one word only', () => {
    const m = createLiveMapper(transport, {
      userMap: { version: 1, tuning: [{ label: 'pause', minScore: 0.9 }] },
    });
    expect(fired(m, [ev('pause', 0, 0.8), ev('play', 10, 0.8)])).toEqual(['player.play@10']);
  });

  it('vocabulary follows the user map', () => {
    const out = resolveBindings(transport, {
      version: 1,
      overrides: { 'player.play': { kind: 'replace', triggers: [{ on: 'go' }] } },
    });
    expect(vocabulary(out).sort()).toEqual(['go', 'next', 'pause', 'previous', 'skip']);
  });

  it('detectConflicts reports a word bound to two commands', () => {
    const out = resolveBindings(transport, {
      version: 1,
      overrides: { 'player.pause': { kind: 'add', triggers: [{ on: 'next' }] } },
    });
    expect(detectConflicts(out)).toEqual([
      { label: 'next', source: undefined, commands: ['player.pause', 'player.next'] },
    ]);
  });
});

describe('review regressions', () => {
  it('tuning one synonym leaves the other alone', () => {
    const m = createLiveMapper([{ on: ['pause', 'stop'], command: 'player.pause' }], {
      userMap: { version: 1, tuning: [{ label: 'stop', minScore: 0.95 }] },
    });
    expect(fired(m, [ev('pause', 0, 0.9)])).toEqual(['player.pause@0']);
    expect(fired(m, [ev('stop', 5000, 0.9)])).toEqual([]);
  });

  it('source-specific tuning does not touch another source', () => {
    const m = createLiveMapper([{ on: 'stop', command: 'player.pause' }], {
      userMap: { version: 1, tuning: [{ label: 'stop', source: 'voice', minScore: 0.95 }] },
    });
    expect(fired(m, [ev('stop', 0, 0.9, 'voice'), ev('stop', 5000, 0.9, 'hand')])).toEqual(['player.pause@5000']);
  });

  it('gate state is per source: one source does not release another', () => {
    const m = createLiveMapper([{ on: 'next', command: 'player.next', holdMs: 200, minScore: 0.8 }]);
    const seq = [0, 100, 200, 300].flatMap((t) => [ev('next', t, 0.9, 'hand'), ev('next', t + 1, 0.1, 'voice')]);
    expect(fired(m, seq)).toEqual(['player.next@200']);
  });

  it('a user replace inherits source, params and gate settings', () => {
    const out = resolveBindings(
      [{ on: 'faster', source: 'voice', command: 'rate', params: { delta: 0.1 }, minScore: 0.7 }],
      { version: 1, overrides: { rate: { kind: 'replace', triggers: [{ on: 'quicker' }] } } },
    );
    expect(out).toEqual([{ on: 'quicker', source: 'voice', command: 'rate', params: { delta: 0.1 }, minScore: 0.7 }]);
  });

  it('a stamp from another clock (earlier than the last fire) is not read as inside the cooldown', () => {
    const m = createLiveMapper([{ on: 'next', command: 'player.next' }]);
    expect(fired(m, [ev('next', 1.7e12, 1, 'midi'), ev('next', 50_000, 1, 'voice')])).toHaveLength(2);
  });

  it('an app-level releaseScore survives a binding or tuning that sets minScore', () => {
    const m = createLiveMapper([{ on: 'palm', command: 'player.pause', minScore: 0.8, cooldownMs: 0 }], {
      gate: { releaseScore: 0.3 },
    });
    expect(fired(m, [0.9, 0.6, 0.9, 0.6, 0.9].map((s, i) => ev('palm', i * 100, s, 'hand')))).toHaveLength(1);
  });

  it('sanitizeUserMap keeps good entries and reports bad ones, never throws', () => {
    const { map, problems } = sanitizeUserMap({
      version: 1,
      overrides: {
        a: { kind: 'replace' },
        b: { kind: 'explode', triggers: [] },
        c: { kind: 'add', triggers: [{ on: 'go' }] },
        d: { kind: 'remove' },
      },
      tuning: [{ minScore: 1 }, { label: 'x', minScore: 0.9 }],
    });
    expect(Object.keys(map.overrides ?? {})).toEqual(['c', 'd']);
    expect(map.tuning).toEqual([{ label: 'x', minScore: 0.9 }]);
    expect(problems).toHaveLength(3);
    expect(sanitizeUserMap({ version: 2 }).map).toEqual({ version: 1 });
    expect(sanitizeUserMap('garbage').problems).toHaveLength(1);
  });

  it('vocabulary per source includes source-free bindings only', () => {
    const b: LiveBinding[] = [
      { on: 'next', source: 'voice', command: 'n' },
      { on: 'thumbs_up', source: 'hand', command: 'p' },
      { on: 'stop', command: 's' },
    ];
    expect(vocabulary(b, { source: 'voice' })).toEqual(['next', 'stop']);
  });
});

describe('verification regressions', () => {
  it('an occurrence id fires once; a late unfired re-report with a passing score fires', () => {
    const m = createLiveMapper([{ on: 'next', command: 'n', minScore: 0.85 }]);
    const e = (t: number, score: number, id: string): LiveEvent => ({ source: 'voice', label: 'next', score, t, id });
    expect(fired(m, [e(0, 0.7, 'a'), e(1200, 0.7, 'b'), e(0, 0.92, 'a'), e(1200, 0.92, 'b'), e(0, 0.95, 'a')]))
      .toEqual(['n@0', 'n@1200']);
  });

  it('a late event without an id is ignored', () => {
    const m = createLiveMapper([{ on: 'next', command: 'n' }]);
    expect(fired(m, [ev('next', 2000), ev('next', 100)])).toEqual(['n@2000']);
  });

  it('cross-source dedup is symmetric (a gesture stamped just before, processed after)', () => {
    const m = createLiveMapper([
      { on: 'next', source: 'voice', command: 'n' },
      { on: 'swipe', source: 'hand', command: 'n' },
    ]);
    expect(fired(m, [ev('next', 1000), ev('swipe', 990, 1, 'hand')])).toEqual(['n@1000']);
  });

  it('null or out-of-range gate settings from JSON are dropped, not obeyed', () => {
    const { map, problems } = sanitizeUserMap({ version: 1, tuning: [{ label: 'pause', minScore: null, cooldownMs: -5 }] });
    expect(map.tuning).toEqual([{ label: 'pause' }]);
    expect(problems).toHaveLength(1);
    const m = createLiveMapper([{ on: 'pause', command: 'p', minScore: null as unknown as number }], { userMap: map });
    expect(fired(m, [ev('pause', 0, 0.05)])).toEqual([]);
  });

  it('a user trigger inherits source only when the developer bindings agree; "*" means any', () => {
    const dev: LiveBinding[] = [
      { on: 'next', source: 'voice', command: 'n' },
      { on: 'swipe', source: 'hand', command: 'n' },
      { on: 'stop', source: 'voice', command: 'p' },
    ];
    const out = resolveBindings(dev, {
      version: 1,
      overrides: {
        n: { kind: 'add', triggers: [{ on: 'wave' }] },
        p: { kind: 'replace', triggers: [{ on: 'halt' }, { on: 'fist', source: '*' }] },
      },
    });
    expect(out.find((b) => b.on === 'wave')?.source).toBeUndefined();
    expect(out.find((b) => b.on === 'halt')?.source).toBe('voice');
    expect(out.find((b) => b.on === 'fist')?.source).toBeUndefined();
  });
});

describe('replay', () => {
  it('the same trace gives the same decisions (event time only, no wall clock)', () => {
    const trace = [ev('next', 0), ev('next', 100), ev('pause', 2000), ev('play', 5000)];
    const a = fired(createLiveMapper(transport), trace);
    const b = fired(createLiveMapper(transport), trace);
    expect(a).toEqual(b);
    expect(a).toEqual(['player.next@0', 'player.pause@2000', 'player.play@5000']);
  });
});
