/**
 * `acture-live-keywords` — spoken keywords as an `acture-live` source.
 *
 *   microphone ──► engine (vocabulary) ──► { source: 'voice', label, score, t }
 *
 * The engine is a keyword argument. The default, {@link webSpeechEngine},
 * is the browser's own recogniser (on-device where available) and needs no
 * model; a low-energy keyword-spotting model plugs in as another
 * {@link KeywordEngine}. {@link transportBindings} maps play / pause / next
 * / previous (with synonyms) to your command ids.
 *
 * The hand-written equivalent is `docs/hand-written-live.md`.
 */

export { keywordSource } from './source.js';
export type { KeywordSourceOptions } from './source.js';

export { webSpeechEngine, findSpeechRecognition } from './engine.js';
export type {
  KeywordEngine,
  KeywordEngineStart,
  KeywordDetection,
  KeywordStatus,
  WebSpeechEngineOptions,
  LocalMode,
  SpeechRecognitionLike,
  SpeechRecognitionCtor,
} from './engine.js';

export { matchKeywords, normalizePhrase } from './match.js';
export type { KeywordMatch } from './match.js';

export { transportBindings, TRANSPORT_WORDS } from './transport.js';
export type { TransportVerb } from './transport.js';
