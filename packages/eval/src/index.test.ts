import { createRegistry, defineCommand, jsonParams, ok } from 'acture';
import type { Registry } from 'acture';
import { describe, expect, it } from 'vitest';
import { toolIds } from './arms.js';
import {
  armRegistry,
  callCost,
  crossCases,
  meanBy,
  memoryStore,
  replayBackend,
  runCases,
  scoreCalls,
} from './index.js';
import type { Arm, CallCosts, EvalCase, ToolCall, Transcript } from './index.js';

type Garden = { plots: { crop: string; watered: boolean }[] };

/** A made-up app: a garden with plots. */
function openGarden(): { registry: Registry; state: () => Garden } {
  const garden: Garden = { plots: [] };
  const registry = createRegistry();
  registry.registerAll([
    defineCommand({
      id: 'plot.plant',
      title: 'Plant a crop',
      params: jsonParams<{ crop: string }>({
        type: 'object',
        properties: { crop: { type: 'string' } },
        required: ['crop'],
      }),
      execute: ({ crop }) => {
        garden.plots.push({ crop, watered: false });
        return ok(garden.plots.length - 1);
      },
    }),
    defineCommand({
      id: 'plot.water',
      title: 'Water a plot',
      params: jsonParams<{ plot: number }>({ type: 'object', properties: { plot: { type: 'number' } }, required: ['plot'] }),
      execute: ({ plot }) => {
        const target = garden.plots[plot];
        if (!target) throw new Error(`no plot ${plot}`);
        target.watered = true;
        return ok(undefined);
      },
    }),
    defineCommand({ id: 'plot.list', title: 'List plots', execute: () => ok(garden.plots.map((p) => p.crop)) }),
    defineCommand({ id: 'plot.graft', title: 'Graft', tier: 'experimental', execute: () => ok(undefined) }),
    defineCommand({ id: 'plot.reset', title: 'Reset', tier: 'internal', execute: () => ok(undefined) }),
  ]);
  return { registry, state: () => garden };
}

const idsOf = (registry: Registry) => registry.list({ tiers: 'all' }).map((c) => c.id);
const system = () => 'You keep a garden.';
const casesFor = (n: number, arm: Arm = { id: 'base' }): EvalCase[] =>
  crossCases({ requests: Array.from({ length: n }, (_, i) => ({ id: `r${i}`, request: `do ${i}` })), arms: [arm], system });

