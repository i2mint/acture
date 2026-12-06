/**
 * Strict tool use for the AI SDK projection.
 *
 * Strict mode (`strict: true` on a tool) makes a provider guarantee schema-valid arguments, but it
 * accepts only a subset of JSON Schema (no `minimum`/`maxLength`/`prefixItems`, `additionalProperties:
 * false` on every object) and, on Anthropic, caps the optional parameters across all of a request's
 * strict tools. {@link toStrictSchema} projects a schema onto the subset, moving what it drops into
 * the description in words; {@link optionalCount} measures a schema against the cap. Runtime
 * validation is unaffected: `registry.dispatch` still validates with the command's own schema.
 */

type Json = { [k: string]: unknown };

/** The per-request cap on optional parameters across strict tools (Anthropic's structured outputs). */
export const STRICT_OPTIONAL_LIMIT = 24;

/** Keywords strict tool use keeps. */
export const STRICT_KEYWORDS: ReadonlySet<string> = new Set(['type', 'properties', 'required', 'items', 'anyOf', 'allOf', 'enum', 'const', 'description', 'title', 'additionalProperties', '$ref', '$defs', 'format']);

const STRICT_FORMATS: ReadonlySet<string> = new Set(['date-time', 'time', 'date', 'duration', 'email', 'hostname', 'uri', 'ipv4', 'ipv6', 'uuid']);

/** What a dropped keyword meant, in words for the description. */
const SAY: Record<string, (v: unknown) => string> = {
  minimum: (v) => `>= ${v}`,
  maximum: (v) => `<= ${v}`,
  exclusiveMinimum: (v) => `> ${v}`,
  exclusiveMaximum: (v) => `< ${v}`,
  multipleOf: (v) => `a multiple of ${v}`,
  minLength: (v) => `at least ${v} characters`,
  maxLength: (v) => `at most ${v} characters`,
  pattern: (v) => `matching /${v}/`,
  minItems: (v) => `at least ${v} items`,
  maxItems: (v) => `at most ${v} items`,
  default: (v) => `default ${JSON.stringify(v)}`,
};

function project(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(project);
  if (!node || typeof node !== 'object') return node;
  const out: Json = {};
  const notes: string[] = [];
  for (const [k, v] of Object.entries(node as Json)) {
    if (k === 'properties' || k === '$defs') out[k] = Object.fromEntries(Object.entries(v as Json).map(([p, s]) => [p, project(s)]));
    else if (k === 'oneOf') out.anyOf = project(v);
    else if ((k === 'minItems' || k === 'maxItems') && 'prefixItems' in node) continue; // a tuple's length is said once, below
    else if (k === 'items' && typeof v === 'boolean') continue; // `items: false` closes a tuple; its length goes into the description
    else if (k === 'prefixItems') {
      // A tuple becomes an array of its item type; the length goes into the description.
      const items = (v as unknown[]).map(project);
      const same = items.every((x) => JSON.stringify(x) === JSON.stringify(items[0]));
      out.items = same ? items[0] : { anyOf: items };
      notes.push(`exactly ${items.length} items`);
    } else if (k === 'format' && !STRICT_FORMATS.has(v as string)) notes.push(`format ${v}`);
    else if (k in SAY) notes.push(SAY[k]!(v));
    else if (STRICT_KEYWORDS.has(k)) out[k] = k === 'items' || k === 'anyOf' || k === 'allOf' ? project(v) : v;
    // anything else ($schema, propertyNames, ...) is dropped
  }
  if (out.type === 'object' || out.properties) out.additionalProperties = false;
  if (notes.length) out.description = [out.description, `(${notes.join(', ')})`].filter(Boolean).join(' ');
  return out;
}

/** A JSON Schema projected onto the subset strict tool use accepts (the input is not changed). */
export const toStrictSchema = (schema: Record<string, unknown>): Record<string, unknown> => project(schema) as Record<string, unknown>;

/** Optional parameters in a JSON Schema: object properties not listed as required, at any depth. */
export function optionalCount(schema: unknown): number {
  if (Array.isArray(schema)) return schema.reduce((t: number, x) => t + optionalCount(x), 0);
  if (!schema || typeof schema !== 'object') return 0;
  const s = schema as Json;
  let n = 0;
  if (s.properties && typeof s.properties === 'object') {
    const required = new Set((s.required as string[] | undefined) ?? []);
    for (const [k, v] of Object.entries(s.properties)) n += (required.has(k) ? 0 : 1) + optionalCount(v);
  }
  for (const k of ['items', 'anyOf', 'allOf', 'oneOf', '$defs'] as const) if (s[k]) n += optionalCount(k === '$defs' ? Object.values(s[k] as object) : s[k]);
  return n;
}

/**
 * Which of the schemas get strict mode: in `order`, each whose optional parameters fit what is left
 * of the `budget` (one that does not fit is skipped, and a later, smaller one may still fit).
 */
export function chooseStrict(schemas: ReadonlyMap<string, Record<string, unknown>>, order: readonly string[], budget: number = STRICT_OPTIONAL_LIMIT): Set<string> {
  const chosen = new Set<string>();
  let left = budget;
  for (const id of order) {
    const n = optionalCount(schemas.get(id));
    if (n <= left) chosen.add(id), (left -= n);
  }
  return chosen;
}
