import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { checkedSchema, newId, shallowCheck } from './schema-lite.js';

const schema = {
  type: 'object',
  required: ['id', 'name'],
  properties: {
    id: { type: 'string', pattern: '^[a-z]{1,4}$' },
    name: { type: 'string', minLength: 2, maxLength: 3 },
    n: { type: 'integer' },
    f: { type: 'number' },
    maybe: { type: ['boolean', 'null'] },
    kind: { enum: ['a', 2, null] },
    list: { type: 'array' },
    bag: { type: 'object' },
  },
};
const base = { id: 'ab', name: 'xy' };

/** Each input, and whether it conforms. Ajv is the referee: the table cannot drift from the standard. */
const table: [unknown, boolean][] = [
  [base, true],
  [{ ...base, extra: 1 }, true],
  [{ id: 'ab' }, false],
  [{ ...base, id: 'AB' }, false],
  [{ ...base, id: 3 }, false],
  [{ ...base, name: 'x' }, false],
  [{ ...base, name: 'wxyz' }, false],
  [{ ...base, name: '𝒳𝒴𝒵' }, true], // three code points, six UTF-16 units
  [{ ...base, name: '𝒳' }, false],
  [{ ...base, n: 1 }, true],
  [{ ...base, n: 1.5 }, false],
  [{ ...base, f: 1.5 }, true],
  [{ ...base, f: '1' }, false],
  [{ ...base, maybe: null }, true],
  [{ ...base, maybe: 0 }, false],
  [{ ...base, kind: 2 }, true],
  [{ ...base, kind: null }, true],
  [{ ...base, kind: '2' }, false],
  [{ ...base, kind: {} }, false],
  [{ ...base, kind: ['a'] }, false],
  [{ ...base, list: [] }, true],
  [{ ...base, list: {} }, false],
  [{ ...base, bag: [] }, false],
  [null, false],
  [[], false],
  ['text', false],
];

describe('shallowCheck agrees with Ajv on the subset', () => {
  const ajv = new Ajv2020({ strict: false }).compile(schema);
  it.each(table)('%j', (input, valid) => {
    expect(ajv(input)).toBe(valid);
    expect(shallowCheck(schema, input).length === 0).toBe(valid);
  });
});

describe('shallowCheck', () => {
  it('ignores what is outside the subset, including a pattern that does not compile with u', () => {
    const s = { properties: { a: { type: 'string', format: 'email', pattern: '\\-' }, b: { enum: [{ x: 1 }] } } };
    expect(shallowCheck(s, { a: 'no', b: { x: 2 } })).toEqual([]);
    // A primitive is still held to the primitive members of a mixed enum.
    expect(shallowCheck({ properties: { c: { enum: ['a', { x: 1 }] } } }, { c: 'b' })).toHaveLength(1);
  });

  it('reads only own keys, of the schema and of the input', () => {
    expect(shallowCheck({ required: ['toString'] }, {})).toEqual([{ path: ['toString'], message: 'required' }]);
    expect(shallowCheck({ properties: Object.create({ a: { type: 'string' } }) }, { a: 1 })).toEqual([]);
  });
});

describe('checkedSchema', () => {
  it('returns the input itself, or throws a TypeError carrying the issues', () => {
    const s = checkedSchema(schema);
    expect(s.jsonSchema).toBe(schema);
    expect(s.parse(base)).toBe(base);
    expect(() => s.parse({ id: 'ab' })).toThrow(TypeError);
    expect(() => s.parse({ id: 'ab' })).toThrow('name: required');
    expect(s.safeParse(undefined).success).toBe(false);
  });
});

describe('newId', () => {
  it('makes distinct v4 UUIDs', () => {
    const ids = Array.from({ length: 200 }, newId);
    expect(new Set(ids).size).toBe(200);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
