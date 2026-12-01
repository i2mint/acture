/**
 * Shared types for `acture-live`: the stream-agnostic vocabulary.
 *
 *   source ──► detector ──► LiveEvent ──► gate ──► binding ──► registry.dispatch
 *
 * A *source* is anything live (a microphone, a camera, a MIDI port). A
 * *detector* turns its frames into {@link LiveEvent}s: a category (`label`), a
 * confidence (`score`), the time it was observed (`t`), and optional numbers
 * (`values`: speed, loudness, pitch…). acture-live only sees the events, so
 * the source and the detector are one thing to it: a {@link LiveSource}.
 */

/** Unsubscribe / teardown function. */
export type Stop = () => void;

/**
 * One detection. JSON-serialisable, so a stream of them can be recorded and
 * replayed through the same mapper.
 */
export interface LiveEvent {
  /** Which detector stream this came from (e.g. `'voice'`, `'hand'`, `'midi'`). */
  readonly source: string;
  /** The detected category: a keyword, a gesture name, a note. */
  readonly label: string;
  /** Confidence in `[0, 1]`. A detector that is certain (a MIDI note) emits `1`.
   *  A frame-wise classifier may emit `0` for a label to say "released". */
  readonly score: number;
  /** When it was observed, in milliseconds, in ONE monotonic clock shared by
   *  every source of a session: the `performance.now()` domain (convert
   *  `AudioContext` or MIDI timestamps to it). Stamp the capture time, not
   *  the time the event was noticed. The gate uses only these stamps, never
   *  the wall clock, so replays are exact. An event stamped earlier than the
   *  newest one already seen for the same binding, label and source is late:
   *  it is ignored, unless it carries an `id` that has not fired yet. */
  readonly t: number;
  /** Occurrence id, for detectors that report the same occurrence more than
   *  once (a recogniser's interim result, then its more confident final
   *  one). The gate fires at most once per id, and a late re-report with a
   *  better score can still fire if that occurrence never did. */
  readonly id?: string;
  /** Numeric features that ride along (speed, loudness, pitch, …). */
  readonly values?: Readonly<Record<string, number>>;
}

/** What a source pushes events into. */
export type Emit = (event: LiveEvent) => void;

/** What a source is told when it starts. */
export interface SourceInfo {
  /** The source's name: its key in `bindLive({ sources })`. Use it as the
   *  `source` of the events it emits. */
  readonly name: string;
  /** The labels the bindings for this source listen for (bindings with this
   *  `source` or none), after the user map. A keyword source uses this as
   *  its vocabulary; others may ignore it. When the user map changes the
   *  vocabulary, `bindLive` restarts the source with the new labels. */
  readonly labels: readonly string[];
}

/**
 * A live stream of detections. Start it by calling it with an `emit`
 * callback; it returns (or resolves to) its stop function. Async start covers
 * permission prompts (`getUserMedia`) and model loading.
 */
export type LiveSource = (emit: Emit, info: SourceInfo) => Stop | Promise<Stop>;

/**
 * Stabilisation settings for one binding. All times are in milliseconds of
 * event time. Defaults: see {@link DEFAULT_GATE}.
 */
export interface GateOptions {
  /** Score at or above which the label counts as present ("on" threshold). */
  readonly minScore?: number;
  /** Score below which a present label counts as released ("off" threshold).
   *  Below `minScore` gives hysteresis (a Schmitt trigger); equal to it gives none. */
  readonly releaseScore?: number;
  /** Dwell: the label must stay present this long before the command fires. */
  readonly holdMs?: number;
  /** Refractory period: after firing, the binding cannot fire again for this long. */
  readonly cooldownMs?: number;
  /** A present label with no new supporting event for this long counts as
   *  released (tracking loss, or a one-shot detector such as a keyword
   *  spotter). For a frame-wise classifier, set it to at least twice the
   *  frame interval (a 5 fps classifier needs 400 ms or more). */
  readonly graceMs?: number;
}

/**
 * One entry of the mapping from detections to commands. Plain data, so a
 * developer writes it as JSON and an end user can edit it later.
 */
export interface LiveBinding extends GateOptions {
  /** The label (or synonyms) that triggers the command. */
  readonly on: string | readonly string[];
  /** Restrict to events from this source. Default (or `'*'`): any source. */
  readonly source?: string;
  /** The acture command id to dispatch. */
  readonly command: string;
  /** Static params passed to the command. */
  readonly params?: Readonly<Record<string, unknown>>;
  /** Params read from the event: `{ level: 'loudness' }` passes
   *  `event.values.loudness` as `level`. `'$score'` and `'$t'` read the event's
   *  own fields. Read once, when the binding fires (continuous control is not
   *  a v1 feature). */
  readonly paramsFrom?: Readonly<Record<string, string>>;
}

/**
 * A binding without its command, as written in a user override. Fields the
 * user leaves out (`params`, `paramsFrom`, gate settings) are inherited from
 * the developer's first binding for that command, and `source` when all of
 * its developer bindings agree on one; so replacing a word never drops what
 * the command needs. `source: '*'` means any source.
 */
export type LiveTrigger = Omit<LiveBinding, 'command'>;

/** User tuning of the gate for one label, optionally on one source only. */
export interface LiveTuning extends GateOptions {
  readonly label: string;
  /** Restrict to this source (a voice "stop" and a gesture "stop" have
   *  different score scales). Default: every source. */
  readonly source?: string;
}

/** One user override for a single command (same three verbs as acture-hotkeys' keymap). */
export type LiveOverride =
  | { readonly kind: 'replace'; readonly triggers: readonly LiveTrigger[] }
  | { readonly kind: 'add'; readonly triggers: readonly LiveTrigger[] }
  | { readonly kind: 'remove' };

/**
 * The end user's layer over the developer's bindings. SPARSE: only what the
 * user changed appears. JSON-serialisable; persist it wherever the host keeps
 * user settings.
 */
export interface UserLiveMap {
  readonly version: 1;
  /** Per-command trigger overrides, keyed by command id. */
  readonly overrides?: Readonly<Record<string, LiveOverride>>;
  /** Per-label gate tuning, over the developer's settings, e.g. a user whose
   *  "pause" fires too easily adds `{ label: 'pause', minScore: 0.8 }`. It
   *  applies to that label only, not to its synonyms. Source-specific entries
   *  win over source-free ones. */
  readonly tuning?: readonly LiveTuning[];
}

/** What the mapper decided for one event: a command to dispatch. */
export interface LiveDecision {
  readonly command: string;
  readonly params: Readonly<Record<string, unknown>> | undefined;
  readonly binding: LiveBinding;
  readonly event: LiveEvent;
}
