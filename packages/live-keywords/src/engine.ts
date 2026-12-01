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

/** One keyword heard. `t` is in the `performance.now()` clock, in ms. */
export interface KeywordDetection {
  readonly label: string;
  readonly score: number;
  readonly t: number;
}

/** Engine lifecycle, for a "listening / not listening" indicator. */
export type KeywordStatus = 'starting' | 'listening' | 'paused' | 'stopped' | 'error';

export interface KeywordEngineStart {
  /** The words or phrases to listen for. */
  readonly keywords: readonly string[];
  /** Report a detection. */
  readonly onDetection: (d: KeywordDetection) => void;
  /** Report an error that does not stop the engine (it keeps trying). */
  readonly onError?: (e: unknown) => void;
}

/**
 * A keyword engine: start listening for a vocabulary, resolve to a stop
 * function once listening. Reject if it cannot start at all (no API, no
 * permission, no on-device model when one is required).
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
  readonly local?: 'prefer' | 'require' | 'any';
  /** Score given to a keyword heard in an interim (not yet final) result,
   *  which carries no confidence. Interim results make the response fast.
   *  Default: 0.7. Final results use the recogniser's confidence when it
   *  gives one, else 0.9. */
  readonly interimScore?: number;
  /** Recogniser alternatives to scan per result. Default: 3. */
  readonly maxAlternatives?: number;
  /** The recogniser constructor. Default: the browser's. Inject for tests. */
  readonly recognition?: SpeechRecognitionCtor;
  /** Clock for detection stamps. Default: `performance.now`. */
  readonly now?: () => number;
}

const FATAL_ERRORS = new Set(['not-allowed', 'service-not-allowed', 'language-not-supported']);

/**
 * The default engine: the Web Speech API in continuous mode, matched
 * against the vocabulary. Zero dependencies and no model to host; the
 * cost is a full recogniser rather than a tiny keyword model, so it is not
 * the lowest-energy option (see the package README).
 *
 * Each keyword occurrence in a result is reported once, as soon as it
 * appears (interim), and not again when the result becomes final. The
 * recogniser is restarted when the browser ends a continuous session.
 */
export function webSpeechEngine(options: WebSpeechEngineOptions = {}): KeywordEngine {
  const lang = options.lang ?? 'en-US';
  const localMode = options.local ?? 'prefer';
  const interimScore = options.interimScore ?? 0.7;
  const maxAlternatives = options.maxAlternatives ?? 3;
  const now = options.now ?? (() => globalThis.performance?.now() ?? Date.now());

  return async ({ keywords, onDetection, onError }) => {
    const Ctor = options.recognition ?? findSpeechRecognition();
    if (!Ctor) throw new Error('acture-live-keywords: this browser has no SpeechRecognition');
    const processLocally = await decideLocal(Ctor, lang, localMode);

    const recognizer = new Ctor();
    recognizer.lang = lang;
    recognizer.continuous = true;
    recognizer.interimResults = true;
    recognizer.maxAlternatives = maxAlternatives;
    if (processLocally) recognizer.processLocally = true;

    // Occurrences already reported, per result index: a result grows from
    // interim to final, so only the new occurrences are reported.
    let reported = new Map<number, number>();
    let running = true;

    recognizer.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i];
        if (!result) continue;
        const { matches, confidence } = bestAlternative(result, keywords);
        const already = reported.get(i) ?? 0;
        if (matches.length <= already) continue;
        reported.set(i, matches.length);
        const score = result.isFinal ? (confidence > 0 ? confidence : 0.9) : interimScore;
        const t = now();
        for (const m of matches.slice(already)) onDetection({ label: m, score, t });
      }
    };
    recognizer.onerror = (e) => {
      if (FATAL_ERRORS.has(e.error)) {
        running = false;
        onError?.(new Error(`acture-live-keywords: speech recognition error '${e.error}'`));
      }
      // 'no-speech', 'aborted', 'network' and the like: onend restarts.
    };
    recognizer.onend = () => {
      reported = new Map(); // a new session numbers its results from 0
      if (!running) return;
      try {
        recognizer.start();
      } catch (err) {
        onError?.(err);
      }
    };
    recognizer.start();

    return () => {
      running = false;
      recognizer.onresult = null;
      recognizer.abort();
    };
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
    if (matches.length > best.matches.length) best = { matches, confidence: alt.confidence };
  }
  return best;
}

async function decideLocal(
  Ctor: SpeechRecognitionCtor,
  lang: string,
  mode: 'prefer' | 'require' | 'any',
): Promise<boolean> {
  if (mode === 'any') return false;
  let status = 'unavailable';
  try {
    if (Ctor.available) status = await Ctor.available({ langs: [lang], processLocally: true });
  } catch {
    status = 'unavailable';
  }
  const local = status === 'available';
  if (mode === 'require' && !local) {
    throw new Error(
      `acture-live-keywords: on-device recognition for '${lang}' is ${status}; ` +
        "pass local: 'prefer' to allow the browser's default recogniser",
    );
  }
  return local;
}
