/**
 * Anthropic strict tool use: the JSON Schema subset it accepts, and the request-wide limits.
 *
 * Strict mode (`strict: true` on a tool) makes the provider guarantee schema-valid arguments. It
 * accepts only a subset of JSON Schema (no `minimum`/`maxLength`/`prefixItems`, `additionalProperties:
 * false` on every object) and compiles all of a request's strict schemas into one grammar, so the
 * request is refused past a few limits: 20 strict tools, 24 optional parameters and 16 union-typed
 * parameters in all. {@link toAnthropicStrict} projects a schema onto the subset (what it drops moves
 * into the description in words), {@link strictCost} measures it, {@link chooseStrict} picks which
 * tools to send strict. Runtime validation is the command's own schema, unchanged. OpenAI's strict
 * mode is a different transformation (`toJsonSchema(record, { strict: true })`).
 */

type Json = { [k: string]: unknown };

/** The per-request limits on strict tools (Anthropic's structured outputs). */
export interface StrictLimits {
  tools: number;
  optional: number;
  unions: number;
}
export const ANTHROPIC_STRICT_LIMITS: Readonly<StrictLimits> = { tools: 20, optional: 24, unions: 16 };

/** What a schema spends of the request-wide limits. `Infinity` for a recursive schema, which no budget fits. */
export interface StrictCost {
  optional: number;
  unions: number;
}

const KEPT = new Set(['type', 'properties', 'required', 'items', 'anyOf', 'allOf', 'enum', 'const', 'description', 'title', 'additionalProperties', '$ref', '$defs', 'definitions', 'format']);
const FORMATS = new Set(['date-time', 'time', 'date', 'duration', 'email', 'hostname', 'uri', 'ipv4', 'ipv6', 'uuid']);
const SAFE_INT = Number.MAX_SAFE_INTEGER;

