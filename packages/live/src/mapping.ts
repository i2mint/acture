/**
 * The functional core of `acture-live`: resolve the developer's bindings
 * under the user's map, then turn events into command decisions through a
 * stateful gate (threshold, hysteresis, dwell, refractory period, grace).
 *
 * Nothing here touches the DOM, a clock or a registry: `createLiveMapper`
 * is a pure step function over stamped events, so a recorded event stream
 * replays to the same decisions.
 */

import type {
  GateOptions,
  LiveBinding,
  LiveDecision,
  LiveEvent,
  LiveTrigger,
  UserLiveMap,
} from './types.js';

/**
 * Default stabilisation. Tuned for the common case of a one-shot detector
 * (a keyword spotter emits one or a few hits per utterance): a hit at or
 * above 0.5 fires at once (leading edge), repeated hits within 300 ms count
 * as the same utterance, and the same binding cannot fire twice within 1 s.
 * Frame-wise gesture classifiers usually want `holdMs` (dwell) and a
 * `releaseScore` below `minScore` (hysteresis); set them per binding.
 */
export const DEFAULT_GATE: Required<GateOptions> = {
  minScore: 0.5,
  releaseScore: 0.5,
  holdMs: 0,
  cooldownMs: 1000,
  graceMs: 300,
};

/** The empty user map: every binding as the developer wrote it. */
export const EMPTY_USER_MAP: UserLiveMap = { version: 1 };

/** Normalise `on` to an array of labels. */
export function labelsOf(binding: Pick<LiveBinding, 'on'>): readonly string[] {
  return typeof binding.on === 'string' ? [binding.on] : binding.on;
}

/**
 * Apply the user's overrides to the developer's bindings. Commands the user
 * did not touch keep their bindings, in their original order; `replace`
 * swaps a command's triggers, `add` appends to them, `remove` drops them.
 * An override for a command with no developer binding adds it (so a user can
 * bind a command the developer left unbound). Per-label `tuning` is merged
 * into every binding on that label, over the binding's own gate settings.
 */
export function resolveBindings(
  bindings: readonly LiveBinding[],
  userMap: UserLiveMap = EMPTY_USER_MAP,
): LiveBinding[] {
  const overrides = userMap.overrides ?? {};
  const out: LiveBinding[] = [];
  const seen = new Set<string>();
  const withCommand = (command: string, triggers: readonly LiveTrigger[]): LiveBinding[] =>
    triggers.map((t) => ({ ...t, command }));

  for (const b of bindings) {
    const o = overrides[b.command];
    if (!o) {
      out.push(b);
      continue;
    }
    if (seen.has(b.command)) continue; // the override was applied at the first binding
    seen.add(b.command);
    const base = bindings.filter((x) => x.command === b.command);
    if (o.kind === 'replace') out.push(...withCommand(b.command, o.triggers));
    else if (o.kind === 'add') out.push(...base, ...withCommand(b.command, o.triggers));
    // 'remove': nothing
  }
  for (const [command, o] of Object.entries(overrides)) {
    if (seen.has(command) || bindings.some((b) => b.command === command)) continue;
    if (o.kind !== 'remove') out.push(...withCommand(command, o.triggers));
  }
  return applyTuning(out, userMap.tuning);
}

function applyTuning(
  bindings: LiveBinding[],
  tuning: UserLiveMap['tuning'],
): LiveBinding[] {
  if (!tuning || Object.keys(tuning).length === 0) return bindings;
  return bindings.map((b) => {
    let merged: LiveBinding = b;
    for (const label of labelsOf(b)) {
      const t = tuning[label];
      if (t) merged = { ...merged, ...t };
    }
    return merged;
  });
}

/** The distinct labels a set of bindings listens for (optionally for one source). */
export function vocabulary(
  bindings: readonly LiveBinding[],
  options: { source?: string } = {},
): string[] {
  const labels = new Set<string>();
  for (const b of bindings) {
    if (options.source !== undefined && b.source !== undefined && b.source !== options.source) {
      continue;
    }
    for (const l of labelsOf(b)) labels.add(l);
  }
  return [...labels];
}

/** A label bound to two or more different commands (after the user map). */
export interface LiveConflict {
  readonly label: string;
  readonly source: string | undefined;
  readonly commands: string[];
}

/**
 * Labels that would trigger more than one command. Every matching binding
 * fires, so this is almost always a mistake in a user's edit; surface it at
 * edit time ("'stop' is already bound to Pause").
 */
export function detectConflicts(bindings: readonly LiveBinding[]): LiveConflict[] {
  const table = new Map<string, { label: string; source: string | undefined; commands: Set<string> }>();
  for (const b of bindings) {
    for (const label of labelsOf(b)) {
      const key = `${b.source ?? '*'}\u0000${label}`;
      const entry = table.get(key) ?? { label, source: b.source, commands: new Set<string>() };
      entry.commands.add(b.command);
      table.set(key, entry);
    }
  }
  return [...table.values()]
    .filter((e) => e.commands.size > 1)
    .map((e) => ({ label: e.label, source: e.source, commands: [...e.commands] }));
}

