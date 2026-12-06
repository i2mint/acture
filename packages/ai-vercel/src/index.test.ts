import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { createRegistry, defineCommand, jsonParams, ok, err } from 'acture';
import { optionalCount, toAITools, toStrictSchema, toToolNameMap } from './index.js';

function setup() {
  const registry = createRegistry();
  registry.registerAll([
    defineCommand({
      id: 'app.search',
      title: 'Search',
      description: 'Search the corpus.',
      params: z.object({ query: z.string().min(1) }),
      execute: (p) => ok({ hits: [`hit-for-${p.query}`] }),
    }),
    defineCommand({
      id: 'app.exp.thing',
      title: 'Exp thing',
      tier: 'experimental',
      execute: () => ok(undefined),
    }),
    defineCommand({
      id: 'app.old.thing',
      title: 'Old thing',
      description: 'old.',
      tier: 'deprecated',
      execute: () => ok(undefined),
    }),
    defineCommand({
      id: 'app.broken',
      title: 'Broken',
      params: z.object({ x: z.number() }),
      execute: () => err('bad', 'failed'),
    }),
  ]);
  return { registry };
}

describe('toAITools', () => {
  it('keys by wire-safe tool name (dots replaced) and includes only stable commands by default', () => {
    const { registry } = setup();
    const tools = toAITools(registry);
    // The sanitized name reaches the model; the raw dotted id does NOT.
    expect(Object.keys(tools)).toContain('app_search');
    expect(Object.keys(tools)).not.toContain('app.search');
    expect(Object.keys(tools)).not.toContain('app_exp_thing');
  });

  it('every key matches the OpenAI/Anthropic tool-name regex (refs #24)', () => {
    // Regression: passing dotted command ids straight through made every
    // tool definition rejected by OpenAI/Anthropic with
    // `Invalid 'tools[0].function.name': … expected '^[a-zA-Z0-9_-]+$'`.
    const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;
    const { registry } = setup();
    const tools = toAITools(registry, { tiers: 'all' });
    expect(Object.keys(tools).length).toBeGreaterThan(0);
    for (const key of Object.keys(tools)) {
      expect(key).toMatch(TOOL_NAME);
    }
  });

  it('opt-in to experimental via tiers', () => {
    const { registry } = setup();
    const tools = toAITools(registry, { tiers: ['stable', 'experimental'] });
    expect(Object.keys(tools)).toContain('app_exp_thing');
  });

  it('prefixes [DEPRECATED] on deprecated tool descriptions', () => {
    const { registry } = setup();
    const tools = toAITools(registry, { tiers: ['stable', 'deprecated'] });
    const t = tools['app_old_thing']!;
    expect(t.description).toMatch(/^\[DEPRECATED\]/);
  });

  it('execute() returns the acture Result shape on success', async () => {
    const { registry } = setup();
    const tools = toAITools(registry);
    const t = tools['app_search']!;
    const out = await (t as unknown as { execute: (a: unknown) => Promise<unknown> }).execute(
      { query: 'foo' },
    );
    expect(out).toMatchObject({ ok: true, value: { hits: ['hit-for-foo'] } });
  });

  it('execute() returns the error shape on failure (errors-as-data)', async () => {
    const { registry } = setup();
    const tools = toAITools(registry);
    const t = tools['app_broken']!;
    const out = await (t as unknown as { execute: (a: unknown) => Promise<unknown> }).execute({
      x: 1,
    });
    expect(out).toMatchObject({ ok: false, error: { code: 'bad' } });
  });

  it('fires onDispatched after each tool call with the original cmd record', async () => {
    const { registry } = setup();
    const onDispatched = vi.fn();
    const tools = toAITools(registry, { onDispatched });
    await (tools['app_search'] as unknown as { execute: (a: unknown) => Promise<unknown> }).execute(
      { query: 'x' },
    );
    expect(onDispatched).toHaveBeenCalledOnce();
    // The callback sees the canonical dotted id, not the sanitized name.
    const [cmd] = onDispatched.mock.calls[0]!;
    expect((cmd as { id: string }).id).toBe('app.search');
  });

  it('projects Zod v4 params to a non-empty JSON Schema on `inputSchema`', () => {
    // Two regressions guarded at once.
    //
    // 1. The field is `inputSchema` (AI SDK v5+). On the v4 line it was
    //    `parameters`; a tool object still carrying `parameters` reaches the
    //    model with NO schema at all, so it can never supply arguments.
    // 2. We convert with `z.toJSONSchema()` ourselves rather than passing the
    //    Zod schema through: `ai` v4 converted it with `zod-to-json-schema`
    //    (Zod v3 only) and silently yielded `{}` for a Zod v4 schema. Owning
    //    the conversion decouples us from whatever converter the SDK bundles.
    const { registry } = setup();
    const tools = toAITools(registry);
    const t = tools['app_search'] as unknown as {
      parameters?: unknown;
      inputSchema: {
        jsonSchema?: { type?: string; properties?: Record<string, unknown> };
      };
    };
    expect(t.parameters).toBeUndefined();
    expect(t.inputSchema.jsonSchema?.type).toBe('object');
    expect(t.inputSchema.jsonSchema?.properties ?? {}).toHaveProperty('query');
  });

  it('projects a param-less command to an empty object schema', () => {
    const { registry } = setup();
    const tools = toAITools(registry, { tiers: ['stable', 'experimental'] });
    const schema = (
      tools['app_exp_thing'] as unknown as {
        inputSchema: { jsonSchema?: { type?: string } };
      }
    ).inputSchema;
    expect(schema.jsonSchema?.type).toBe('object');
  });
});

