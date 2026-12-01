/**
 * Source helpers that need no device: a push source (bridge any existing
 * detector, a test, a devtools button) and a replay source (play a recorded
 * event trace back through the same bindings).
 */

import type { Emit, LiveEvent, LiveSource, SourceInfo } from './types.js';

/** `performance.now()` where it exists (browsers, Node), else `Date.now()`. */
function defaultNow(): number {
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  return perf ? perf.now() : Date.now();
}

export interface PushSource {
  /** Pass this to `bindLive({ sources })`. */
  readonly source: LiveSource;
  /** Push an event into every running binding. `t` defaults to `now()`
   *  (`performance.now()`), `score` to 1, `source` to the source's name. */
  push(event: Partial<LiveEvent> & Pick<LiveEvent, 'label'>): void;
  /** The labels the bindings currently listen for (empty before start). */
  readonly labels: readonly string[];
}

/**
 * A source you push events into by hand. This is how an existing detector
 * (a gesture state machine, a MIDI handler, a model you already run) joins
 * acture-live without a dedicated plugin:
 *
 * ```ts
 * const hand = pushSource();
 * bindLive(registry, { sources: { hand: hand.source }, bindings });
 * myGestureMachine.onGesture((g) => hand.push({ label: g.name, score: g.confidence, t: g.capturedAt }));
 * ```
 *
 * Pushed events take the source's name (its key in `bindLive({ sources })`)
 * unless they set `source`.
 */
export function pushSource(options: { now?: () => number } = {}): PushSource {
  const now = options.now ?? defaultNow;
  const sinks = new Set<Emit>();
  let labels: readonly string[] = [];
  let name = 'push';
  const source: LiveSource = (emit: Emit, info: SourceInfo) => {
    sinks.add(emit);
    labels = info.labels;
    name = info.name;
    return () => {
      sinks.delete(emit);
    };
  };
  return {
    source,
    push(partial) {
      const event: LiveEvent = {
        source: partial.source ?? name,
        label: partial.label,
        score: partial.score ?? 1,
        t: partial.t ?? now(),
        ...(partial.values ? { values: partial.values } : {}),
        ...(partial.id !== undefined ? { id: partial.id } : {}),
      };
      for (const emit of [...sinks]) emit(event);
    },
    get labels() {
      return labels;
    },
  };
}

/**
 * Replay a recorded trace (e.g. collected with `bindLive({ onEvent })`)
 * synchronously, with its original stamps. The gate reads only event time,
 * so the decisions are the ones the live run made.
 */
export function replaySource(events: readonly LiveEvent[]): LiveSource {
  return (emit) => {
    for (const e of events) emit(e);
    return () => {};
  };
}
