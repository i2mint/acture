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
function fakeRecognition(opts: { available?: string } = {}) {
  const instances: FakeRec[] = [];
  class FakeRec implements SpeechRecognitionLike {
    lang = '';
    continuous = false;
    interimResults = false;
    maxAlternatives = 1;
    processLocally?: boolean;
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
  it('reports each occurrence once, as soon as it is heard, not again when final', async () => {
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
      sources: keywordSource({
        engine: webSpeechEngine({ recognition: Ctor, now: () => clock }),
        onStatus: (s) => status.push(s),
      }),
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
      sources: keywordSource({ engine, pauseWhenHidden: false }),
      bindings: transportBindings({ next: 'player.next' }),
    }).ready;
    expect((engine.mock.calls[0] as unknown as [{ keywords: string[] }])[0].keywords).toEqual(['next', 'skip']);
  });
});
