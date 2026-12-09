/**
 * `acture/schema-lite` — a check of the top level of a JSON Schema, for code
 * that ships neither Zod nor a validator. Imports nothing, so a package that
 * must stay dependency-free can take it as a dev dependency and bundle its
 * JavaScript (type declarations are not inlined: such a package declares its
 * own types for what it exports).
 *
 * It checks an object of named values (a command's arguments, a record): any
 * other input is an issue, whatever the schema's root `type` says.
 *
 * The subset (draft 2020-12), applied to an object and its own properties:
 * `required`, and per property `type`, `enum` (primitive members),
 * `minLength` / `maxLength` (code points) and `pattern` (with the `u` flag).
 * Everything else is ignored rather than rejected: `format`,
 * `additionalProperties`, nested schemas, `$ref`, combinators, and a `pattern`
 * that does not compile with `u`. For more, use a full validator (Ajv).
 */

/** One problem the check found, in the shape `dispatch` reports. */
export interface ParamIssue {
  path: readonly (string | number)[];
  message: string;
}

/** A Zod-shaped checker over a JSON Schema. */
export interface CheckedSchema<T> {
  readonly jsonSchema: Record<string, unknown>;
  safeParse(input: unknown): { success: true; data: T } | { success: false; error: { issues: ParamIssue[] } };
  /** `safeParse`, throwing a `TypeError` that carries the `issues`. */
  parse(input: unknown): T;
}

type Check = (schema: Record<string, unknown>, input: unknown) => ParamIssue[];

const TYPE_OF: Record<string, (v: unknown) => boolean> = {
  string: (v) => typeof v === 'string',
  number: (v) => typeof v === 'number' && Number.isFinite(v),
  integer: (v) => Number.isInteger(v),
  boolean: (v) => typeof v === 'boolean',
  array: (v) => Array.isArray(v),
  object: (v) => typeof v === 'object' && v !== null && !Array.isArray(v),
  null: (v) => v === null,
};

const isRef = (v: unknown): boolean => v !== null && typeof v === 'object';
const own = (o: object, key: string): boolean => Object.prototype.hasOwnProperty.call(o, key);

function typeMatches(type: unknown, value: unknown): boolean {
  const types = Array.isArray(type) ? type : [type];
  return types.some((t) => typeof t !== 'string' || !own(TYPE_OF, t) || TYPE_OF[t]!(value));
}

function compile(pattern: string): RegExp | undefined {
  try {
    return new RegExp(pattern, 'u');
  } catch {
    return undefined;
  }
}

/** What is wrong with one property value, or `undefined`. */
function problem(value: unknown, prop: Record<string, unknown>): string | undefined {
  const { type, enum: members, minLength, maxLength, pattern } = prop;
  if (type !== undefined && !typeMatches(type, value)) return `expected ${JSON.stringify(type)}`;
  // An object or array is not compared with object members (one could equal it deeply).
  if (Array.isArray(members) && !(isRef(value) && members.some(isRef)) && !members.includes(value))
    return `expected one of ${JSON.stringify(members)}`;
  if (typeof value !== 'string') return undefined; // the rest are string keywords
  if (typeof minLength === 'number' && [...value].length < minLength) return `expected at least ${minLength} characters`;
  if (typeof maxLength === 'number' && [...value].length > maxLength) return `expected at most ${maxLength} characters`;
  if (typeof pattern === 'string' && compile(pattern)?.test(value) === false) return `expected to match ${pattern}`;
  return undefined;
}

/** The issues with `input` against the top level of `schema` (see the module doc); none when it passes. */
export function shallowCheck(schema: Record<string, unknown>, input: unknown): ParamIssue[] {
  if (!TYPE_OF.object!(input)) return [{ path: [], message: 'expected an object of arguments' }];
  const args = input as Record<string, unknown>;
  const issues: ParamIssue[] = [];
  for (const key of (schema['required'] as string[] | undefined) ?? []) {
    if (!own(args, key) || args[key] === undefined) issues.push({ path: [key], message: 'required' });
  }
  const properties = (schema['properties'] as Record<string, Record<string, unknown>> | undefined) ?? {};
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined || !own(properties, key)) continue;
    const message = problem(value, properties[key]!);
    if (message) issues.push({ path: [key], message });
  }
  return issues;
}

/** `safeParse` over `schema`: the half of {@link checkedSchema} a command's params need. */
export function safeParser<T>(schema: Record<string, unknown>, check: Check = shallowCheck): CheckedSchema<T>['safeParse'] {
  return (input) => {
    const issues = check(schema, input);
    return issues.length === 0 ? { success: true, data: input as T } : { success: false, error: { issues } };
  };
}

/**
 * `{ jsonSchema, safeParse, parse }` over a JSON Schema, which stays the only
 * statement of the rules. `check` replaces {@link shallowCheck}. The data is
 * the input itself: nothing is stripped, coerced or defaulted, and `undefined`
 * is refused (`jsonParams` alone reads it as no arguments, `{}`).
 */
export function checkedSchema<T = Record<string, unknown>>(
  jsonSchema: Record<string, unknown>,
  options: { check?: Check } = {},
): CheckedSchema<T> {
  const safeParse = safeParser<T>(jsonSchema, options.check);
  return Object.freeze({
    jsonSchema,
    safeParse,
    parse(input: unknown): T {
      const r = safeParse(input);
      if (r.success) return r.data;
      const { issues } = r.error;
      throw Object.assign(new TypeError(issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')), { issues });
    },
  });
}

/** A random UUID (v4). Unlike `crypto.randomUUID`, also available outside a secure context. */
export function newId(): string {
  const { crypto } = globalThis as unknown as { crypto: { getRandomValues(a: Uint8Array): Uint8Array } };
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // variant 10
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
