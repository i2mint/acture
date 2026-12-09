import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ANTHROPIC_STRICT_LIMITS, chooseStrict, strictCost, toAnthropicStrict } from './strict-schema.js';

const js = (schema: z.ZodType) => z.toJSONSchema(schema) as Record<string, unknown>;

describe('toAnthropicStrict', () => {
  it('moves what strict mode cannot take into words, closes objects and turns oneOf into anyOf', () => {
    const { schema, supported, warnings } = toAnthropicStrict(
      js(z.object({ n: z.number().min(1).max(5), s: z.string().min(1).max(9), p: z.tuple([z.number(), z.number()]), u: z.union([z.object({ a: z.string() }), z.object({ b: z.string() })]) })),
    ) as any;
    expect([supported, warnings]).toEqual([true, []]);
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties.n).toEqual({ type: 'number', description: '(>= 1, <= 5)' });
    expect(schema.properties.s.description).toBe('(at least 1 character, at most 9 characters)');
    expect(schema.properties.p).toEqual({ type: 'array', items: { type: 'number' }, description: '(exactly 2 items)' });
    expect(JSON.stringify(schema)).not.toMatch(/oneOf|minimum|maximum|minLength|prefixItems|\$schema/);
    expect(schema.properties.u.anyOf.every((o: any) => o.additionalProperties === false)).toBe(true);
  });

  it('says nothing about the safe-integer bounds z.int() adds', () => {
    expect((toAnthropicStrict(js(z.object({ i: z.int() }))).schema as any).properties.i).toEqual({ type: 'integer' });
  });

  it('keeps only keywords strict mode accepts (a walk over every keyword it leaves)', () => {
    const KEPT = new Set(['type', 'properties', 'required', 'items', 'anyOf', 'allOf', 'enum', 'const', 'description', 'title', 'additionalProperties', '$ref', '$defs', 'definitions', 'format']);
    const walk = (n: unknown, bad: string[] = []): string[] => {
      if (Array.isArray(n)) n.forEach((x) => walk(x, bad));
      else if (n && typeof n === 'object')
        for (const [k, v] of Object.entries(n)) {
          if (k === 'properties' || k === '$defs' || k === 'definitions') Object.values(v as object).forEach((x) => walk(x, bad));
          else (KEPT.has(k) || bad.push(k), walk(v, bad));
        }
      return bad;
    };
    const rich = z.object({ a: z.string().regex(/x/).default('x'), b: z.array(z.number().multipleOf(2)).min(1).max(3), c: z.string().email(), d: z.string().datetime(), e: z.enum(['p', 'q']) });
    expect(walk(toAnthropicStrict(js(rich)).schema)).toEqual([]);
  });

  it('flags what it cannot project: an open object (a record) and a root union', () => {
    const rec = toAnthropicStrict(js(z.object({ m: z.record(z.string(), z.number()) })));
    expect(rec.supported).toBe(false);
    expect(rec.warnings[0]).toMatch(/\.m: an open object/);
    expect(toAnthropicStrict(js(z.union([z.object({ a: z.string() }), z.object({ b: z.string() })]))).supported).toBe(false);
  });

  it('leaves a tuple with a rest element non-strict, whichever keyword comes first', () => {
    const tail = z.tuple([z.string(), z.number()]).rest(z.boolean());
    expect(toAnthropicStrict(js(z.object({ t: tail }))).supported).toBe(false);
    expect(toAnthropicStrict({ type: 'array', items: { type: 'boolean' }, prefixItems: [{ type: 'string' }] }).supported).toBe(false);
    expect(toAnthropicStrict({ type: 'array', prefixItems: [{ type: 'string' }], items: true }).supported).toBe(false);
    expect(toAnthropicStrict({ type: 'array', items: [{ type: 'string' }], additionalItems: { type: 'boolean' } }).supported).toBe(false);
    expect(toAnthropicStrict({ type: 'array', items: [{ type: 'string' }], additionalItems: false }).supported).toBe(true);
    expect(toAnthropicStrict(js(z.object({ t: z.tuple([z.string(), z.number()]) }))).supported).toBe(true);
  });

  it('says the range of a tuple with optional members, in both drafts', () => {
    const tail = z.tuple([z.string(), z.number().optional()]);
    expect(toAnthropicStrict(js(z.object({ t: tail }))).schema.properties).toMatchObject({ t: { description: '(1 to 2 items)' } });
    expect(toAnthropicStrict(z.toJSONSchema(tail, { target: 'draft-7' })).schema.description).toBe('(1 to 2 items)');
    expect(toAnthropicStrict(js(z.tuple([z.string(), z.number()]))).schema.description).toBe('(exactly 2 items)');
  });

  it('projects draft-07 definitions and array-form items, and does not change its input', () => {
    const src = { type: 'object', properties: { a: { $ref: '#/definitions/A' }, t: { type: 'array', items: [{ type: 'number' }, { type: 'number' }] } }, definitions: { A: { type: 'object', properties: { n: { type: 'number', minimum: 1 } } } } };
    const copy = structuredClone(src);
    const { schema } = toAnthropicStrict(src) as any;
    expect(schema.definitions.A.additionalProperties).toBe(false);
    expect(schema.definitions.A.properties.n.description).toBe('(>= 1)');
    expect(schema.properties.t.items).toEqual({ type: 'number' });
    expect(src).toEqual(copy);
  });
});

