/**
 * The engine seam, and its default: the browser's own speech recogniser
 * (Web Speech API), asked to run on-device where the browser supports it.
 *
 * An engine listens for a vocabulary and reports detections. That is all
 * the keyword source needs, so a lower-energy keyword-spotting model (a
 * WASM/ONNX KWS behind a voice-activity gate) plugs in as another
 * {@link KeywordEngine} with no change to the source or the bindings.
 */

import { matchKeywords } from './match.js';

/** One keyword heard. `t` is in the `performance.now()` clock, in ms: the
 *  capture time when the engine knows it, else when the occurrence was first
 *  heard. An engine may report the same occurrence again with a better score
 *  (a recogniser's final result): it then repeats the same `id`, and the
 *  gate fires at most once per id. */
export interface KeywordDetection {
  readonly label: string;
  readonly score: number;
  readonly t: number;
  readonly id?: string;
}

/** Engine lifecycle, for a "listening / not listening" indicator. */
export type KeywordStatus = 'starting' | 'listening' | 'paused' | 'stopped' | 'error';

export interface KeywordEngineStart {
  /** The words or phrases to listen for. */
  readonly keywords: readonly string[];
  /** Report a detection. */
  readonly onDetection: (d: KeywordDetection) => void;
  /** Report a problem after start: transient ones (the engine keeps trying)
   *  and fatal ones (it has stopped). */
  readonly onError?: (e: unknown) => void;
}

/**
 * A keyword engine: start listening for a vocabulary; resolve to a stop
 * function once actually listening (microphone granted); reject if it
 * cannot start (no API, permission denied, no on-device model when one is
 * required).
 */
export type KeywordEngine = (start: KeywordEngineStart) => Promise<() => void>;

/* ───────────────────────── Web Speech API typing ───────────────────────── */

