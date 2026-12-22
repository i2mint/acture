/**
 * Thresholds from room audio. Record what the detectors report while nobody is
 * giving a command (music, talk, a coach), and `calibrate` finds, for each
 * label that fires too often, the `minScore` that brings it under a target
 * number of false accepts per hour.
 *
 * It counts by replaying the trace through {@link createLiveMapper}, so dwell,
 * grace and the refractory period count as they will when the app runs.
 */

import { createLiveMapper, DEFAULT_GATE, gateOf, matches, resolveBindings, tuningFor, type LiveMapperOptions } from './mapping.js';
import type { LiveBinding, LiveEvent, LiveTuning } from './types.js';

export interface CalibrateOptions extends Pick<LiveMapperOptions, 'userMap' | 'gate'> {
  /** The bindings the app runs with. Events no binding matches are ignored. */
  readonly bindings: readonly LiveBinding[];
  /** False accepts per hour to stay at or under, for each label of each source. */
  readonly targetFaPerHour: number;
  /** How long was recorded, all recordings together. The events cannot say: silence sends none. */
  readonly durationMs: number;
  /** The spacing of the thresholds tried, 0.001 at least. Default 0.01. */
  readonly step?: number;
}

/** What a trace says about one label of one source. */
export interface LabelCalibration {
  readonly label: string;
  readonly source: string;
  /** Firings at the settings given. */
  readonly fired: number;
  /** The threshold proposed, when the label fired too often and one helps. */
  readonly minScore?: number;
  /** Firings at the settings given, or at the proposed threshold. */
  readonly firedAfter: number;
  /** False when even a `minScore` of 1 fires too often: change the word, or the detector. */
  readonly met: boolean;
}

export interface Calibration {
  /** Entries to add to `UserLiveMap.tuning`, in place of earlier ones for the same label and source. */
  readonly tuning: readonly LiveTuning[];
  readonly labels: readonly LabelCalibration[];
  /**
   * Whether the trace is long enough to mean the target: a label that never
   * fired in less than 3 / `targetFaPerHour` hours may still be over it (95 %
   * confidence). Always false for a target of 0.
   */
  readonly enoughAudio: boolean;
}

const HOUR_MS = 3_600_000;
const LEAST_STEP = 0.001;
/** An event this far behind the newest is no late report: it is from another recording, with a clock of its own. */
const MOST_LATE_MS = 60_000;

/**
 * Propose thresholds from a trace of detections made while no command was
 * given, e.g. the events `bindLive`'s `onEvent` saw. Several recordings go in
 * as a list of traces, never joined into one: each has its own clock.
 *
 * It only ever raises a threshold: room audio says nothing about how low one
 * may go. The proposal is the lowest threshold such that it, and every higher
 * one tried, meets the target; it may be 1, which only a certain detection
 * passes. The clutch and `when` clauses are not considered, so every match
 * counts. Merge `tuning` into the user's map; do not assign it over theirs.
 */
export function calibrate(trace: readonly LiveEvent[] | readonly (readonly LiveEvent[])[], options: CalibrateOptions): Calibration {
  const { bindings, userMap, gate, targetFaPerHour, durationMs, step = 0.01 } = options;
  if (!(targetFaPerHour >= 0)) throw new RangeError(`targetFaPerHour must be 0 or more, not ${targetFaPerHour}`);
  if (!(durationMs > 0 && Number.isFinite(durationMs))) throw new RangeError(`durationMs must be above 0, not ${durationMs}`);
  if (!(step >= LEAST_STEP && step <= 1)) throw new RangeError(`step must be from ${LEAST_STEP} to 1, not ${step}`);

  const hours = durationMs / HOUR_MS;
  const allowed = Math.floor(targetFaPerHour * hours + 1e-9);
  const resolved = resolveBindings(bindings, userMap);
  const tuned = userMap?.tuning ?? [];

  const recordings = (Array.isArray(trace[0]) ? trace : [trace]) as readonly (readonly LiveEvent[])[];
  /** Per label of a source: its events, one list per recording that has any. */
  const streams = new Map<string, LiveEvent[][]>();
  for (const recording of recordings) {
    const here = new Map<string, LiveEvent[]>();
    let newest = -Infinity;
    for (const event of recording) {
      if (event.t < newest - MOST_LATE_MS) {
        throw new RangeError('the clock of the trace goes back: pass each recording as its own list');
      }
      newest = Math.max(newest, event.t);
      if (!resolved.some((b) => matches(b, event))) continue;
      const key = JSON.stringify([event.label, event.source]);
      let events = here.get(key);
      if (!events) {
        here.set(key, (events = []));
        streams.set(key, [...(streams.get(key) ?? []), events]);
      }
      events.push(event);
    }
  }

  const tuning: LiveTuning[] = [];
  const labels = [...streams.values()].map((parts): LabelCalibration => {
    const first = parts[0]![0]!;
    const { label, source } = first;
    const mine = tuningFor(tuned, label, source);
    // the user's entry for this label and source, which a new one takes the place of: keep its other settings
    const own = Object.assign({}, ...mine.filter((t) => t.source === source)) as Partial<LiveTuning>;

    /** Events that fired something, with `entry` over everything else. */
    const count = (entry?: LiveTuning): number => {
      const mapper = createLiveMapper(bindings, {
        gate,
        dedupMs: 0,
        userMap: { ...(userMap ?? { version: 1 }), tuning: entry ? [...tuned, entry] : tuned },
      });
      return parts.reduce((total, events) => {
        mapper.reset();
        return total + events.filter((event) => mapper(event).length > 0).length;
      }, 0);
    };

    const fired = count();
    if (fired <= allowed) return { label, source, fired, firedAfter: fired, met: true };

    // The highest threshold in force: no proposal goes under it, or a stricter binding would be loosened.
    const inForce = Math.max(
      ...resolved
        .filter((b) => matches(b, first))
        .map((b) => [DEFAULT_GATE, gate ?? {}, b, ...mine].map(gateOf).reduce((score, layer) => layer.minScore ?? score, 0)),
    );
    const loudest = parts.flat().reduce((most, event) => Math.max(most, event.score), 0);
    let best: { minScore: number; firedAfter: number } | undefined;
    // from the top down, to the last threshold before one that fires too often
    for (let i = 0; ; i++) {
      const minScore = Number((1 - i * step).toFixed(10));
      if (minScore < inForce) break;
      // above every score nothing fires: no need to replay
      const firedAfter = minScore > loudest ? 0 : count({ ...own, label, source, minScore });
      if (firedAfter > allowed) break;
      best = { minScore, firedAfter };
    }
    if (!best) return { label, source, fired, firedAfter: fired, met: false };
    tuning.push({ ...own, label, source, minScore: best.minScore });
    return { label, source, fired, ...best, met: true };
  });

  return { tuning, labels, enoughAudio: targetFaPerHour > 0 && hours >= 3 / targetFaPerHour };
}
