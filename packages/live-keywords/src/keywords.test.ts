import { describe, expect, it, vi } from 'vitest';
import { createRegistry, defineCommand, ok } from 'acture';
import { bindLive } from 'acture-live';
import { matchKeywords, normalizePhrase } from './match.js';
import { webSpeechEngine, type SpeechRecognitionLike } from './engine.js';
import { keywordSource } from './source.js';
import { transportBindings } from './transport.js';

describe('matchKeywords', () => {
  it('finds keywords on token boundaries, ignoring case and punctuation', () => {
    expect(matchKeywords('OK, next! Then pause.', ['next', 'pause'])).toEqual([
      { keyword: 'next', at: 1 },
      { keyword: 'pause', at: 3 },
    ]);
  });
  it('does not match inside words', () => {
    expect(matchKeywords('display the nextgen paused', ['play', 'next', 'pause'])).toEqual([]);
  });
  it('prefers the longer phrase', () => {
    expect(matchKeywords('go back now', ['go back', 'back']).map((m) => m.keyword)).toEqual(['go back']);
  });
  it('normalises accents', () => {
    expect(normalizePhrase('Précédent !')).toBe('precedent');
    expect(matchKeywords('précédent', ['Précédent'])).toEqual([{ keyword: 'Précédent', at: 0 }]);
  });
});

/** A scriptable fake of the browser's SpeechRecognition. */
function fakeRecognition(opts: { available?: string; deny?: boolean } = {}) {
  const instances: FakeRec[] = [];
  class FakeRec implements SpeechRecognitionLike {
    lang = '';
    continuous = false;
    interimResults = false;
    maxAlternatives = 1;
    processLocally?: boolean;
    onstart: SpeechRecognitionLike['onstart'] = null;
    onresult: SpeechRecognitionLike['onresult'] = null;
    onerror: SpeechRecognitionLike['onerror'] = null;
    onend: SpeechRecognitionLike['onend'] = null;
    starts = 0;
    aborted = false;
    results: Array<{ isFinal: boolean; length: number; 0: { transcript: string; confidence: number } }> = [];
    constructor() {
      instances.push(this);
    }
    start() {
      this.starts++;
      if (!opts.deny) this.onstart?.();
      else this.onerror?.({ error: 'not-allowed' });
    }
    stop() {}
    abort() {
      this.aborted = true;
    }
    /** Simulate the recogniser updating result `i`. */
    say(i: number, transcript: string, isFinal = false, confidence = 0) {
      this.results[i] = { isFinal, length: 1, 0: { transcript, confidence } };
      this.onresult?.({ resultIndex: i, results: this.results });
    }
    end() {
      this.results = [];
      this.onend?.();
    }
  }
  const Ctor = FakeRec as unknown as {
    new (): FakeRec;
    available?: (o: { langs: string[]; processLocally: boolean }) => Promise<string>;
  };
  if (opts.available) Ctor.available = async () => opts.available!;
  return { Ctor, instances };
}