interface SpeechAlternativeLike {
  readonly transcript: string;
  readonly confidence: number;
}
interface SpeechResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: SpeechAlternativeLike;
}
interface SpeechResultEventLike {
  readonly resultIndex: number;
  readonly results: { readonly length: number; readonly [index: number]: SpeechResultLike };
}
interface SpeechErrorEventLike {
  readonly error: string;
}
/** The subset of `SpeechRecognition` this engine uses. */
export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  processLocally?: boolean;
  onstart: (() => void) | null;
  onresult: ((e: SpeechResultEventLike) => void) | null;
  onerror: ((e: SpeechErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
/** Constructor shape, plus the optional static on-device availability check. */
export interface SpeechRecognitionCtor {
  new (): SpeechRecognitionLike;
  available?: (options: { langs: string[]; processLocally: boolean }) => Promise<string>;
}

/** Find the browser's recogniser (`SpeechRecognition` or the webkit prefix). */
export function findSpeechRecognition(): SpeechRecognitionCtor | undefined {
  const g = globalThis as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return g.SpeechRecognition ?? g.webkitSpeechRecognition;
}

/** Where recognition may run. */
export type LocalMode = 'prefer' | 'require' | 'any';

export interface WebSpeechEngineOptions {
  /** BCP 47 language of the keywords. Default: `'en-US'`. */
  readonly lang?: string;
  /**
   * Where recognition may run.
   * - `'prefer'` (default): on-device when the browser offers it for `lang`
   *   (`processLocally`), otherwise the browser's default, which in some
   *   browsers is a server.
   * - `'require'`: on-device only; refuse to start otherwise.
   * - `'any'`: the browser's default.
   */
  readonly local?: LocalMode;
  /** Score of a keyword heard in an interim (not yet final) result, which
   *  carries no confidence. Interim results make the response fast.
   *  Default: 0.7. When the result becomes final with a higher confidence,
   *  the occurrence is reported again with that confidence and the same
   *  `t`, so a per-word `minScore` above 0.7 still works (it just waits for
   *  the final result). A final result without a confidence scores 0.9. */
  readonly interimScore?: number;
  /** Recogniser alternatives to scan per result. Default: 3. */
  readonly maxAlternatives?: number;
  /** Delay before restarting after a session ended with an error, doubled on
   *  each consecutive failure up to `maxRestartDelayMs`, reset by a result.
   *  Defaults: 250 and 10000. */
  readonly restartDelayMs?: number;
  readonly maxRestartDelayMs?: number;
  /** The recogniser constructor. Default: the browser's. Inject for tests. */
  readonly recognition?: SpeechRecognitionCtor;
  /** Clock for detection stamps. Default: `performance.now`. */
  readonly now?: () => number;
  /** Timer for restart delays. Default: `setTimeout`. Inject for tests. */
  readonly schedule?: (fn: () => void, ms: number) => void;
}

/** Errors after which the recogniser cannot work: stop and report. */
const FATAL_ERRORS: ReadonlySet<string> = new Set([
  'not-allowed',
  'service-not-allowed',
  'language-not-supported',
  'audio-capture',
]);
/** Routine end-of-session signals: restart quietly. Anything else is reported. */
const ROUTINE_ERRORS: ReadonlySet<string> = new Set(['no-speech', 'aborted']);

/** How each local mode turns the availability status into `processLocally`
 *  (or refuses). */
const LOCAL_POLICY: Readonly<Record<LocalMode, (status: string, lang: string) => boolean>> = {
  any: () => false,
  prefer: (status) => status === 'available',
  require: (status, lang) => {
    if (status === 'available') return true;
    throw new Error(
      `acture-live-keywords: on-device recognition for '${lang}' is ${status}; ` +
        "pass local: 'prefer' to allow the browser's default recogniser",
    );
  },
};

/**
 * The default engine: the Web Speech API in continuous mode, matched
 * against the vocabulary. Zero dependencies and no model to host; the
 * cost is a full recogniser rather than a tiny keyword model, so it is not
 * the lowest-energy option (see the package README).
 *
 * Each keyword occurrence is reported once, as soon as it appears (interim),
 * and again only if the final result is more confident. The recogniser is
 * restarted when the browser ends a continuous session, with backoff after
 * errors.
 */
export function webSpeechEngine(options: WebSpeechEngineOptions = {}): KeywordEngine {
  const lang = options.lang ?? 'en-US';
  const localMode = options.local ?? 'prefer';
  const interimScore = options.interimScore ?? 0.7;
  const maxAlternatives = options.maxAlternatives ?? 3;
  const baseDelay = options.restartDelayMs ?? 250;
  const maxDelay = options.maxRestartDelayMs ?? 10_000;
  const now = options.now ?? (() => globalThis.performance?.now() ?? Date.now());
  const schedule = options.schedule ?? ((fn, ms) => void setTimeout(fn, ms));

  return async ({ keywords, onDetection, onError }) => {
    const Ctor = options.recognition ?? findSpeechRecognition();
    if (!Ctor) throw new Error('acture-live-keywords: this browser has no SpeechRecognition');
    const processLocally = LOCAL_POLICY[localMode](await availability(Ctor, lang), lang);

    const recognizer = new Ctor();
    recognizer.lang = lang;
    recognizer.continuous = true;
    recognizer.interimResults = true;
    recognizer.maxAlternatives = maxAlternatives;
    if (processLocally) recognizer.processLocally = true;

    // Per result index: for each keyword, its occurrences reported so far
    // (stamp and best score). Counting per keyword, not by position, makes
    // interim revisions ("next" → "stop next") report only what is new.
    let reported = new Map<number, Map<string, Array<{ t: number; score: number }>>>();
    let session = 0; // recogniser session, for occurrence ids
    let running = true;
    let failures = 0;
    let erroredThisSession = false;

    const onResults = (e: SpeechResultEventLike): void => {
      failures = 0;
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i];
        if (!result) continue;
        const { matches, confidence } = bestAlternative(result, keywords);
        const score = result.isFinal ? (confidence > 0 ? confidence : 0.9) : interimScore;
        const seen = reported.get(i) ?? new Map<string, Array<{ t: number; score: number }>>();
        reported.set(i, seen);
        const counts = new Map<string, number>();
        for (const label of matches) {
          const k = counts.get(label) ?? 0;
          counts.set(label, k + 1);
          const list = seen.get(label) ?? [];
          seen.set(label, list);
          const prior = list[k];
          const id = `${session}:${i}:${label}:${k}`;
          if (!prior) {
            const t = now(); // Web Speech gives no capture time: first-heard time
            list.push({ t, score });
            onDetection({ label, score, t, id });
          } else if (score > prior.score) {
            prior.score = score; // more confident (final): report again, same occurrence
            onDetection({ label, score, t: prior.t, id });
          }
        }
      }
    };

    return new Promise<() => void>((resolve, reject) => {
      let started = false;
      const stop = (): void => {
        running = false;
        recognizer.onresult = null;
        recognizer.abort();
      };
      recognizer.onstart = () => {
        if (started) return;
        started = true;
        resolve(stop);
      };
      recognizer.onresult = onResults;
      recognizer.onerror = (e) => {
        if (FATAL_ERRORS.has(e.error)) {
          running = false;
          const err = new Error(`acture-live-keywords: speech recognition error '${e.error}'`);
          if (started) onError?.(err);
          else reject(err);
          return;
        }
        if (ROUTINE_ERRORS.has(e.error)) return; // silence: restart at once, no backoff
        erroredThisSession = true;
        onError?.(new Error(`acture-live-keywords: speech recognition error '${e.error}' (retrying)`));
      };
      recognizer.onend = () => {
        reported = new Map(); // a new session numbers its results from 0
        session += 1;
        if (!started) {
          if (running) reject(new Error('acture-live-keywords: speech recognition ended before it started'));
          return;
        }
        if (!running) return;
        const restart = (): void => {
          if (!running) return;
          try {
            recognizer.start();
          } catch (err) {
            onError?.(err);
          }
        };
        if (erroredThisSession) {
          erroredThisSession = false;
          const delay = Math.min(baseDelay * 2 ** failures, maxDelay);
          failures += 1;
          schedule(restart, delay);
        } else {
          restart();
        }
      };
      try {
        recognizer.start();
      } catch (err) {
        reject(err);
      }
    });
  };
}

function bestAlternative(
  result: SpeechResultLike,
  keywords: readonly string[],
): { matches: string[]; confidence: number } {
  // The first alternative is the recogniser's best guess; a later one is used
  // only if it contains more keywords (the vocabulary is the prior we have).
  let best = { matches: [] as string[], confidence: 0 };
  for (let a = 0; a < result.length; a++) {
    const alt = result[a];
    if (!alt) continue;
    const matches = matchKeywords(alt.transcript, keywords).map((m) => m.keyword);
    if (a === 0 || matches.length > best.matches.length) best = { matches, confidence: alt.confidence };
  }
  return best;
}

async function availability(Ctor: SpeechRecognitionCtor, lang: string): Promise<string> {
  if (!Ctor.available) return 'unavailable';
  try {
    return await Ctor.available({ langs: [lang], processLocally: true });
  } catch {
    return 'unavailable';
  }
}