/** Build the params for a decision: static `params`, then `paramsFrom` reads. */
export function paramsFor(
  binding: LiveBinding,
  event: LiveEvent,
): Readonly<Record<string, unknown>> | undefined {
  if (!binding.paramsFrom) return binding.params;
  const out: Record<string, unknown> = { ...(binding.params ?? {}) };
  for (const [param, key] of Object.entries(binding.paramsFrom)) {
    const v = key === 'score' ? event.score : key === 't' ? event.t : event.values?.[key];
    if (v !== undefined) out[param] = v;
  }
  return out;
}

/** Does this binding listen to this event (label and source, ignoring score)? */
export function matches(binding: LiveBinding, event: LiveEvent): boolean {
  if (binding.source !== undefined && binding.source !== event.source) return false;
  return labelsOf(binding).includes(event.label);
}

interface GateState {
  present: boolean;
  since: number; // when the label became present
  lastSeen: number; // last supporting event
  fired: boolean; // fired during this presence
  lastFire: number; // -Infinity when never
}

export interface LiveMapperOptions {
  /** The user's layer over `bindings`. Default: none. */
  readonly userMap?: UserLiveMap;
  /** Gate defaults for bindings that do not set their own. Default: {@link DEFAULT_GATE}. */
  readonly gate?: GateOptions;
  /** Arbitration across bindings and sources: the same command cannot fire
   *  twice within this window, whichever binding or source triggers it
   *  (voice and gesture saying "next" together dispatch once). Default: 500. */
  readonly dedupMs?: number;
}

/** A stateful step function: one event in, zero or more decisions out. */
export interface LiveMapper {
  (event: LiveEvent): LiveDecision[];
  /** The bindings in effect (developer bindings under the user map). */
  readonly bindings: readonly LiveBinding[];
  /** Forget all gate state (e.g. after the stream restarts). */
  reset(): void;
}

/**
 * Turn events into command decisions. Per binding, the gate is edge-triggered:
 *
 * - an event with `score >= minScore` makes the label *present*;
 * - it stays present until an event scores below `releaseScore`, or no
 *   supporting event arrives for `graceMs`;
 * - the binding fires once per presence, after `holdMs` of presence, and
 *   not within `cooldownMs` of its previous firing.
 *
 * Every matching binding is gated independently, so one event can fire
 * several commands (see {@link detectConflicts}).
 */
export function createLiveMapper(
  bindings: readonly LiveBinding[],
  options: LiveMapperOptions = {},
): LiveMapper {
  const resolved = resolveBindings(bindings, options.userMap);
  const defaults = { ...DEFAULT_GATE, ...(options.gate ?? {}) };
  const gates = resolved.map((b) => {
    const minScore = b.minScore ?? defaults.minScore;
    return {
      binding: b,
      minScore,
      // A release threshold above the on threshold would make the label flicker;
      // clamp it, and let an unset release follow the binding's own minScore.
      releaseScore: Math.min(b.releaseScore ?? (b.minScore ?? defaults.releaseScore), minScore),
      holdMs: b.holdMs ?? defaults.holdMs,
      cooldownMs: b.cooldownMs ?? defaults.cooldownMs,
      graceMs: b.graceMs ?? defaults.graceMs,
    };
  });
  const dedupMs = options.dedupMs ?? 500;
  const lastCommandFire = new Map<string, number>();
  let states: GateState[] = [];
  const reset = (): void => {
    states = gates.map(() => ({
      present: false,
      since: 0,
      lastSeen: -Infinity,
      fired: false,
      lastFire: -Infinity,
    }));
    lastCommandFire.clear();
  };
  reset();

  const step = (event: LiveEvent): LiveDecision[] => {
    const out: LiveDecision[] = [];
    gates.forEach((g, i) => {
      if (!matches(g.binding, event)) return;
      const s = states[i]!;
      if (s.present && event.t - s.lastSeen > g.graceMs) {
        s.present = false; // the previous presence lapsed
      }
      if (s.present) {
        if (event.score < g.releaseScore) {
          s.present = false;
          return;
        }
        s.lastSeen = event.t;
      } else {
        if (event.score < g.minScore) return;
        s.present = true;
        s.since = event.t;
        s.lastSeen = event.t;
        s.fired = false;
      }
      if (s.fired) return;
      if (event.t - s.since < g.holdMs) return;
      if (event.t - s.lastFire < g.cooldownMs) return;
      s.fired = true; // consumed even when deduplicated below: one presence, one chance
      s.lastFire = event.t;
      const prev = lastCommandFire.get(g.binding.command) ?? -Infinity;
      if (event.t - prev < dedupMs) return;
      lastCommandFire.set(g.binding.command, event.t);
      out.push({
        command: g.binding.command,
        params: paramsFor(g.binding, event),
        binding: g.binding,
        event,
      });
    });
    return out;
  };
  return Object.assign(step, { bindings: resolved, reset });
}