describe('webSpeechEngine', () => {
  it('reports each occurrence as soon as it is heard, and again only with a better final score', async () => {
    const { Ctor, instances } = fakeRecognition();
    const hits: Array<[string, number]> = [];
    const stop = await webSpeechEngine({ recognition: Ctor, now: () => 7 })({
      keywords: ['next', 'pause'],
      onDetection: (d) => hits.push([d.label, d.score]),
    });
    const rec = instances[0]!;
    expect(rec.continuous && rec.interimResults).toBe(true);
    rec.say(0, 'nex');
    rec.say(0, 'next');
    rec.say(0, 'next', true, 0.93);
    rec.say(1, 'pause please', true, 0);
    expect(hits).toEqual([
      ['next', 0.7],
      ['next', 0.93], // the final result is more confident: same occurrence, reported again
      ['pause', 0.9],
    ]);
    stop();
    expect(rec.aborted).toBe(true);
  });

  it('restarts when the browser ends the continuous session, and not after stop', async () => {
    const { Ctor, instances } = fakeRecognition();
    const hits: string[] = [];
    const stop = await webSpeechEngine({ recognition: Ctor })({
      keywords: ['play'],
      onDetection: (d) => hits.push(d.label),
    });
    const rec = instances[0]!;
    rec.say(0, 'play', true, 0.9);
    rec.end();
    expect(rec.starts).toBe(2);
    rec.say(0, 'play', true, 0.9); // a new session renumbers results from 0
    expect(hits).toEqual(['play', 'play']);
    stop();
    rec.onend?.();
    expect(rec.starts).toBe(2);
  });

  it('local: prefer uses on-device recognition when available', async () => {
    const { Ctor, instances } = fakeRecognition({ available: 'available' });
    await webSpeechEngine({ recognition: Ctor })({ keywords: ['play'], onDetection: () => {} });
    expect(instances[0]!.processLocally).toBe(true);
  });

  it('local: require refuses to start without an on-device model', async () => {
    const { Ctor } = fakeRecognition({ available: 'downloadable' });
    await expect(
      webSpeechEngine({ recognition: Ctor, local: 'require' })({ keywords: ['play'], onDetection: () => {} }),
    ).rejects.toThrow(/on-device/);
  });

  it('interim revisions report only what is new', async () => {
    const { Ctor, instances } = fakeRecognition();
    const hits: string[] = [];
    await webSpeechEngine({ recognition: Ctor })({ keywords: ['next', 'stop'], onDetection: (d) => hits.push(d.label) });
    const rec = instances[0]!;
    rec.say(0, 'next');
    rec.say(0, 'stop next');
    rec.say(0, 'stop');
    rec.say(0, 'stop next');
    expect(hits).toEqual(['next', 'stop']);
  });

  it('a final re-report keeps the first stamp, so the gate sees one presence', async () => {
    const { Ctor, instances } = fakeRecognition();
    const hits: Array<[number, number]> = [];
    let clock = 100;
    await webSpeechEngine({ recognition: Ctor, now: () => clock })({
      keywords: ['pause'],
      onDetection: (d) => hits.push([d.score, d.t]),
    });
    instances[0]!.say(0, 'pause');
    clock = 1500;
    instances[0]!.say(0, 'pause', true, 0.95);
    expect(hits).toEqual([
      [0.7, 100],
      [0.95, 100],
    ]);
  });

  it('backs off after errors and reports non-routine ones', async () => {
    const { Ctor, instances } = fakeRecognition();
    const delays: number[] = [];
    const queued: Array<() => void> = [];
    const onError = vi.fn();
    await webSpeechEngine({
      recognition: Ctor,
      schedule: (fn, ms) => (delays.push(ms), queued.push(fn)),
    })({ keywords: ['play'], onDetection: () => {}, onError });
    const rec = instances[0]!;
    for (let k = 0; k < 3; k++) {
      rec.onerror?.({ error: 'network' });
      rec.end();
      queued.shift()!();
    }
    expect(delays).toEqual([250, 500, 1000]);
    expect(onError).toHaveBeenCalledTimes(3);
    rec.onerror?.({ error: 'no-speech' });
    rec.end();
    expect(onError).toHaveBeenCalledTimes(3); // routine: not reported
  });

  it('rejects when the microphone is denied before listening starts', async () => {
    const { Ctor } = fakeRecognition({ deny: true });
    await expect(
      webSpeechEngine({ recognition: Ctor })({ keywords: ['play'], onDetection: () => {} }),
    ).rejects.toThrow(/not-allowed/);
  });

  it('silence (no-speech) restarts at once, without backoff', async () => {
    const { Ctor, instances } = fakeRecognition();
    const delays: number[] = [];
    await webSpeechEngine({ recognition: Ctor, schedule: (_fn, ms) => delays.push(ms) })({
      keywords: ['play'],
      onDetection: () => {},
    });
    const rec = instances[0]!;
    for (let k = 0; k < 5; k++) {
      rec.onerror?.({ error: 'no-speech' });
      rec.end();
    }
    expect(delays).toEqual([]);
    expect(rec.starts).toBe(6);
  });

  it('two occurrences in one result, interim then final, dispatch twice (not four times)', async () => {
    const log: string[] = [];
    const registry = createRegistry();
    registry.register(defineCommand({ id: 'player.next', title: 'next', execute: () => (log.push('next'), ok(null)) }));
    const { Ctor, instances } = fakeRecognition();
    let clock = 0;
    await bindLive(registry, {
      sources: { voice: keywordSource({ engine: webSpeechEngine({ recognition: Ctor, now: () => clock }), pauseWhenHidden: false }) },
      bindings: [{ on: 'next', command: 'player.next' }],
    }).ready;
    const rec = instances[0]!;
    rec.say(0, 'next');
    clock = 1200;
    rec.say(0, 'next next');
    clock = 1600;
    rec.say(0, 'next next', true, 0.92);
    await new Promise((r) => setTimeout(r, 0));
    expect(log).toEqual(['next', 'next']);
  });

  it('a word tuned above the interim score fires on the final result, once', async () => {
    const log: string[] = [];
    const registry = createRegistry();
    registry.register(defineCommand({ id: 'player.pause', title: 'pause', execute: () => (log.push('pause'), ok(null)) }));
    const { Ctor, instances } = fakeRecognition();
    let clock = 0;
    await bindLive(registry, {
      sources: { voice: keywordSource({ engine: webSpeechEngine({ recognition: Ctor, now: () => clock }), pauseWhenHidden: false }) },
      bindings: [{ on: 'pause', command: 'player.pause' }],
      userMap: { version: 1, tuning: [{ label: 'pause', minScore: 0.85 }] },
    }).ready;
    const rec = instances[0]!;
    rec.say(0, 'pause'); // interim 0.7: below the user's threshold
    clock = 300;
    rec.say(1, 'play'); // something else in between
    clock = 900;
    rec.say(0, 'pause', true, 0.93);
    await new Promise((r) => setTimeout(r, 0));
    expect(log).toEqual(['pause']);
  });

  it('fatal errors stop the restart loop and are reported', async () => {
    const { Ctor, instances } = fakeRecognition();
    const onError = vi.fn();
    await webSpeechEngine({ recognition: Ctor })({ keywords: ['play'], onDetection: () => {}, onError });
    const rec = instances[0]!;
    rec.onerror?.({ error: 'not-allowed' });
    rec.end();
    expect(rec.starts).toBe(1);
    expect(onError).toHaveBeenCalled();
  });

  it('rejects when the browser has no recogniser', async () => {
    await expect(webSpeechEngine()({ keywords: ['play'], onDetection: () => {} })).rejects.toThrow(
      /no SpeechRecognition/,
    );
  });
});

