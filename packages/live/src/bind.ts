/**
 * `bindLive`: the imperative shell. Starts the sources, runs every event
 * through the mapper, and dispatches the decisions through an acture
 * registry. Mirrors `acture-hotkeys`' `bindHotkeys`: a registry in, a stop
 * function (here, a session) out.
 */

import type { AnyCommandRecord, Context, Registry, Result } from 'acture';
import { createLiveMapper, vocabulary, type LiveMapperOptions } from './mapping.js';
import type {
  LiveBinding,
  LiveDecision,
  LiveEvent,
  LiveSource,
  Stop,
} from './types.js';

export interface BindLiveOptions extends LiveMapperOptions {
  /** One or several live sources (late fusion: each emits its own events). */
  readonly sources: LiveSource | readonly LiveSource[];
  /** The developer's mapping from labels to commands. */
  readonly bindings: readonly LiveBinding[];
  /** Context for when-clause evaluation at dispatch time. Default: empty.
   *  This is also the clutch: bind a wake word to a command that sets
   *  `armed` in your state, and give the other commands `when: 'armed'`. */
  readonly contextProvider?: () => Context;
  /** Called for every event with the decisions it produced (possibly none):
   *  feed a "heard: pause" indicator, a calibration view, or a trace. */
  readonly onEvent?: (event: LiveEvent, decisions: readonly LiveDecision[]) => void;
  /** Called after each dispatch, with its result (errors as data). */
  readonly onDispatched?: (
    cmd: AnyCommandRecord | undefined,
    result: Result<unknown>,
    decision: LiveDecision,
  ) => void;
  /** Called when a source fails to start or throws. Default: `console.error`. */
  readonly onError?: (error: unknown) => void;
}

/** Default error reporter: `console.error`, without requiring DOM/Node lib types. */
function reportError(e: unknown): void {
  (globalThis as { console?: { error(...args: unknown[]): void } }).console?.error('[acture-live]', e);
}

/** A running live binding. */
export interface LiveSession {
  /** Resolves when every source has started (permissions granted, models loaded). */
  readonly ready: Promise<void>;
  /** Stop every source. Idempotent. */
  stop(): void;
}

/**
 * Start the sources and route their detections to registry commands.
 *
 * ```ts
 * const session = bindLive(registry, {
 *   sources: [voice],
 *   bindings: [
 *     { on: 'play', command: 'player.play' },
 *     { on: ['next', 'skip'], command: 'player.next' },
 *   ],
 * });
 * await session.ready;
 * // later
 * session.stop();
 * ```
 */
export function bindLive(registry: Registry, options: BindLiveOptions): LiveSession {
  const mapper = createLiveMapper(options.bindings, options);
  const contextProvider = options.contextProvider ?? (() => ({}));
  const onError = options.onError ?? reportError;
  const sources: readonly LiveSource[] =
    typeof options.sources === 'function' ? [options.sources] : options.sources;
  const labels = vocabulary(mapper.bindings);

  let stopped = false;
  const stops: Stop[] = [];

  const emit = (event: LiveEvent): void => {
    if (stopped) return;
    let decisions: LiveDecision[];
    try {
      decisions = mapper(event);
    } catch (e) {
      onError(e);
      return;
    }
    options.onEvent?.(event, decisions);
    for (const d of decisions) {
      const ctx = contextProvider();
      void registry.dispatch(d.command, d.params, ctx).then(
        (result) => options.onDispatched?.(registry.get(d.command), result, d),
        onError,
      );
    }
  };

  const ready = Promise.all(
    sources.map(async (source) => {
      try {
        const stop = await source(emit, { labels });
        if (stopped) stop();
        else stops.push(stop);
      } catch (e) {
        onError(e);
        throw e;
      }
    }),
  ).then(() => undefined);
  // `ready` rejecting is for callers who await it; do not leave it unhandled.
  ready.catch(() => {});

  return {
    ready,
    stop() {
      if (stopped) return;
      stopped = true;
      for (const s of stops.splice(0)) {
        try {
          s();
        } catch (e) {
          onError(e);
        }
      }
    },
  };
}