describe('armRegistry', () => {
  it('gives the stable commands by default, every shown tier for "all", or the named ones', () => {
    const { registry } = openGarden();
    expect(idsOf(armRegistry(registry, { id: 'a' }))).toEqual(['plot.plant', 'plot.water', 'plot.list']);
    expect(idsOf(armRegistry(registry, { id: 'a', commands: 'all' }))).toContain('plot.graft');
    expect(idsOf(armRegistry(registry, { id: 'a', commands: 'all' }))).not.toContain('plot.reset');
    expect(idsOf(armRegistry(registry, { id: 'a', commands: ['plot.graft'] }))).toEqual(['plot.graft']);
    expect(idsOf(armRegistry(registry, { id: 'a', commands: [] }))).toEqual([]);
  });

  it('adds extras', () => {
    const { registry } = openGarden();
    const extra = [defineCommand({ id: 'plot.plantMany', title: 'Plant many', execute: () => ok(undefined) })];
    expect(idsOf(armRegistry(registry, { id: 'a', commands: ['plot.list'], extra }))).toEqual(['plot.list', 'plot.plantMany']);
  });

  it('refuses an unknown, an internal and a repeated command', () => {
    const { registry } = openGarden();
    expect(() => armRegistry(registry, { id: 'a', commands: ['plot.dig'] })).toThrow(/"a".*"plot.dig".*plot.plant/);
    expect(() => armRegistry(registry, { id: 'a', commands: ['plot.reset'] })).toThrow(/internal/);
    expect(() => armRegistry(registry, { id: 'a', commands: ['plot.list', 'plot.list'] })).toThrow(/there twice/);
  });

  it('refuses two commands with one tool name', () => {
    const { registry } = openGarden();
    const extra = [{ id: 'plot_list', title: 'Clash', execute: () => ok(undefined) }];
    expect(() => armRegistry(registry, { id: 'a', extra })).toThrow(/share the tool name "plot_list"/);
  });

  it('honours the default tier of the source registry', () => {
    const source = createRegistry({ defaultTier: 'internal' });
    const hidden = defineCommand({ id: 'x.hidden', title: 'Hidden', execute: () => ok(undefined) });
    source.register(hidden);
    expect(() => armRegistry(source, { id: 'a', commands: ['x.hidden'] })).toThrow(/internal/);
    expect(() => armRegistry(source, { id: 'a', extra: [hidden] })).toThrow(/internal/);
  });

  it('leaves out a function `when` unless it is asked for, as the adapters do', () => {
    const { registry } = openGarden();
    registry.register(defineCommand({ id: 'plot.rake', title: 'Rake', when: () => true, execute: () => ok(undefined) }));
    expect(idsOf(armRegistry(registry, { id: 'a' }))).not.toContain('plot.rake');
    expect(idsOf(armRegistry(registry, { id: 'a', commands: ['plot.rake'] }))).toEqual(['plot.rake']);
  });

  it('dispatches through the app, wrappers included, and only for its own commands', async () => {
    const { registry } = openGarden();
    const log: string[] = [];
    const inner = registry.dispatch;
    registry.dispatch = (id, ...rest) => {
      log.push(id);
      return inner(id, ...rest);
    };
    const view = armRegistry(registry, { id: 'a', commands: ['plot.list'] });
    expect(await view.dispatch('plot.list')).toMatchObject({ ok: true });
    expect(await view.dispatch('plot.graft')).toMatchObject({ ok: false, error: { code: 'unknown_command' } });
    expect(log).toEqual(['plot.list']);
    expect([view.size(), view.has('plot.graft'), view.get('plot.graft')]).toEqual([1, false, undefined]);
    expect(() => view.unregister('plot.list')).toThrow(/fixed view/);
  });

  it('refuses a registry that already took extras', () => {
    const { registry } = openGarden();
    const extra = [defineCommand({ id: 'plot.sow', title: 'Sow', execute: () => ok(undefined) })];
    armRegistry(registry, { id: 'base' });
    armRegistry(registry, { id: 'sow', extra });
    expect(() => armRegistry(registry, { id: 'base' })).toThrow(/"base".*fresh app per case/);
  });

  it('lets an extra stand in for a command the arm leaves out, not for one it has', async () => {
    const extra = [defineCommand({ id: 'plot.list', title: 'List, changed', execute: () => ok('changed') })];
    const view = armRegistry(openGarden().registry, { id: 'a', commands: ['plot.plant'], extra });
    expect(await view.dispatch('plot.list')).toMatchObject({ value: 'changed' });
    expect(() => armRegistry(openGarden().registry, { id: 'a', extra })).toThrow(/"plot.list" is there twice/);
  });
});

describe('crossCases', () => {
  it('crosses requests, arms and trials, and an arm prompt replaces the base one', () => {
    const arms: Arm[] = [{ id: 'base' }, { id: 'terse', prompt: (tool) => `Use ${tool('plot.list')}.` }];
    const cases = crossCases({ requests: [{ id: 'r', request: 'plant' }], arms, system, trials: 2 });
    expect(cases.map((c) => [c.arm.id, c.trial])).toEqual([['base', 0], ['base', 1], ['terse', 0], ['terse', 1]]);
    expect(cases[2]!.system((id) => id.toUpperCase())).toBe('Use PLOT.LIST.');
    expect(() => crossCases({ requests: [], arms, system, trials: 0 })).toThrow(RangeError);
  });
});

