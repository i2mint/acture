/**
 * `bindLive`: the imperative shell. Starts the sources, runs every event
 * through the mapper, and dispatches the decisions through an acture
 * registry. Mirrors `acture-hotkeys`' `bindHotkeys`: a registry in, a
 * running session out.
 */

import type { AnyCommandRecord, Context, Registry, Result, Tier } from 'acture';
import {
  createLiveMapper,
  sanitizeUserMap,
  vocabulary,
  type LiveMapper,
  type LiveMapperOptions,
} from './mapping.js';
import type {
  LiveBinding,
  LiveDecision,
  LiveEvent,
  LiveSource,
  Stop,
  UserLiveMap,
} from './types.js';

export interface BindLiveOptions extends Omit<LiveMapperOptions, 'userMap'> {
  /** The live sources, by name (late fusion: each emits its own events).
   *  The name is the source's `SourceInfo.name`, and each source is told
   *  only the labels of the bindings that can hear it. */
  readonly sources: Readonly<Record<string, LiveSource>>;
  /** The developer's mapping from labels to commands. */
  readonly bindings: readonly LiveBinding[];
  /** The user's layer over `bindings`, typically read from storage. It is
   *  checked ({@link sanitizeUserMap}); bad entries are skipped and reported
   *  to `onError`, never thrown. Default: none. */
  readonly userMap?: unknown;
  /** Context for when-clause evaluation at dispatch time. Default: empty.
   *  This is also the clutch: bind a wake word to a command that sets
   *  `armed` in your state, and give the other commands `when: 'armed'`. */
  readonly contextProvider?: () => Context;
  /** Tiers of commands live input may dispatch. Default: `['stable']`, as
   *  for hotkeys. A decision for a command outside them is not dispatched. */
  readonly tiers?: readonly Tier[] | 'all';
  /** Called for every event with the decisions it produced (possibly none):
   *  feed a "heard: pause" indicator, a calibration view, or a trace. */
  readonly onEvent?: (event: LiveEvent, decisions: readonly LiveDecision[]) => void;
  /** Called after each dispatch, with its result (errors as data). */
  readonly onDispatched?: (
    cmd: AnyCommandRecord | undefined,
    result: Result<unknown>,
    decision: LiveDecision,
  ) => void;
  /** Called on any error: a source that fails to start or throws, a bad user
   *  map entry, a throwing callback. Default: `console.error`. */
  readonly onError?: (error: unknown) => void;
}

/** Default error reporter: `console.error`, without requiring DOM/Node lib types. */
function reportError(e: unknown): void {
  (globalThis as { console?: { error(...args: unknown[]): void } }).console?.error('[acture-live]', e);
}

/** A running live binding. */
export interface LiveSession {
  /** Resolves when every source has started (permissions granted, models
   *  loaded); rejects with the first source that failed. */
  readonly ready: Promise<void>;
  /** Apply a new user map (an edit in a settings panel): the gate starts
   *  afresh, and sources whose vocabulary changed are restarted with the
   *  new labels. Resolves when they are listening again. */
  setUserMap(userMap: unknown): Promise<void>;
  /** The bindings in effect. */
  readonly bindings: readonly LiveBinding[];
  /** Stop every source. Idempotent. */
  stop(): void;
}

/**
 * Start the sources and route their detections to registry commands.
 *
 * ```ts
 * const session = bindLive(registry, {
 *   sources: { voice: keywordSource() },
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
  const onError = options.onError ?? reportError;
  const contextProvider = options.contextProvider ?? (() => ({}));
  const tiers = options.tiers ?? ['stable'];
  const guard = <A extends unknown[]>(fn: ((...a: A) => void) | undefined, ...args: A): void => {
    if (!fn) return;
    try {
      fn(...args);
    } catch (e) {
      onError(e);
    }
  };

  const buildMapper = (raw: unknown): LiveMapper => {
    const { map, problems } = sanitizeUserMap(raw);
    for (const p of problems) onError(new Error(`acture-live: ${p}`));
    return createLiveMapper(options.bindings, { ...options, userMap: map as UserLiveMap });
  };
  let mapper = buildMapper(options.userMap);
  let stopped = false;
  // One slot per running source; `started` settles when its start does, so a
  // restart never overlaps a start still in flight.
  const running = new Map<string, { stop: Stop | null; labels: readonly string[]; started: Promise<void> }>();
  let edits: Promise<void> = Promise.resolve(); // user-map edits apply one at a time

  const allowed = (id: string): boolean =>
    registry.list(tiers === 'all' ? { tiers: 'all' } : { tiers }).some((c) => c.id === id);

  const dispatch = (d: LiveDecision): void => {
    if (!allowed(d.command)) {
      onError(new Error(`acture-live: '${d.command}' is not a registered command in tiers ${String(tiers)}`));
      return;
    }
    let ctx: Context;
    try {
      ctx = contextProvider();
    } catch (e) {
      onError(e);
      return;
    }
    registry
      .dispatch(d.command, d.params, ctx)
      .then((result) => options.onDispatched?.(registry.get(d.command), result, d))
      .catch(onError);
  };

  const emit = (event: LiveEvent): void => {
    if (stopped) return;
    let decisions: LiveDecision[];
    try {
      decisions = mapper(event);
    } catch (e) {
      onError(e);
      return;
    }
    guard(options.onEvent, event, decisions);
    for (const d of decisions) dispatch(d);
  };

  const startSource = (name: string, source: LiveSource): Promise<void> => {
    const labels = vocabulary(mapper.bindings, { source: name });
    const slot = { stop: null as Stop | null, labels, started: Promise.resolve() };
    running.set(name, slot);
    slot.started = (async () => {
      try {
        const stop = await source(emit, { name, labels });
        if (stopped || running.get(name) !== slot) stop();
        else slot.stop = stop;
      } catch (e) {
        onError(e);
        throw e;
      }
    })();
    return slot.started;
  };
  const stopSource = (name: string): void => {
    const slot = running.get(name);
    running.delete(name);
    if (slot?.stop) guard(slot.stop);
  };

  const ready = Promise.all(
    Object.entries(options.sources).map(([name, source]) => startSource(name, source)),
  ).then(() => undefined);
  ready.catch(() => {}); // rejection is for callers who await it

  return {
    ready,
    get bindings() {
      return mapper.bindings;
    },
    setUserMap(userMap) {
      const apply = async (): Promise<void> => {
        if (stopped) return;
        mapper = buildMapper(userMap);
        const restarts: Promise<void>[] = [];
        for (const [name, source] of Object.entries(options.sources)) {
          const slot = running.get(name);
          if (sameSet(vocabulary(mapper.bindings, { source: name }), slot?.labels ?? [])) continue;
          restarts.push(
            (async () => {
              await slot?.started.catch(() => {}); // never two instances of one source
              if (stopped) return;
              stopSource(name);
              await startSource(name, source);
            })(),
          );
        }
        await Promise.all(restarts);
      };
      edits = edits.catch(() => {}).then(apply);
      return edits;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      for (const name of [...running.keys()]) stopSource(name);
    },
  };
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x));
}
