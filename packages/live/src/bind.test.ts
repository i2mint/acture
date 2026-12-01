import { describe, expect, it, vi } from 'vitest';
import { createRegistry, defineCommand, ok } from 'acture';
import { bindLive } from './bind.js';
import { pushSource, replaySource } from './sources.js';
import type { LiveSource } from './types.js';

function player() {
  const log: string[] = [];
  const registry = createRegistry();
  for (const id of ['player.play', 'player.pause', 'player.next', 'player.previous']) {
    registry.register(defineCommand({ id, title: id, execute: () => (log.push(id), ok(id)) }));
  }
  registry.register(
    defineCommand({
      id: 'player.rate',
      title: 'Rate',
      execute: (p: unknown) => (log.push(`rate:${(p as { rate: number }).rate}`), ok(null)),
    }),
  );
  return { registry, log };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('bindLive', () => {
  it('dispatches bound detections through the registry (the one-command test)', async () => {
    const { registry, log } = player();
    const voice = pushSource({ now: () => 0 });
    const session = bindLive(registry, {
      sources: { voice: voice.source },
      bindings: [
        { on: 'play', command: 'player.play' },
        { on: ['next', 'skip'], command: 'player.next' },
      ],
    });
    await session.ready;
    voice.push({ label: 'skip', t: 0 });
    voice.push({ label: 'play', t: 2000 });
    voice.push({ label: 'unbound', t: 3000 });
    await flush();
    expect(log).toEqual(['player.next', 'player.play']);
    session.stop();
  });

  it('tells sources the vocabulary (after the user map)', async () => {
    const { registry } = player();
    const voice = pushSource();
    const session = bindLive(registry, {
      sources: { voice: voice.source },
      bindings: [{ on: 'play', command: 'player.play' }],
      userMap: { version: 1, overrides: { 'player.next': { kind: 'add', triggers: [{ on: 'onward' }] } } },
    });
    await session.ready;
    expect([...voice.labels].sort()).toEqual(['onward', 'play']);
  });

  it('passes params from event values', async () => {
    const { registry, log } = player();
    const session = bindLive(registry, {
      sources: { motion: replaySource([{ source: 'motion', label: 'tempo', score: 1, t: 0, values: { speed: 1.5 } }]) },
      bindings: [{ on: 'tempo', command: 'player.rate', paramsFrom: { rate: 'speed' } }],
    });
    await session.ready;
    await flush();
    expect(log).toEqual(['rate:1.5']);
  });

  it('honours when-clauses through the context provider (the clutch pattern)', async () => {
    const { registry, log } = player();
    let armed = false;
    registry.register(
      defineCommand({ id: 'voice.arm', title: 'Arm', execute: () => ((armed = true), ok(null)) }),
    );
    registry.unregister('player.next');
    registry.register(
      defineCommand({ id: 'player.next', title: 'Next', when: 'armed', execute: () => (log.push('next'), ok(null)) }),
    );
    const results: boolean[] = [];
    const voice = pushSource();
    bindLive(registry, {
      sources: { voice: voice.source },
      bindings: [
        { on: 'coach', command: 'voice.arm' },
        { on: 'next', command: 'player.next' },
      ],
      contextProvider: () => ({ armed }),
      onDispatched: (_cmd, result, d) => d.command === 'player.next' && results.push(result.ok),
    });
    await flush();
    voice.push({ label: 'next', t: 0 });
    await flush();
    voice.push({ label: 'coach', t: 2000 });
    await flush();
    voice.push({ label: 'next', t: 4000 });
    await flush();
    expect(results).toEqual([false, true]);
    expect(log).toEqual(['next']);
  });

  it('reports every event with its decisions', async () => {
    const { registry } = player();
    const seen: Array<[string, number]> = [];
    const session = bindLive(registry, {
      sources: {
        voice: replaySource([
          { source: 'voice', label: 'next', score: 1, t: 0 },
          { source: 'voice', label: 'next', score: 1, t: 100 },
        ]),
      },
      bindings: [{ on: 'next', command: 'player.next' }],
      onEvent: (e, ds) => seen.push([e.label, ds.length]),
    });
    await session.ready;
    expect(seen).toEqual([
      ['next', 1],
      ['next', 0],
    ]);
  });

  it('stop() stops sources and drops later events; a source that fails reports and rejects ready', async () => {
    const { registry, log } = player();
    const stopSpy = vi.fn();
    let emitLater: ((label: string) => void) | undefined;
    const source: LiveSource = (emit) => {
      emitLater = (label) => emit({ source: 's', label, score: 1, t: 0 });
      return stopSpy;
    };
    const session = bindLive(registry, { sources: { s: source }, bindings: [{ on: 'play', command: 'player.play' }] });
    await session.ready;
    session.stop();
    session.stop();
    expect(stopSpy).toHaveBeenCalledTimes(1);
    emitLater?.('play');
    await flush();
    expect(log).toEqual([]);

    const onError = vi.fn();
    const failing = bindLive(registry, {
      sources: {
        mic: async () => {
          throw new Error('no microphone');
        },
      },
      bindings: [],
      onError,
    });
    await expect(failing.ready).rejects.toThrow('no microphone');
    expect(onError).toHaveBeenCalled();
  });

  it('contains throwing callbacks and a throwing context provider', async () => {
    const { registry, log } = player();
    const onError = vi.fn();
    const voice = pushSource();
    const session = bindLive(registry, {
      sources: { voice: voice.source },
      bindings: [{ on: 'play', command: 'player.play' }, { on: 'next', command: 'player.next' }],
      onEvent: () => {
        throw new Error('ui');
      },
      onDispatched: () => {
        throw new Error('after');
      },
      onError,
    });
    await session.ready;
    expect(() => voice.push({ label: 'play', t: 0 })).not.toThrow();
    await flush();
    expect(log).toEqual(['player.play']);
    expect(onError.mock.calls.map((c) => (c[0] as Error).message)).toEqual(['ui', 'after']);
  });

  it('does not dispatch commands outside the allowed tiers', async () => {
    const { registry, log } = player();
    registry.register(defineCommand({ id: 'lab.beta', title: 'Beta', tier: 'experimental', execute: () => (log.push('beta'), ok(null)) }));
    const voice = pushSource();
    const onError = vi.fn();
    bindLive(registry, { sources: { voice: voice.source }, bindings: [{ on: 'beta', command: 'lab.beta' }], onError });
    await flush();
    voice.push({ label: 'beta', t: 0 });
    await flush();
    expect(log).toEqual([]);
    expect(onError).toHaveBeenCalled();
  });

  it('a bad stored user map is reported, not thrown', () => {
    const { registry } = player();
    const onError = vi.fn();
    expect(() =>
      bindLive(registry, {
        sources: {},
        bindings: [{ on: 'play', command: 'player.play' }],
        userMap: { version: 1, overrides: { 'player.play': { kind: 'replace' } } },
        onError,
      }),
    ).not.toThrow();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('setUserMap restarts only sources whose vocabulary changed, and applies the new words', async () => {
    const { registry, log } = player();
    const starts: Record<string, string[][]> = { voice: [], hand: [] };
    let emitVoice: ((label: string, t: number) => void) | undefined;
    const tracked = (name: string): LiveSource => (emit, info) => {
      starts[name]!.push([...info.labels]);
      if (name === 'voice') emitVoice = (label, t) => emit({ source: 'voice', label, score: 1, t });
      return () => {};
    };
    const session = bindLive(registry, {
      sources: { voice: tracked('voice'), hand: tracked('hand') },
      bindings: [
        { on: 'next', source: 'voice', command: 'player.next' },
        { on: 'palm', source: 'hand', command: 'player.pause' },
      ],
    });
    await session.ready;
    await session.setUserMap({ version: 1, overrides: { 'player.next': { kind: 'replace', triggers: [{ on: 'onward' }] } } });
    expect(starts.voice).toEqual([['next'], ['onward']]);
    expect(starts.hand).toEqual([['palm']]);
    emitVoice?.('onward', 0);
    await flush();
    expect(log).toEqual(['player.next']);
  });

  it('setUserMap during a pending start never runs two instances of a source', async () => {
    const { registry } = player();
    let live = 0;
    let peak = 0;
    const release: Array<() => void> = [];
    const slow: LiveSource = () =>
      new Promise((resolve) => {
        release.push(() => {
          live += 1;
          peak = Math.max(peak, live);
          resolve(() => (live -= 1));
        });
      });
    const session = bindLive(registry, { sources: { voice: slow }, bindings: [{ on: 'play', command: 'player.play' }] });
    const edit1 = session.setUserMap({ version: 1, overrides: { 'player.play': { kind: 'replace', triggers: [{ on: 'go' }] } } });
    const edit2 = session.setUserMap({ version: 1, overrides: { 'player.play': { kind: 'replace', triggers: [{ on: 'run' }] } } });
    for (let k = 0; k < 3; k++) {
      await new Promise((r) => setTimeout(r, 0));
      release.shift()?.();
    }
    await Promise.all([session.ready, edit1, edit2]);
    expect(peak).toBe(1);
    expect(live).toBe(1);
  });
});