describe('runCases', () => {
  it('resumes: a second call runs only what the store lacks, and retries a failure', async () => {
    const store = memoryStore<string>();
    const cases = casesFor(5);
    const seen: string[] = [];
    let flaky = true;
    const run = async (c: EvalCase) => {
      seen.push(c.id);
      if (c.id === 'r1' && flaky) throw new Error('lost connection');
      return c.request;
    };
    const first = await runCases({ cases, run, store, limit: 3 });
    expect(first).toMatchObject({ done: 2, skipped: 0, remaining: 2 });
    expect(first.failed.map((f) => f.key)).toEqual(['base/r1#0']);
    flaky = false;
    seen.length = 0;
    expect(await runCases({ cases, run, store })).toEqual({ done: 3, skipped: 2, failed: [], remaining: 0 });
    expect(seen).toEqual(['r1', 'r3', 'r4']);
    expect(store.records).toHaveLength(5);
  });

  it('never has more than `concurrency` cases in flight', async () => {
    let inFlight = 0;
    let most = 0;
    const run = async () => {
      most = Math.max(most, ++inFlight);
      await new Promise((r) => setTimeout(r, 2));
      inFlight -= 1;
    };
    await runCases({ cases: casesFor(9), run, store: memoryStore(), concurrency: 3 });
    expect(most).toBe(3);
  });

  it('stops for the reason given, keeping the cases in flight', async () => {
    const store = memoryStore<string>();
    const summary = await runCases({
      cases: casesFor(6),
      run: async (c) => c.id,
      store,
      concurrency: 2,
      shouldStop: async ({ done }) => (done >= 2 ? 'budget' : undefined),
    });
    expect(summary.stopped).toBe('budget');
    expect(summary.done).toBe(store.records.length);
    expect(summary.done).toBeGreaterThanOrEqual(2);
    expect(summary.done + summary.remaining).toBe(6);
    expect(summary.remaining).toBeGreaterThan(0);
  });

  it('starts no case twice when shouldStop is slow', async () => {
    const seen: string[] = [];
    const run = async (c: EvalCase) => void seen.push(c.id);
    const shouldStop = () => new Promise<undefined>((r) => setTimeout(() => r(undefined), 1));
    await runCases({ cases: casesFor(5), run, store: memoryStore(), concurrency: 4, shouldStop });
    expect([...seen].sort()).toEqual(['r0', 'r1', 'r2', 'r3', 'r4']);
  });

  it('ends the run when a result cannot be kept', async () => {
    let ran = 0;
    const store = { keys: async () => new Set<string>(), append: async () => Promise.reject(new Error('disk full')) };
    const run = async () => void (ran += 1);
    await expect(runCases({ cases: casesFor(9), run, store, concurrency: 2 })).rejects.toThrow('disk full');
    expect(ran).toBeLessThanOrEqual(2);
  });

  it('ends the run when an async onRecord fails', async () => {
    const onRecord = async () => Promise.reject(new Error('no disk'));
    const options = { cases: casesFor(3), run: async () => 0, store: memoryStore<number>(), onRecord };
    await expect(runCases(options)).rejects.toThrow('no disk');
  });

  it('refuses shared keys and settings that would run nothing', async () => {
    const run = async () => 0;
    const [c] = casesFor(1);
    await expect(runCases({ cases: [c!, c!], run, store: memoryStore() })).rejects.toThrow(/share the key "base\/r0#0"/);
    await expect(runCases({ cases: [c!], run, store: memoryStore(), concurrency: 0 })).rejects.toThrow(RangeError);
    await expect(runCases({ cases: [c!], run, store: memoryStore(), limit: NaN })).rejects.toThrow(RangeError);
  });
});

