/**
 * `acture-live` — live input streams to acture commands.
 *
 *   source ──► detector ──► LiveEvent ──► gate ──► binding ──► registry.dispatch
 *
 * Stream-agnostic: a microphone keyword spotter, a hand-gesture classifier
 * and a MIDI port all reduce to {@link LiveSource}s emitting
 * {@link LiveEvent}s (`{ source, label, score, t, values? }`). This package
 * owns what is common to all of them: the mapping from labels to commands
 * (plain JSON, editable by a developer now and by an end user through a
 * sparse {@link UserLiveMap}), stabilisation (threshold, hysteresis, dwell,
 * refractory period, grace, cross-source dedup), and the dispatch.
 * Modality-specific detectors live in plugin packages (`acture-live-keywords`
 * for spoken keywords) or in your own code via {@link pushSource}.
 *
 * The hand-written equivalent — what an agent would write into the target
 * project instead of installing this package — is `docs/hand-written-live.md`.
 */

export { bindLive } from './bind.js';
export type { BindLiveOptions, LiveSession } from './bind.js';

export {
  createLiveMapper,
  resolveBindings,
  vocabulary,
  detectConflicts,
  paramsFor,
  matches,
  labelsOf,
  sanitizeUserMap,
  DEFAULT_GATE,
  EMPTY_USER_MAP,
} from './mapping.js';
export type { LiveMapper, LiveMapperOptions, LiveConflict } from './mapping.js';

export { pushSource, replaySource } from './sources.js';
export type { PushSource } from './sources.js';

export type {
  LiveEvent,
  LiveSource,
  SourceInfo,
  Emit,
  Stop,
  GateOptions,
  LiveBinding,
  LiveTrigger,
  LiveTuning,
  LiveOverride,
  UserLiveMap,
  LiveDecision,
} from './types.js';

export { calibrate } from './calibrate.js';
export type { Calibration, CalibrateOptions, LabelCalibration } from './calibrate.js';