const plural = (n: unknown, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** What a dropped keyword meant, in words for the description (null: say nothing). */
const SAY: Record<string, (v: unknown) => string | null> = {
  minimum: (v) => (typeof v === 'number' && Math.abs(v) >= SAFE_INT ? null : `>= ${v}`),
  maximum: (v) => (typeof v === 'number' && Math.abs(v) >= SAFE_INT ? null : `<= ${v}`),
  exclusiveMinimum: (v) => `> ${v}`,
  exclusiveMaximum: (v) => `< ${v}`,
  multipleOf: (v) => `a multiple of ${v}`,
  minLength: (v) => `at least ${plural(v, 'character')}`,
  maxLength: (v) => `at most ${plural(v, 'character')}`,
  pattern: (v) => `matching /${v}/`,
  minItems: (v) => `at least ${plural(v, 'item')}`,
  maxItems: (v) => `at most ${plural(v, 'item')}`,
  default: (v) => `default ${JSON.stringify(v)}`,
};

export interface AnthropicStrict {
  schema: Record<string, unknown>;
  /** What could not be kept, in words (the schema is still the closest projection). */
  warnings: string[];
  /** False when strict mode cannot take this schema (an open object such as a record, a root union, a tuple with a rest element): send the tool non-strict. */
  supported: boolean;
}

/** A JSON Schema projected onto the subset Anthropic's strict tool use accepts (the input is not changed). */
export function toAnthropicStrict(input: Record<string, unknown>): AnthropicStrict {
  const warnings: string[] = [];
  let supported = true;
  const unsupported = (where: string, why: string) => {
    supported = false;
    warnings.push(`${where || '<root>'}: ${why}`);
  };
  const walk = (node: unknown, path: string): unknown => {
    if (Array.isArray(node)) return node.map((n, i) => walk(n, `${path}[${i}]`));
    if (!node || typeof node !== 'object') return node;
    const src = node as Json;
    const out: Json = {};
    const notes: string[] = [];
    // A tuple with a rest element has no strict form: one `items` schema cannot say "these first,
    // then those", and forcing either refuses valid calls. The rest is `items` beside `prefixItems`
    // (2020-12), or `additionalItems` beside an array `items` (draft-07); `false` closes the tuple.
    const rest = Array.isArray(src.prefixItems) ? src.items : Array.isArray(src.items) ? src.additionalItems : undefined;
    if (rest !== undefined && rest !== false) unsupported(path, 'a tuple with a rest element');
    for (const [k, v] of Object.entries(src)) {
      if (k === 'properties' || k === '$defs' || k === 'definitions') out[k] = Object.fromEntries(Object.entries(v as Json).map(([p, s]) => [p, walk(s, `${path}.${p}`)]));
      else if (k === 'oneOf') out.anyOf = walk(v, path);
      else if (k === 'prefixItems' || (k === 'items' && Array.isArray(v))) {
        // A tuple becomes an array of its item type; the length goes into the description. Like an
        // open object, an open tuple is closed: strict mode cannot say "these, then anything".
        const items = (v as unknown[]).map((n, i) => walk(n, `${path}[${i}]`));
        const same = items.every((x) => JSON.stringify(x) === JSON.stringify(items[0]));
        out.items = same ? items[0] : { anyOf: items };
        // Optional trailing members: zod states the shorter length in `minItems`.
        const least = typeof src.minItems === 'number' && src.minItems < items.length ? src.minItems : items.length;
        notes.push(least === items.length ? `exactly ${plural(least, 'item')}` : `${least} to ${items.length} items`);
      } else if ((k === 'minItems' || k === 'maxItems') && ('prefixItems' in src || Array.isArray(src.items))) continue; // a tuple's length is said once
      else if (k === 'items' && typeof v === 'boolean') continue; // `items: false` closes a tuple
      else if (k === 'additionalProperties' && v !== false) {
        if (v && typeof v === 'object') unsupported(path, 'an open object (a record or catchall): strict mode needs additionalProperties: false');
        // `true` is dropped: the object is closed below
      } else if (k === 'format' && !FORMATS.has(v as string)) notes.push(`format ${v}`);
      else if (k in SAY) {
        const say = SAY[k]!(v);
        if (say) notes.push(say);
      } else if (KEPT.has(k)) out[k] = k === 'items' || k === 'anyOf' || k === 'allOf' ? walk(v, path) : v;
      // anything else ($schema, propertyNames, ...) is dropped
    }
    if ((out.type === 'object' || out.properties) && !('additionalProperties' in out)) out.additionalProperties = false;
    if (notes.length) out.description = [out.description, `(${notes.join(', ')})`].filter(Boolean).join(' ');
    return out;
  };
  const schema = walk(input, '') as Json;
  if (schema.anyOf || schema.allOf) unsupported('', 'a union at the root: strict tool input must be an object');
  return { schema, warnings, supported };
}

/** Optional parameters (object properties not required) and union-typed parameters (`anyOf`, or a `type` list), counted where each `$ref` is used. */
export function strictCost(schema: Record<string, unknown>): StrictCost {
  const defs = { ...((schema.definitions as Json | undefined) ?? {}), ...((schema.$defs as Json | undefined) ?? {}) };
  const walk = (node: unknown, open: readonly string[]): StrictCost => {
    const total: StrictCost = { optional: 0, unions: 0 };
    const add = (c: StrictCost) => ((total.optional += c.optional), (total.unions += c.unions));
    if (!node || typeof node !== 'object') return total;
    if (Array.isArray(node)) return node.forEach((n) => add(walk(n, open))), total;
    const s = node as Json;
    if (typeof s.$ref === 'string') {
      const name = s.$ref.split('/').pop()!;
      if (open.includes(name)) return { optional: Infinity, unions: Infinity }; // recursive
      return defs[name] ? walk(defs[name], [...open, name]) : total;
    }
    if (Array.isArray(s.type) || Array.isArray(s.anyOf) || Array.isArray(s.oneOf)) total.unions += 1;
    if (s.properties && typeof s.properties === 'object') {
      const required = new Set((s.required as string[] | undefined) ?? []);
      for (const [k, v] of Object.entries(s.properties)) (total.optional += required.has(k) ? 0 : 1), add(walk(v, open));
    }
    for (const k of ['items', 'anyOf', 'allOf', 'oneOf'] as const) if (s[k]) add(walk(s[k], open));
    return total;
  };
  return walk(schema, []);
}

export interface StrictCandidate {
  cost: StrictCost;
  supported: boolean;
}

/**
 * Which tools to send strict: in `order`, each one the strict mode supports whose cost fits what is
 * left of the limits (one that does not fit is skipped, and a later, smaller one may still fit).
 */
export function chooseStrict(
  candidates: ReadonlyMap<string, StrictCandidate>,
  order: readonly string[],
  limits: Partial<StrictLimits> = {},
): Set<string> {
  const left = { ...ANTHROPIC_STRICT_LIMITS, ...limits };
  const chosen = new Set<string>();
  for (const id of order) {
    const c = candidates.get(id);
    if (!c || !c.supported || chosen.size >= left.tools || c.cost.optional > left.optional || c.cost.unions > left.unions) continue;
    chosen.add(id);
    left.optional -= c.cost.optional;
    left.unions -= c.cost.unions;
  }
  return chosen;
}
