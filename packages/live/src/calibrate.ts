/**
 * Thresholds from room audio. Record what the detectors report while nobody is
 * giving a command (music, talk, a coach), and `calibrate` finds, for each
 * label that fires too often, the `minScore` that brings it under a target
 * number of false accepts per hour.
 *
 * It counts by replaying the trace through {@link createLiveMapper}, so dwell,
 * grace and the refractory period count as they will when the app runs.
 */

import { createLiveMapper, DEFAULT_GATE, matches, resolveBindings, type LiveMapperOptions } from './mapping.js';
import type { LiveBinding, LiveEvent, LiveTuning } from './types.js';

export interface CalibrateOptions extends Pick<LiveMapperOptions, 'userMap' | 'gate'> {
  /** The bindings the app runs with. Events no binding matches are ignored. */
  readonly bindings: readonly LiveBinding[];
  /** False accepts per hour to stay at or under, for each label of each source. */
  readonly targetFaPerHour: number;
  /** How long the trace was recorded for. The events cannot say: silence sends none. */
  readonly durationMs: number;
  /** The spacing of the thresholds tried. Default 0.01. */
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

/**
 * Propose thresholds from a trace of detections made while no command was
 * given, e.g. the events `bindLive`'s `onEvent` saw. It only ever raises a
 * threshold: room audio says nothing about how low one may go.
 */
export function calibrate(trace: readonly LiveEvent[], options: CalibrateOptions): Calibration {
  const { bindings, userMap, gate, targetFaPerHour, durationMs, step = 0.01 } = options;
  if (!(targetFaPerHour >= 0)) throw new RangeError(`targetFaPerHour must be 0 or more, not ${targetFaPerHour}`);
  if (!(durationMs > 0 && Number.isFinite(durationMs))) throw new RangeError(`durationMs must be above 0, not ${durationMs}`);
  if (!(step > 0 && step <= 1)) throw new RangeError(`step must be above 0 and at most 1, not ${step}`);

  const hours = durationMs / HOUR_MS;
  const allowed = Math.floor(targetFaPerHour * hours + 1e-9);
  const resolved = resolveBindings(bindings, userMap);
  const tuned = userMap?.tuning ?? [];

  const streams = new Map<string, LiveEvent[]>();
  for (const event of trace) {
    if (!resolved.some((b) => matches(b, event))) continue;
    const key = JSON.stringify([event.label, event.source]);
    const stream = streams.get(key);
    if (stream) stream.push(event);
    else streams.set(key, [event]);
  }

  const tuning: LiveTuning[] = [];
  const labels = [...streams.values()].map((events): LabelCalibration => {
    const { label, source } = events[0]!;
    const mine = tuned.filter((t) => t.label === label && (t.source === undefined || t.source === source));
    // the user's entry for this label and source, which a new one takes the place of: keep its other settings
    const own = Object.assign({}, ...mine.filter((t) => t.source === source)) as Partial<LiveTuning>;

    /** Events that fired something, with `entry` over everything else. */
    const count = (entry?: LiveTuning): number => {
      const mapper = createLiveMapper(bindings, {
        gate,
        dedupMs: 0,
        userMap: { ...(userMap ?? { version: 1 }), tuning: entry ? [...tuned, entry] : tuned },
      });
      return events.filter((event) => mapper(event).length > 0).length;
    };

    const fired = count();
    if (fired <= allowed) return { label, source, fired, firedAfter: fired, met: true };

    // The highest threshold in force: no proposal goes under it, or a stricter binding would be loosened.
    const inForce = Math.max(
      ...resolved
        .filter((b) => matches(b, events[0]!))
        .map((b) => [DEFAULT_GATE, gate ?? {}, b, ...mine].reduce((score, layer) => layer.minScore ?? score, 0)),
    );
    let best: { minScore: number; firedAfter: number } | undefined;
    // from the top down, to the last threshold before one that fires too often
    for (let i = 0; ; i++) {
      const minScore = Number((1 - i * step).toFixed(10));
      if (minScore <= inForce) break;
      const firedAfter = count({ ...own, label, source, minScore });
      if (firedAfter > allowed) break;
      best = { minScore, firedAfter };
    }
    if (!best) return { label, source, fired, firedAfter: fired, met: false };
    tuning.push({ ...own, label, source, minScore: best.minScore });
    return { label, source, fired, ...best, met: true };
  });

  return { tuning, labels, enoughAudio: targetFaPerHour > 0 && hours >= 3 / targetFaPerHour };
}