describe('keywordSource + transportBindings + bindLive', () => {
  it('spoken words dispatch transport commands end to end', async () => {
    const log: string[] = [];
    const registry = createRegistry();
    for (const id of ['player.play', 'player.pause', 'player.next', 'player.previous']) {
      registry.register(defineCommand({ id, title: id, execute: () => (log.push(id), ok(null)) }));
    }
    const { Ctor, instances } = fakeRecognition();
    let clock = 0;
    const status: string[] = [];
    const session = bindLive(registry, {
      sources: {
        voice: keywordSource({
          engine: webSpeechEngine({ recognition: Ctor, now: () => clock }),
          onStatus: (s) => status.push(s),
        }),
      },
      bindings: transportBindings({
        play: 'player.play',
        pause: 'player.pause',
        next: 'player.next',
        previous: 'player.previous',
      }),
    });
    await session.ready;
    const rec = instances[0]!;
    rec.say(0, 'skip', true, 0.9);
    clock = 2000;
    rec.say(1, 'go back', true, 0.9);
    clock = 4000;
    rec.say(2, 'pause', true, 0.9);
    clock = 6000;
    rec.say(3, 'resume', true, 0.9);
    clock = 6100;
    rec.say(4, 'let us go', true, 0.9); // "go" alone is not a transport word
    await new Promise((r) => setTimeout(r, 0));
    expect(log).toEqual(['player.next', 'player.previous', 'player.pause', 'player.play']);
    session.stop();
    expect(status).toEqual(['starting', 'listening', 'stopped']);
  });

  it('the engine is asked for exactly the bound vocabulary', async () => {
    const registry = createRegistry();
    const engine = vi.fn(async () => () => {});
    await bindLive(registry, {
      sources: { voice: keywordSource({ engine, pauseWhenHidden: false }) },
      bindings: transportBindings({ next: 'player.next' }),
    }).ready;
    expect((engine.mock.calls[0] as unknown as [{ keywords: string[] }])[0].keywords).toEqual(['next', 'skip']);
  });

  it('a page hidden while the engine is starting never leaks an engine', async () => {
    const listeners = new Set<() => void>();
    const doc = {
      visibilityState: 'visible',
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    };
    (globalThis as { document?: unknown }).document = doc;
    try {
      let live = 0;
      const resolvers: Array<() => void> = [];
      const engine = () =>
        new Promise<() => void>((resolve) => {
          resolvers.push(() => {
            live += 1;
            resolve(() => (live -= 1));
          });
        });
      const statuses: string[] = [];
      const pending = keywordSource({ engine, onStatus: (s) => statuses.push(s) })(() => {}, {
        name: 'voice',
        labels: ['play'],
      });
      const flip = (state: string) => {
        doc.visibilityState = state;
        for (const l of [...listeners]) l();
      };
      flip('hidden'); // while the first start is in flight
      flip('visible'); // shares the in-flight start rather than starting a second
      resolvers.shift()!();
      const stop = await pending;
      expect(live).toBe(0); // resolved under an old generation: stopped itself...
      expect(resolvers).toHaveLength(1); // ...and, the page being visible, started again
      resolvers.shift()!();
      await new Promise((r) => setTimeout(r, 0));
      expect(live).toBe(1);
      expect(statuses.at(-1)).toBe('listening');
      flip('hidden');
      flip('visible');
      resolvers.shift()!();
      await new Promise((r) => setTimeout(r, 0));
      expect(live).toBe(1);
      stop();
      expect(live).toBe(0);
      expect(listeners.size).toBe(0);
    } finally {
      delete (globalThis as { document?: unknown }).document;
    }
  });

  it('a failed start removes the visibility listener (no re-prompt later)', async () => {
    const listeners = new Set<() => void>();
    (globalThis as { document?: unknown }).document = {
      visibilityState: 'visible',
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    };
    try {
      const engine = () => Promise.reject(new Error('denied'));
      await expect(keywordSource({ engine })(() => {}, { name: 'voice', labels: ['play'] })).rejects.toThrow('denied');
      expect(listeners.size).toBe(0);
    } finally {
      delete (globalThis as { document?: unknown }).document;
    }
  });
});
