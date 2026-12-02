import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import {
  createRegistry as createLiteRegistry,
  defineCommand,
  jsonParams,
  toolDefs,
  buildToolNameToIdMap,
  ok,
} from './lite.js';
import { createRegistry, toJsonSchema } from './index.js';

const BOARD = {
  type: 'object',
  properties: {
    items: { type: 'array', items: { type: 'string' } },
    tone: { type: 'string', enum: ['calm', 'urgent'] },
  },
  required: ['items'],
} as const;

const show = defineCommand({
  id: 'board.show',
  title: 'Show cards',
  description: 'Show cards on the board.',
  params: jsonParams<{ items: string[]; tone?: string }>(BOARD),
  execute: ({ items }) => ok(items.length),
});
const clear = defineCommand({ id: 'board.clear', title: 'Clear', execute: () => ok(0) });

describe('toolDefs (acture/lite)', () => {
  it('projects commands with stated schemas, names safe for a model', () => {
    const r = createLiteRegistry();
    r.register(show);
    r.register(clear);
    expect(toolDefs(r)).toEqual([
      { name: 'board_show', description: 'Show cards on the board.', inputSchema: BOARD },
      { name: 'board_clear', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    ]);
    const back = buildToolNameToIdMap(r.list().map((c) => c.id));
    expect(back['board_show']).toBe('board.show');
  });

  it('follows tiers and when, as registry.list does', () => {
    const r = createLiteRegistry();
    r.register(defineCommand({ id: 'a.gated', title: 'g', when: (ctx) => ctx.open === true, execute: () => ok(1) }));
    r.register(defineCommand({ id: 'a.old', title: 'o', tier: 'deprecated', deprecationReason: 'use a.new', execute: () => ok(1) }));
    expect(toolDefs(r, { context: { open: false } })).toEqual([]);
    expect(toolDefs(r, { context: { open: true } }).map((t) => t.name)).toEqual(['a_gated']);
    const old = toolDefs(r, { tiers: ['deprecated'] });
    expect(old[0]!.description).toBe('[DEPRECATED — use a.new]');
  });

  it('names the command whose params states no schema', () => {
    const r = createLiteRegistry();
    r.register(defineCommand({ id: 'a.zod', title: 'z', params: z.object({ q: z.string() }), execute: () => ok(1) }));
    expect(() => toolDefs(r)).toThrow(/a\.zod: params has no jsonSchema/);
  });
});

describe('jsonParams', () => {
  it('checks the arguments at dispatch, shallowly', async () => {
    const r = createLiteRegistry();
    r.register(show);
    expect(await r.dispatch('board.show', { items: ['a', 'b'] })).toEqual({ ok: true, value: 2 });
    for (const bad of [{}, { items: 'a' }, { items: [], tone: 'loud' }, 'x']) {
      const res = await r.dispatch('board.show', bad);
      expect(res.ok).toBe(false);
    }
  });

  it('takes a check of the page\'s own', async () => {
    const anything = jsonParams(BOARD, { check: () => [] });
    expect(anything.safeParse({ items: 3 }).success).toBe(true);
    const noArgs = jsonParams({ type: 'object', properties: {} });
    expect(noArgs.safeParse(undefined)).toEqual({ success: true, data: {} });
  });

  it('is honoured by the full entry\'s toJsonSchema, so every adapter uses it', () => {
    const full = createRegistry();
    full.register(show);
    expect(toJsonSchema(show).inputSchema).toEqual(BOARD);
    expect(toJsonSchema(show, { strict: true }).inputSchema['additionalProperties']).toBe(false);
    expect(BOARD).not.toHaveProperty('additionalProperties'); // strict mode did not mutate it
  });
});