describe('replayBackend', () => {
  const transcript: Transcript = {
    reply: 'Planted leeks and watered them.',
    turns: 3,
    usage: { inputTokens: 900, outputTokens: 60 },
    calls: [
      { name: 'plot_plant', input: { crop: 'leek' } },
      { name: 'plot_water', input: { plot: 0 } },
      { name: 'plot_water', input: { plot: 7 } },
      { name: 'plot_plant', input: { crop: 3 } },
      { name: 'constructor', input: {} },
    ],
  };

  it('dispatches the recorded calls in order and returns the state they leave', async () => {
    const run = replayBackend({ transcriptOf: () => transcript, open: openGarden });
    const output = await run(casesFor(1)[0]!);
    expect(output.state).toEqual({ plots: [{ crop: 'leek', watered: true }] });
    expect(output).toMatchObject({ reply: transcript.reply, turns: 3, usage: transcript.usage });
    expect(output.calls.map((c) => [c.commandId, c.result.ok ? 'ok' : c.result.error.code])).toEqual([
      ['plot.plant', 'ok'],
      ['plot.water', 'ok'],
      ['plot.water', 'execute_threw'],
      ['plot.plant', 'invalid_params'],
      [undefined, 'unknown_tool'],
    ]);
  });

  it('gives only the arm\'s tools, and replays its own output', async () => {
    const arm: Arm = { id: 'noWater', commands: ['plot.plant'] };
    const first = await replayBackend({ transcriptOf: () => transcript, open: openGarden })(casesFor(1, arm)[0]!);
    expect(first.calls[1]).toMatchObject({ name: 'plot_water', result: { ok: false, error: { code: 'unknown_tool' } } });
    const stored = JSON.parse(JSON.stringify(first)) as Transcript;
    const again = await replayBackend({ transcriptOf: () => stored, open: openGarden })(casesFor(1)[0]!);
    expect(again.calls[1]).toMatchObject({ commandId: 'plot.water', result: { ok: true } });
  });

  it('keeps the transcript as it was when a handler changes its params', async () => {
    const open = () => {
      const registry = createRegistry();
      registry.register(
        defineCommand({ id: 'a.eat', title: 'Eat', execute: (p) => ok((p as { left: string[] }).left.pop()) }),
      );
      return { registry, state: () => undefined };
    };
    const greedy: Transcript = { reply: '', turns: 1, calls: [{ name: 'a_eat', input: { left: ['x'] } }] };
    const output = await replayBackend({ transcriptOf: () => greedy, open })(casesFor(1)[0]!);
    expect(output.calls[0]!.result).toEqual({ ok: true, value: 'x' });
    expect(greedy.calls[0]!.input).toEqual({ left: ['x'] });
  });

  it('reads the context before each call', async () => {
    let open = false;
    const registry = createRegistry();
    registry.registerAll([
      defineCommand({ id: 'gate.open', title: 'Open', execute: () => ok((open = true)) }),
      defineCommand({ id: 'gate.pass', title: 'Pass', when: 'open', execute: () => ok(undefined) }),
    ]);
    const calls = [{ name: 'gate_pass' }, { name: 'gate_open' }, { name: 'gate_pass' }];
    const run = replayBackend({
      transcriptOf: () => ({ reply: '', turns: 1, calls }),
      open: () => ({ registry, state: () => open, context: () => ({ open }) }),
    });
    expect((await run(casesFor(1)[0]!)).calls.map((c) => c.result.ok)).toEqual([false, true, true]);
  });

  it('opens the app with plain data, and gives a call without input an empty one', async () => {
    const infos: unknown[] = [];
    const given: unknown[] = [];
    const open = (info: unknown) => {
      infos.push(info);
      const registry = createRegistry();
      registry.register(
        defineCommand({
          id: 'a.look',
          title: 'Look',
          params: { safeParse: (data: unknown) => (given.push(data), { success: true as const, data }) },
          execute: () => ok(undefined),
        }),
      );
      return { registry, state: () => undefined };
    };
    const seen: Transcript = { reply: '', turns: 1, calls: [{ name: 'a_look' }, { name: 'a_look', input: null }] };
    const output = await replayBackend({ transcriptOf: () => seen, open })(casesFor(1)[0]!);
    expect(infos).toEqual([{ id: 'r0', request: 'do 0', armId: 'base', trial: 0 }]);
    expect(given).toEqual([{}, null]);
    expect(scoreCalls(output.calls, [{ command: 'a.look', input: {} }])).toMatchObject({ matched: 1, missing: 0 });
  });

  it('fails a case that has no transcript', async () => {
    const run = replayBackend({ transcriptOf: () => undefined, open: openGarden });
    const summary = await runCases({ cases: casesFor(1), run, store: memoryStore() });
    expect(String(summary.failed[0]!.error)).toMatch(/No transcript for "r0" under arm "base", trial 0/);
  });
});