describe('strictCost', () => {
  it('counts optional and union-typed parameters at any depth', () => {
    const cost = strictCost(js(z.object({ a: z.string(), b: z.string().optional(), c: z.array(z.object({ d: z.number().optional(), e: z.number().nullable() })), f: z.union([z.string(), z.number()]) })));
    expect(cost).toEqual({ optional: 2, unions: 2 });
  });

  it('counts a shared definition at each use, and a recursive one as more than any budget', () => {
    const Addr = { type: 'object', properties: { street: { type: 'string' }, zip: { type: 'string' } }, required: ['street'] };
    const reused = { type: 'object', properties: { home: { $ref: '#/$defs/Addr' }, work: { $ref: '#/$defs/Addr' } }, required: ['home', 'work'], $defs: { Addr } };
    expect(strictCost(reused)).toEqual({ optional: 2, unions: 0 });
    const tree = { type: 'object', properties: { node: { $ref: '#/$defs/Node' } }, required: ['node'], $defs: { Node: { type: 'object', properties: { kids: { type: 'array', items: { $ref: '#/$defs/Node' } } } } } };
    expect(strictCost(tree).optional).toBe(Infinity);
  });
});

describe('chooseStrict', () => {
  const cand = (optional: number, unions = 0, supported = true) => ({ cost: { optional, unions }, supported });
  it('goes in order, skips what does not fit, and leaves out what strict mode cannot take', () => {
    const c = new Map([['a', cand(10)], ['b', cand(10)], ['c', cand(10)], ['d', cand(2)], ['e', cand(0, 0, false)]]);
    expect([...chooseStrict(c, ['a', 'b', 'c', 'd', 'e'])]).toEqual(['a', 'b', 'd']);
    expect([...chooseStrict(c, ['c', 'a', 'b', 'd'])]).toEqual(['c', 'a', 'd']);
  });
  it('also spends the union and the tool-count limits', () => {
    const c = new Map([['a', cand(0, 10)], ['b', cand(0, 10)], ['x', cand(0)], ['y', cand(0)]]);
    expect([...chooseStrict(c, ['a', 'b', 'x', 'y'])]).toEqual(['a', 'x', 'y']);
    expect(chooseStrict(c, ['a', 'b', 'x', 'y'], { tools: 2 }).size).toBe(2);
    expect(ANTHROPIC_STRICT_LIMITS).toEqual({ tools: 20, optional: 24, unions: 16 });
  });
});
