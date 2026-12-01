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
  /** Listen for these words instead of the bindings' labels. */
  readonly keywords?: readonly string[];
  /** Stop listening while the page is hidden and resume when it is shown
   *  again (mobile browsers suspend the microphone anyway). Default: true. */
  readonly pauseWhenHidden?: boolean;
  /** Listening status, for an indicator the user can trust. */
  readonly onStatus?: (status: KeywordStatus, error?: unknown) => void;
}

/**
 * A live source that emits `{ source: <its name>, label: <keyword>, score, t }`
 * for each keyword heard.
 *
 * ```ts
 * bindLive(registry, {
 *   sources: { voice: keywordSource() },
 *   bindings: transportBindings({ play: 'player.play', pause: 'player.pause' }),
 * });
 * ```
 */
export function keywordSource(options: KeywordSourceOptions = {}): LiveSource {
  const engine = options.engine ?? webSpeechEngine();
  const pauseWhenHidden = options.pauseWhenHidden ?? true;
  const onStatus = options.onStatus ?? (() => {});

  return async (emit, info) => {
    const keywords = options.keywords ?? info.labels;
    const doc = pauseWhenHidden ? (globalThis as { document?: Document }).document : undefined;
    let stopEngine: (() => void) | null = null;
    let starting: Promise<void> | null = null;
    // Bumped by every pause and by dispose: a start that resolves under an
    // older generation stops its own engine instead of installing it.
    let generation = 0;
    let disposed = false;

    const start = (): Promise<void> => {
      if (starting) return starting;
      const gen = generation;
      onStatus('starting');
      starting = engine({
        keywords,
        onDetection: (d) =>
          emit({ source: info.name, label: d.label, score: d.score, t: d.t, ...(d.id !== undefined ? { id: d.id } : {}) }),
        onError: (e) => onStatus('error', e),
      }).then(
        (stop) => {
          starting = null;
          if (gen !== generation) {
            stop();
            // Paused while starting; if the page is visible again, listen.
            if (!disposed && doc?.visibilityState !== 'hidden') void start().catch(() => {});
            return;
          }
          stopEngine = stop;
          onStatus('listening');
        },
        (e: unknown) => {
          starting = null;
          onStatus('error', e);
          throw e;
        },
      );
      return starting;
    };
    const halt = (): void => {
      generation += 1;
      stopEngine?.();
      stopEngine = null;
    };
    const onVisibility = (): void => {
      if (!doc || disposed) return;
      if (doc.visibilityState === 'hidden') {
        halt();
        onStatus('paused');
      } else if (!stopEngine) {
        void start().catch(() => {});
      }
    };
    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      doc?.removeEventListener('visibilitychange', onVisibility);
      halt();
      onStatus('stopped');
    };

    doc?.addEventListener('visibilitychange', onVisibility);
    if (doc?.visibilityState !== 'hidden') {
      try {
        await start();
      } catch (e) {
        dispose(); // no listener left behind to re-prompt for the microphone
        throw e;
      }
    } else {
      onStatus('paused');
    }
    return dispose;
  };
}