describe('scores', () => {
  const call = (commandId: string | undefined, input?: unknown, code?: string): ToolCall => ({
    name: 'x',
    input,
    ...(commandId === undefined ? {} : { commandId }),
    result: code === undefined ? ok(undefined) : { ok: false, error: { code, message: '' } },
  });

  it('puts every call in one bucket', () => {
    const calls = [
      call('plot.plant', { crop: 'leek' }),
      call('plot.list'),
      call('plot.plant', { crop: 3 }, 'invalid_params'),
      call('plot.water', { plot: 7 }, 'execute_threw'),
      call(undefined, {}, 'unknown_tool'),
    ];
    const expected = [{ command: 'plot.plant', input: { crop: 'leek' } }, { command: 'plot.water' }];
    expect(scoreCalls(calls, expected)).toEqual({
      matched: 1, extra: 1, unknownTool: 1, invalidInput: 1, failed: 1, missing: 1,
    });
    expect(scoreCalls([], [])).toEqual({ matched: 0, extra: 0, unknownTool: 0, invalidInput: 0, failed: 0, missing: 0 });
  });

  it('pairs a loose expectation with the call the strict one does not need', () => {
    const calls = [call('a', { n: 1 }), call('a', { n: 2 })];
    expect(scoreCalls(calls, [{ command: 'a' }, { command: 'a', input: { n: 1 } }]).matched).toBe(2);
    expect(scoreCalls([calls[0]!], [{ command: 'a' }, { command: 'a' }])).toMatchObject({ matched: 1, missing: 1 });
  });

  it('matches an input that holds more fields, but not a shorter list or an inherited field', () => {
    const matched = (input: unknown, wanted: unknown) => scoreCalls([call('a', input)], [{ command: 'a', input: wanted }]).matched;
    expect(matched({ a: { b: 1, c: 2 }, d: 3 }, { a: { b: 1 } })).toBe(1);
    expect(matched({ list: [1, 2] }, { list: [1] })).toBe(0);
    expect(matched({ list: [{ a: 1, b: 2 }] }, { list: [{ a: 1 }] })).toBe(1);
    expect(matched({}, { toString: {} })).toBe(0);
    expect(matched(undefined, { a: 1 })).toBe(0);
    expect(matched(undefined, {})).toBe(1);
    expect(matched(null, null)).toBe(1);
    expect(matched(null, {})).toBe(0);
    expect(matched({ a: null }, { a: {} })).toBe(0);
  });

  it('weighs mistakes by the costs given and averages per group', async () => {
    const costs: CallCosts = { missing: 5, extra: 0.5, unknownTool: 2, invalidInput: 1, failed: 1 };
    const transcripts: Record<string, Transcript> = {
      r0: { reply: '', turns: 1, calls: [{ name: 'plot_plant', input: { crop: 'leek' } }] },
      r1: { reply: '', turns: 1, calls: [{ name: 'plot_list' }] },
    };
    const backend = replayBackend({ transcriptOf: (c) => transcripts[c.id], open: openGarden });
    const store = memoryStore<{ arm: string; cost: number }>();
    await runCases({
      cases: [...casesFor(2), ...casesFor(2, { id: 'noList', commands: ['plot.plant'] })],
      store,
      run: async (c) => {
        const score = scoreCalls((await backend(c)).calls, [{ command: 'plot.plant' }]);
        return { arm: c.arm.id, cost: callCost(score, costs) };
      },
    });
    expect(meanBy(store.records, (r) => r.value.arm, (r) => ({ cost: r.value.cost }))).toEqual([
      { group: 'base', n: 2, mean: { cost: 2.75 } },
      { group: 'noList', n: 2, mean: { cost: 3.5 } },
    ]);
  });
});

it('meanBy refuses rows with different metrics', () => {
  const rows: Record<string, number>[] = [{ x: 1 }, { x: 1, y: 2 }];
  expect(() => meanBy(rows, () => 'g', (r) => r)).toThrow(/same metrics/);
  expect(() => meanBy([...rows].reverse(), () => 'g', (r) => r)).toThrow(/same metrics/);
  expect(() => meanBy([{ x: 1 }, { y: 1 }] as Record<string, number>[], (r) => Object.keys(r)[0]!, (r) => r)).toThrow(/same metrics/);
});

it('toolIds has no names of its own', () => {
  expect(toolIds(openGarden().registry).get('constructor')).toBeUndefined();
});
