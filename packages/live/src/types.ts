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
  /** When it was observed, in milliseconds, in the detector's own clock
   *  (stamp with the capture time, not the time it was noticed). The gate
   *  uses only these stamps, never the wall clock, so replays are exact. */
  readonly t: number;
  /** Numeric features that ride along (speed, loudness, pitch, …). */
  readonly values?: Readonly<Record<string, number>>;
}

/** What a source pushes events into. */
export type Emit = (event: LiveEvent) => void;

/** What a source is told when it starts. */
export interface SourceInfo {
  /** The labels the current bindings listen for (after the user map). A
   *  keyword source uses this as its vocabulary; others may ignore it. */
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
   *  released (tracking loss, or a one-shot detector such as a keyword spotter). */
  readonly graceMs?: number;
}

/**
 * One entry of the mapping from detections to commands. Plain data, so a
 * developer writes it as JSON and an end user can edit it later.
 */
export interface LiveBinding extends GateOptions {
  /** The label (or synonyms) that triggers the command. */
  readonly on: string | readonly string[];
  /** Restrict to events from this source. Default: any source. */
  readonly source?: string;
  /** The acture command id to dispatch. */
  readonly command: string;
  /** Static params passed to the command. */
  readonly params?: Readonly<Record<string, unknown>>;
  /** Params read from the event: `{ rate: 'speed' }` passes `event.values.speed`
   *  as `rate`. `'score'` and `'t'` read the event's own fields. */
  readonly paramsFrom?: Readonly<Record<string, string>>;
}

/** A binding without its command, as written in a user override. */
export type LiveTrigger = Omit<LiveBinding, 'command'>;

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
  /** Per-label tuning that applies to every binding on that label, e.g. a
   *  user whose "pause" fires too easily raises `{ pause: { minScore: 0.8 } }`. */
  readonly tuning?: Readonly<Record<string, GateOptions>>;
}

/** What the mapper decided for one event: a command to dispatch. */
export interface LiveDecision {
  readonly command: string;
  readonly params: Readonly<Record<string, unknown>> | undefined;
  readonly binding: LiveBinding;
  readonly event: LiveEvent;
}
