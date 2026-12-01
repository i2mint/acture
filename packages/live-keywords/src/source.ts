/**
 * `keywordSource`: a spoken-keyword detector as an `acture-live` source.
 * Its vocabulary is the labels of the bindings it serves (after the user's
 * map), so adding a word to the map is all it takes to listen for it.
 */

import type { LiveSource } from 'acture-live';
import { webSpeechEngine, type KeywordEngine, type KeywordStatus } from './engine.js';

export interface KeywordSourceOptions {
  /** The keyword engine. Default: {@link webSpeechEngine}`()`. */
  readonly engine?: KeywordEngine;
  /** Source name on emitted events (match it with a binding's `source`). Default: `'voice'`. */
  readonly name?: string;
  /** Listen for these words instead of the bindings' labels. */
  readonly keywords?: readonly string[];
  /** Stop listening while the page is hidden and resume when it is shown
   *  again (mobile browsers suspend the microphone anyway). Default: true. */
  readonly pauseWhenHidden?: boolean;
  /** Listening status, for an indicator the user can trust. */
  readonly onStatus?: (status: KeywordStatus, error?: unknown) => void;
}

/**
 * A live source that emits `{ source: 'voice', label: <keyword>, score, t }`
 * for each keyword heard.
 *
 * ```ts
 * bindLive(registry, {
 *   sources: [keywordSource()],
 *   bindings: transportBindings({ play: 'player.play', pause: 'player.pause' }),
 * });
 * ```
 */
export function keywordSource(options: KeywordSourceOptions = {}): LiveSource {
  const engine = options.engine ?? webSpeechEngine();
  const name = options.name ?? 'voice';
  const pauseWhenHidden = options.pauseWhenHidden ?? true;
  const onStatus = options.onStatus ?? (() => {});

  return async (emit, info) => {
    const keywords = options.keywords ?? info.labels;
    let stopEngine: (() => void) | null = null;
    let disposed = false;

    const start = async (): Promise<void> => {
      onStatus('starting');
      try {
        const stop = await engine({
          keywords,
          onDetection: (d) => emit({ source: name, label: d.label, score: d.score, t: d.t }),
          onError: (e) => onStatus('error', e),
        });
        if (disposed) {
          stop();
          return;
        }
        stopEngine = stop;
        onStatus('listening');
      } catch (e) {
        onStatus('error', e);
        throw e;
      }
    };
    const pause = (): void => {
      stopEngine?.();
      stopEngine = null;
      onStatus('paused');
    };

    const doc = (globalThis as { document?: Document }).document;
    const onVisibility = (): void => {
      if (!doc || disposed) return;
      if (doc.visibilityState === 'hidden') pause();
      else if (!stopEngine) void start().catch(() => {});
    };
    if (pauseWhenHidden && doc) doc.addEventListener('visibilitychange', onVisibility);

    if (!(pauseWhenHidden && doc?.visibilityState === 'hidden')) await start();

    return () => {
      disposed = true;
      if (pauseWhenHidden && doc) doc.removeEventListener('visibilitychange', onVisibility);
      stopEngine?.();
      stopEngine = null;
      onStatus('stopped');
    };
  };
}
