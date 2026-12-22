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
  LiveOverride,
  LiveTrigger,
  LiveTuning,
  UserLiveMap,
} from './types.js';

/**
 * Default stabilisation. Tuned for the common case of a one-shot detector
 * (a keyword spotter emits one or a few hits per utterance): a hit at or
 * above 0.5 fires at once (leading edge), repeated hits within 300 ms count
 * as the same utterance, and the same binding cannot fire twice within 1 s.
 * The release threshold defaults to `minScore` (no hysteresis).
 * Frame-wise gesture classifiers usually want `holdMs` (dwell), a
 * `releaseScore` below `minScore` (hysteresis) and a `graceMs` of at least
 * twice their frame interval; set them per binding.
 */
export const DEFAULT_GATE: Readonly<Required<Omit<GateOptions, 'releaseScore'>>> = {
  minScore: 0.5,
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

/* ───────────────────────────── the user map ───────────────────────────── */

const OVERRIDE_KINDS: ReadonlySet<string> = new Set(['replace', 'add', 'remove']);

/**
 * Check a user map read from storage (untrusted input). Returns a map with
 * only the well-formed entries, and the problems found; never throws. A map
 * whose `version` is not 1 is ignored as a whole.
 */
export function sanitizeUserMap(map: unknown): { map: UserLiveMap; problems: string[] } {
  const problems: string[] = [];
  if (map === undefined || map === null) return { map: EMPTY_USER_MAP, problems };
  const m = map as { version?: unknown; overrides?: unknown; tuning?: unknown };
  if (typeof m !== 'object' || m.version !== 1) {
    return { map: EMPTY_USER_MAP, problems: ['user map ignored: version is not 1'] };
  }
  const overrides: Record<string, LiveOverride> = {};
  if (m.overrides !== undefined) {
    if (typeof m.overrides !== 'object' || m.overrides === null) {
      problems.push('overrides ignored: not an object');
    } else {
      for (const [command, o] of Object.entries(m.overrides as Record<string, unknown>)) {
        const kind = (o as { kind?: unknown } | null)?.kind;
        const triggers = (o as { triggers?: unknown } | null)?.triggers;
        if (typeof kind !== 'string' || !OVERRIDE_KINDS.has(kind)) {
          problems.push(`override for '${command}' ignored: unknown kind`);
        } else if (kind !== 'remove' && !(Array.isArray(triggers) && triggers.every(isTrigger))) {
          problems.push(`override for '${command}' ignored: triggers must be a list of { on }`);
        } else {
          overrides[command] = o as LiveOverride;
        }
      }
    }
  }
  const tuning: LiveTuning[] = [];
  if (m.tuning !== undefined) {
    if (!Array.isArray(m.tuning)) problems.push('tuning ignored: not a list');
    else {
      for (const t of m.tuning) {
        const label = (t as { label?: unknown } | null)?.label;
        if (typeof label !== 'string') {
          problems.push('a tuning entry ignored: no label');
          continue;
        }
        const source = (t as { source?: unknown }).source;
        const clean: LiveTuning = { label, ...(typeof source === 'string' ? { source } : {}), ...gateOf(t as GateOptions) };
        const dropped = Object.keys(t as object).filter((k) => !(k in clean));
        if (dropped.length) problems.push(`tuning for '${label}': ignored ${dropped.join(', ')} (not a valid setting)`);
        tuning.push(clean);
      }
    }
  }
  return { map: { version: 1, overrides, tuning }, problems };
}

function isTrigger(t: unknown): boolean {
  const on = (t as { on?: unknown } | null)?.on;
  return typeof on === 'string' || (Array.isArray(on) && on.every((x) => typeof x === 'string'));
}

/**
 * Apply the user's overrides to the developer's bindings. Commands the user
 * did not touch keep their bindings, in their original order; `replace`
 * swaps a command's triggers, `add` appends to them, `remove` drops them.
 * A user trigger inherits `source`, `params`, `paramsFrom` and gate settings
 * from the developer's first binding for its command unless it restates
 * them. An override for a command with no developer binding adds it.
 * (Per-label `tuning` is applied by the gate, per label, not here.)
 */
export function resolveBindings(
  bindings: readonly LiveBinding[],
  userMap: UserLiveMap = EMPTY_USER_MAP,
): LiveBinding[] {
  const overrides = userMap.overrides ?? {};
  const out: LiveBinding[] = [];
  const done = new Set<string>();
  const fromTriggers = (command: string, triggers: readonly LiveTrigger[]): LiveBinding[] => {
    const own = bindings.filter((b) => b.command === command);
    // Inherit everything but the words and the source; the user's own fields win.
    const { on: _on, source: _source, ...inherited } = own[0] ?? ({} as Partial<LiveBinding>);
    const sources = new Set(own.map((b) => anySource(b.source)));
    const source = sources.size === 1 ? [...sources][0] : undefined;
    return triggers.map((t) => withSource({ ...inherited, ...t, command }, t.source ?? source));
  };

  for (const b of bindings) {
    const o = overrides[b.command];
    if (!o) {
      out.push(b);
      continue;
    }
    if (done.has(b.command)) continue; // the override was applied at the first binding
    done.add(b.command);
    if (o.kind === 'replace') out.push(...fromTriggers(b.command, o.triggers));
    else if (o.kind === 'add') {
      out.push(...bindings.filter((x) => x.command === b.command), ...fromTriggers(b.command, o.triggers));
    }
    // 'remove': nothing
  }
  for (const [command, o] of Object.entries(overrides)) {
    if (done.has(command) || bindings.some((b) => b.command === command)) continue;
    if (o.kind !== 'remove') out.push(...fromTriggers(command, o.triggers));
  }
  return out.map((b) => (b.source === '*' ? withSource(b, undefined) : b));
}

/** `'*'` and `undefined` both mean any source. */
const anySource = (s: string | undefined): string | undefined => (s === '*' ? undefined : s);

function withSource(b: LiveBinding, source: string | undefined): LiveBinding {
  const { source: _drop, ...rest } = b;
  const s = anySource(source);
  return s === undefined ? rest : { ...rest, source: s };
}

/**
 * The distinct labels a set of bindings listens for. With `source`, only
 * the bindings that can hear that source: those with that `source` or none.
 */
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

/** Event fields readable by `paramsFrom` (anything else reads `event.values`). */
const EVENT_FIELDS: Readonly<Record<string, (e: LiveEvent) => unknown>> = {
  $score: (e) => e.score,
  $t: (e) => e.t,
  $label: (e) => e.label,
  $source: (e) => e.source,
};

/** Build the params for a decision: static `params`, then `paramsFrom` reads. */
export function paramsFor(
  binding: LiveBinding,
  event: LiveEvent,
): Readonly<Record<string, unknown>> | undefined {
  if (!binding.paramsFrom) return binding.params;
  const out: Record<string, unknown> = { ...(binding.params ?? {}) };
  for (const [param, key] of Object.entries(binding.paramsFrom)) {
    const read = EVENT_FIELDS[key];
    const v = read ? read(event) : event.values?.[key];
    if (v !== undefined) out[param] = v;
  }
  return out;
}

/** Does this binding listen to this event (label and source, ignoring score)? */
export function matches(binding: LiveBinding, event: LiveEvent): boolean {
  if (binding.source !== undefined && binding.source !== event.source) return false;
  return labelsOf(binding).includes(event.label);
}

/* ─────────────────────────────── the gate ─────────────────────────────── */

interface GateParams {
  minScore: number;
  releaseScore: number;
  holdMs: number;
  cooldownMs: number;
  graceMs: number;
}

interface GateState {
  present: boolean;
  since: number; // when the label became present
  lastSeen: number; // last supporting event
  newest: number; // newest stamp seen; older events are late
  fired: boolean; // fired during this presence
  lastFire: number; // -Infinity when never
  firedIds: string[]; // recent occurrence ids that fired (bounded)
}

/** How many fired occurrence ids each gate state remembers. */
const FIRED_ID_MEMORY = 64;

export interface LiveMapperOptions {
  /** The user's layer over `bindings`. Default: none. Pass it through
   *  {@link sanitizeUserMap} first when it comes from storage. */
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
 * Turn events into command decisions. The gate is edge-triggered and kept
 * separately for each (binding, label, source), so synonyms and sources
 * never interfere:
 *
 * - an event with `score >= minScore` makes the label *present*;
 * - it stays present until an event scores below `releaseScore`, or no
 *   supporting event arrives for `graceMs`;
 * - the binding fires once per presence, after `holdMs` of presence, and
 *   not within `cooldownMs` of its previous firing.
 *
 * Gate settings resolve as: the user's tuning for the label (source-specific
 * over source-free), then the binding's own, then `options.gate`, then
 * {@link DEFAULT_GATE}; an unset `releaseScore` follows `minScore`.
 */
export function createLiveMapper(
  bindings: readonly LiveBinding[],
  options: LiveMapperOptions = {},
): LiveMapper {
  const resolved = resolveBindings(bindings, options.userMap);
  const tuning = options.userMap?.tuning ?? [];
  const dedupMs = options.dedupMs ?? 500;
  const lastCommandFire = new Map<string, number>();
  const states = new Map<string, GateState>(); // key: binding index, label, source
  const params = new Map<string, GateParams>();

  const paramsFor_ = (i: number, label: string, source: string): GateParams => {
    const key = `${i}\u0000${label}\u0000${source}`;
    let p = params.get(key);
    if (p) return p;
    const forLabel = tuningFor(tuning, label, source);
    const layers: GateOptions[] = [DEFAULT_GATE, options.gate ?? {}, gateOf(resolved[i]!), ...forLabel.map(gateOf)];
    const pick = <K extends keyof GateOptions>(k: K): GateOptions[K] =>
      layers.reduce<GateOptions[K]>((acc, l) => (l[k] !== undefined ? l[k] : acc), undefined);
    const minScore = pick('minScore')!;
    p = {
      minScore,
      // A release threshold above the on threshold would make the label flicker.
      releaseScore: Math.min(pick('releaseScore') ?? minScore, minScore),
      holdMs: pick('holdMs')!,
      cooldownMs: pick('cooldownMs')!,
      graceMs: pick('graceMs')!,
    };
    params.set(key, p);
    return p;
  };

  const stateFor = (key: string): GateState => {
    let s = states.get(key);
    if (!s) {
      s = { present: false, since: 0, lastSeen: -Infinity, newest: -Infinity, fired: false, lastFire: -Infinity, firedIds: [] };
      states.set(key, s);
    }
    return s;
  };

  const step = (event: LiveEvent): LiveDecision[] => {
    const out: LiveDecision[] = [];
    resolved.forEach((binding, i) => {
      if (!matches(binding, event)) return;
      const g = paramsFor_(i, event.label, event.source);
      const s = stateFor(`${i}\u0000${event.label}\u0000${event.source}`);
      const id = event.id;
      if (id !== undefined && s.firedIds.includes(id)) return; // this occurrence already fired
      if (event.t < s.newest) {
        // Late: only an unfired occurrence re-reported with a passing score may fire.
        if (id === undefined || event.score < g.minScore) return;
        if (Math.abs(event.t - s.lastFire) < g.cooldownMs) return;
        fire(s, binding, event);
        return;
      }
      s.newest = event.t;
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
      fire(s, binding, event);
    });
    return out;

    function fire(s: GateState, binding: LiveBinding, event: LiveEvent): void {
      s.lastFire = event.t;
      if (event.id !== undefined) {
        s.firedIds.push(event.id);
        if (s.firedIds.length > FIRED_ID_MEMORY) s.firedIds.shift();
      }
      // Cross-source dedup is symmetric: a gesture stamped just before a
      // voice command but processed after it is still the same intent.
      const prev = lastCommandFire.get(binding.command);
      if (prev !== undefined && Math.abs(event.t - prev) < dedupMs) return;
      lastCommandFire.set(binding.command, event.t);
      out.push({ command: binding.command, params: paramsFor(binding, event), binding, event });
    }
  };
  const reset = (): void => {
    states.clear();
    lastCommandFire.clear();
  };
  return Object.assign(step, { bindings: resolved, reset });
}

/** The tuning entries for a label of a source, in the order they apply: a source-specific one wins. */
export function tuningFor(tuning: readonly LiveTuning[], label: string, source: string): LiveTuning[] {
  return tuning
    .filter((t) => t.label === label && (t.source === undefined || t.source === source))
    .sort((a, b) => Number(a.source !== undefined) - Number(b.source !== undefined));
}

/** The valid gate settings of a binding or tuning entry, without its other
 *  fields: scores must be numbers in [0, 1], times finite numbers >= 0.
 *  Anything else (a `null` from JSON, a string) is dropped, so it falls back
 *  to the next layer instead of opening the gate. */
export function gateOf(o: GateOptions): GateOptions {
  const score = (v: unknown) => (typeof v === 'number' && v >= 0 && v <= 1 ? v : undefined);
  const time = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
  const out: { -readonly [K in keyof GateOptions]: GateOptions[K] } = {};
  const put = <K extends keyof GateOptions>(k: K, v: GateOptions[K] | undefined) => {
    if (v !== undefined) out[k] = v;
  };
  put('minScore', score(o.minScore));
  put('releaseScore', score(o.releaseScore));
  put('holdMs', time(o.holdMs));
  put('cooldownMs', time(o.cooldownMs));
  put('graceMs', time(o.graceMs));
  return out;
}