describe('toToolNameMap', () => {
  it('inverts toAITools so consumers can recover cmd.id from a tool-call name', () => {
    const { registry } = setup();
    const tools = toAITools(registry, { tiers: 'all' });
    const nameToId = toToolNameMap(registry, { tiers: 'all' });
    // Every key in the projected tools record has a corresponding id.
    for (const key of Object.keys(tools)) {
      expect(nameToId[key]).toBeDefined();
    }
    expect(nameToId['app_search']).toBe('app.search');
    expect(nameToId['app_exp_thing']).toBe('app.exp.thing');
  });

  it('respects the same tier filter as toAITools', () => {
    const { registry } = setup();
    const map = toToolNameMap(registry); // default: stable only
    expect(map['app_search']).toBe('app.search');
    expect(map['app_exp_thing']).toBeUndefined();
    expect(map['app_old_thing']).toBeUndefined();
  });
});

describe('toAITools — context hides unavailable commands (#67)', () => {
  function gated() {
    const registry = createRegistry();
    registry.registerAll([
      defineCommand({ id: 'app.always', title: 'Always', execute: () => ok(1) }),
      defineCommand({ id: 'app.edit.save', title: 'Save', when: 'editor.focused', execute: () => ok(2) }),
    ]);
    return registry;
  }

  it('projects every command without a context (unchanged)', () => {
    expect(Object.keys(toAITools(gated()))).toEqual(['app_always', 'app_edit_save']);
  });

  it('leaves out a command whose when is false, in the tools and in the name map', () => {
    const options = { context: { editor: { focused: false } } };
    expect(Object.keys(toAITools(gated(), options))).toEqual(['app_always']);
    expect(Object.keys(toToolNameMap(gated(), options))).toEqual(['app_always']);
  });

  it('reads a context function on each build and each dispatch', async () => {
    const registry = gated();
    let focused = false;
    const options = { context: () => ({ editor: { focused } }) };
    expect(Object.keys(toAITools(registry, options))).toEqual(['app_always']);
    focused = true;
    const tools = toAITools(registry, options);
    expect(Object.keys(tools)).toEqual(['app_always', 'app_edit_save']);
    const save = tools['app_edit_save']! as unknown as { execute: (a: unknown) => Promise<unknown> };
    expect(await save.execute({})).toMatchObject({ ok: true, value: 2 });
    focused = false; // dispatch reads the context again: the backstop still holds
    expect(await save.execute({})).toMatchObject({ ok: false });
  });

  it('never runs a function when while building (it may throw on this context)', () => {
    const registry = gated();
    registry.register(
      defineCommand({
        id: 'app.palette.only',
        title: 'Palette only',
        when: (c) => Boolean((c.doc as { open: boolean }).open),
        execute: () => ok(3),
      }),
    );
    expect(Object.keys(toAITools(registry, { context: { editor: { focused: true } } }))).toEqual([
      'app_always',
      'app_edit_save',
    ]);
  });
});

type Wire = { strict?: boolean; inputSchema: { jsonSchema: Record<string, any> }; description?: string };

describe('a command\'s own jsonSchema', () => {
  it('is what the model sees, as toolDefs and the MCP server read it', () => {
    const stated = { type: 'object', properties: { q: { type: 'string', description: 'the query' } }, required: ['q'] };
    const registry = createRegistry();
    registry.register(defineCommand({ id: 'app.find', title: 'Find', params: jsonParams(stated), execute: () => ok(1) }));
    const tool = toAITools(registry)['app_find'] as unknown as Wire;
    expect(tool.inputSchema.jsonSchema).toEqual(stated);
    expect(tool.strict).toBeUndefined();
  });
});

