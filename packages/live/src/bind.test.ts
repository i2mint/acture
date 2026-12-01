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
    const voice = pushSource('voice', { now: () => 0 });
    const session = bindLive(registry, {
      sources: voice.source,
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
    const voice = pushSource('voice');
    const session = bindLive(registry, {
      sources: [voice.source],
      bindings: [{ on: 'play', command: 'player.play' }],
      userMap: { version: 1, overrides: { 'player.next': { kind: 'add', triggers: [{ on: 'onward' }] } } },
    });
    await session.ready;
    expect([...voice.labels].sort()).toEqual(['onward', 'play']);
  });

  it('passes params from event values', async () => {
    const { registry, log } = player();
    const session = bindLive(registry, {
      sources: replaySource([{ source: 'motion', label: 'tempo', score: 1, t: 0, values: { speed: 1.5 } }]),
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
    const voice = pushSource('voice');
    bindLive(registry, {
      sources: voice.source,
      bindings: [
        { on: 'coach', command: 'voice.arm' },
        { on: 'next', command: 'player.next' },
      ],
      contextProvider: () => ({ armed }),
      onDispatched: (_cmd, result, d) => d.command === 'player.next' && results.push(result.ok),
    });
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
      sources: replaySource([
        { source: 'voice', label: 'next', score: 1, t: 0 },
        { source: 'voice', label: 'next', score: 1, t: 100 },
      ]),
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
    const session = bindLive(registry, { sources: source, bindings: [{ on: 'play', command: 'player.play' }] });
    await session.ready;
    session.stop();
    session.stop();
    expect(stopSpy).toHaveBeenCalledTimes(1);
    emitLater?.('play');
    await flush();
    expect(log).toEqual([]);

    const onError = vi.fn();
    const failing = bindLive(registry, {
      sources: async () => {
        throw new Error('no microphone');
      },
      bindings: [],
      onError,
    });
    await expect(failing.ready).rejects.toThrow('no microphone');
    expect(onError).toHaveBeenCalled();
  });
});