describe('toStrictSchema', () => {
  it('moves what strict mode cannot take into words, closes objects and turns oneOf into anyOf', () => {
    const out = toStrictSchema(
      z.toJSONSchema(
        z.object({
          n: z.number().min(1).max(5),
          s: z.string().min(2).max(9),
          p: z.tuple([z.number(), z.number()]),
          u: z.union([z.object({ a: z.string() }), z.object({ b: z.string() })]),
        }),
      ) as Record<string, unknown>,
    ) as any;
    expect(out.additionalProperties).toBe(false);
    expect(out.properties.n).toEqual({ type: 'number', description: '(>= 1, <= 5)' });
    expect(out.properties.s.description).toBe('(at least 2 characters, at most 9 characters)');
    expect(out.properties.p).toMatchObject({ type: 'array', items: { type: 'number' }, description: '(exactly 2 items)' });
    expect(out.properties.p.prefixItems).toBeUndefined();
    expect(JSON.stringify(out)).not.toMatch(/oneOf|minimum|maximum|minLength|\$schema/);
    expect(out.properties.u.anyOf.every((o: any) => o.additionalProperties === false)).toBe(true);
  });

  it('keeps only keywords strict mode accepts (a walk over every keyword it leaves)', () => {
    const KEPT = new Set(['type', 'properties', 'required', 'items', 'anyOf', 'allOf', 'enum', 'const', 'description', 'title', 'additionalProperties', '$ref', '$defs', 'format']);
    const walk = (n: unknown, bad: string[] = []): string[] => {
      if (Array.isArray(n)) n.forEach((x) => walk(x, bad));
      else if (n && typeof n === 'object')
        for (const [k, v] of Object.entries(n)) {
          if (k === 'properties' || k === '$defs') Object.values(v as object).forEach((x) => walk(x, bad));
          else (KEPT.has(k) || bad.push(k), walk(v, bad));
        }
      return bad;
    };
    const rich = z.object({ a: z.string().regex(/x/).default('x'), b: z.array(z.number().multipleOf(2)).min(1).max(3), c: z.string().email(), d: z.string().datetime(), e: z.enum(['p', 'q']) });
    expect(walk(toStrictSchema(z.toJSONSchema(rich) as Record<string, unknown>))).toEqual([]);
  });

  it('does not change the schema it is given', () => {
    const src = z.toJSONSchema(z.object({ n: z.number().min(1) })) as Record<string, unknown>;
    const copy = structuredClone(src);
    toStrictSchema(src);
    expect(src).toEqual(copy);
  });
});

describe('optionalCount', () => {
  it('counts properties that are not required, at any depth', () => {
    const schema = z.toJSONSchema(z.object({ a: z.string(), b: z.string().optional(), c: z.array(z.object({ d: z.number().optional(), e: z.number() })) })) as Record<string, unknown>;
    expect(optionalCount(schema)).toBe(2);
  });
});

describe('toAITools({ strict })', () => {
  const many = (names: string[], optional: number) => {
    const registry = createRegistry();
    for (const name of names) {
      const shape: Record<string, z.ZodType> = { id: z.string().min(1) };
      for (let i = 0; i < optional; i++) shape[`o${i}`] = z.number().min(0).optional();
      registry.register(defineCommand({ id: `app.${name}`, title: name, params: z.object(shape), execute: () => ok(name) }));
    }
    return registry;
  };

  it('is off by default: no strict flag, the full schema', () => {
    const t = toAITools(many(['a'], 1))['app_a'] as unknown as Wire;
    expect(t.strict).toBeUndefined();
    expect(t.inputSchema.jsonSchema.properties.o0.minimum).toBe(0);
  });

  it('marks tools strict with the projected schema', () => {
    const t = toAITools(many(['a'], 1), { strict: true })['app_a'] as unknown as Wire;
    expect(t.strict).toBe(true);
    expect(t.inputSchema.jsonSchema.additionalProperties).toBe(false);
    expect(t.inputSchema.jsonSchema.properties.o0.minimum).toBeUndefined();
    expect(t.inputSchema.jsonSchema.properties.o0.description).toBe('(>= 0)');
  });

  it('goes strict in priority order until the optional-parameter budget is spent; the rest keep their full schema', () => {
    const registry = many(['a', 'b', 'c'], 10);
    const strict = (opts: object) => {
      const tools = toAITools(registry, { strict: opts }) as unknown as Record<string, Wire>;
      return Object.fromEntries(Object.entries(tools).map(([k, v]) => [k, Boolean(v.strict)]));
    };
    // 10 optionals each, budget 24: two fit.
    expect(strict({})).toEqual({ app_a: true, app_b: true, app_c: false });
    expect(strict({ priority: ['app.c'] })).toEqual({ app_a: true, app_b: false, app_c: true });
    expect(strict({ budget: 9 })).toEqual({ app_a: false, app_b: false, app_c: false });
    const tools = toAITools(registry, { strict: { priority: ['app.c'] } }) as unknown as Record<string, Wire>;
    expect(tools['app_b']!.inputSchema.jsonSchema.properties.o0.minimum).toBe(0); // non-strict: unprojected
  });

  it('lets a smaller tool still fit after a larger one was skipped', () => {
    const registry = many(['big'], 30);
    registry.register(defineCommand({ id: 'app.small', title: 'small', params: z.object({ x: z.string() }), execute: () => ok(1) }));
    const tools = toAITools(registry, { strict: true }) as unknown as Record<string, Wire>;
    expect([tools['app_big']!.strict, tools['app_small']!.strict]).toEqual([undefined, true]);
  });

  it('still validates with the command\'s own schema when dispatched', async () => {
    const registry = many(['a'], 1);
    const t = toAITools(registry, { strict: true })['app_a'] as unknown as { execute: (a: unknown) => Promise<{ ok: boolean }> };
    expect((await t.execute({ id: '' })).ok).toBe(false); // min(1) was dropped from the wire schema but enforced here
    expect((await t.execute({ id: 'x' })).ok).toBe(true);
  });
});
