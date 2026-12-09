import { describe, it, expect, vi } from 'vitest';
import { createRegistry, defineCommand, err, ok } from 'acture';
import { createMcpServer } from './server.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { ViewSource } from './resources.js';

function makeViews(): ViewSource {
  return {
    list: () => [{ id: 'app.selection', tier: 'stable' }],
    read: (id) => (id === 'app.selection' ? ['n1'] : undefined),
  };
}

describe('createMcpServer — getState/command tool-name collision guard', () => {
  it('throws when a command sanitizes to the getState tool name (default)', () => {
    const registry = createRegistry();
    // `app.getState` → sanitized wire name `app_getState` === DEFAULT_GET_STATE_TOOL_NAME.
    registry.register(
      defineCommand({ id: 'app.getState', title: 'Get', execute: () => ok(undefined) }),
    );
    expect(() =>
      createMcpServer(registry, {
        name: 't',
        version: '0.0.0',
        views: makeViews(),
        getStateTool: true,
      }),
    ).toThrow(/collides with a command/i);
  });

  it('throws when a command collides with a custom getState tool name', () => {
    const registry = createRegistry();
    // `app.readState` sanitizes (dot → underscore) to `app_readState`.
    registry.register(
      defineCommand({ id: 'app.readState', title: 'Read', execute: () => ok(undefined) }),
    );
    expect(() =>
      createMcpServer(registry, {
        name: 't',
        version: '0.0.0',
        views: makeViews(),
        getStateTool: { name: 'app_readState' },
      }),
    ).toThrow(/collides with a command/i);
  });

  it('does not throw when there is no collision', () => {
    const registry = createRegistry();
    registry.register(
      defineCommand({ id: 'app.search', title: 'Search', execute: () => ok(undefined) }),
    );
    expect(() =>
      createMcpServer(registry, {
        name: 't',
        version: '0.0.0',
        views: makeViews(),
        getStateTool: true,
      }),
    ).not.toThrow();
  });

  it('does not check for a collision when the getState tool is disabled', () => {
    const registry = createRegistry();
    // A command named app.getState is harmless when the getState tool is off.
    registry.register(
      defineCommand({ id: 'app.getState', title: 'Get', execute: () => ok(undefined) }),
    );
    expect(() =>
      createMcpServer(registry, { name: 't', version: '0.0.0', views: makeViews() }),
    ).not.toThrow();
  });
});

describe('createMcpServer — tools/list follows the context (#67)', () => {
  async function listedNames(context: Parameters<typeof createMcpServer>[1]['context']) {
    const registry = createRegistry();
    registry.registerAll([
      defineCommand({ id: 'app.always', title: 'Always', execute: () => ok(undefined) }),
      defineCommand({
        id: 'app.edit.save',
        title: 'Save',
        when: 'editor.focused',
        execute: () => ok(undefined),
      }),
    ]);
    const server = createMcpServer(registry, { name: 't', version: '0.0.0', ...(context ? { context } : {}) });
    const client = new Client({ name: 'c', version: '0.0.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      return (await client.listTools()).tools.map((t) => t.name);
    } finally {
      await client.close();
      await server.close();
    }
  }

  it('hides an unavailable command, and lists everything without a context', async () => {
    expect(await listedNames({ editor: { focused: false } })).toEqual(['app_always']);
    expect(await listedNames({ editor: { focused: true } })).toEqual(['app_always', 'app_edit_save']);
    expect(await listedNames(undefined)).toEqual(['app_always', 'app_edit_save']);
  });

  it('reads a context function per request', async () => {
    let focused = false;
    const registry = createRegistry();
    registry.register(
      defineCommand({ id: 'app.edit.save', title: 'Save', when: 'editor.focused', execute: () => ok(undefined) }),
    );
    const server = createMcpServer(registry, {
      name: 't',
      version: '0.0.0',
      context: () => ({ editor: { focused } }),
    });
    const client = new Client({ name: 'c', version: '0.0.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      expect((await client.listTools()).tools).toHaveLength(0);
      focused = true;
      expect((await client.listTools()).tools).toHaveLength(1);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('dispatches with the current value of a context function', async () => {
    let focused = true;
    const registry = createRegistry();
    registry.register(
      defineCommand({ id: 'app.edit.save', title: 'Save', when: 'editor.focused', execute: () => ok('saved') }),
    );
    const server = createMcpServer(registry, {
      name: 't',
      version: '0.0.0',
      context: () => ({ editor: { focused } }),
    });
    const client = new Client({ name: 'c', version: '0.0.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      const done = await client.callTool({ name: 'app_edit_save', arguments: {} });
      expect(done.isError).toBeFalsy();
      focused = false;
      const refused = await client.callTool({ name: 'app_edit_save', arguments: {} });
      expect(refused.isError).toBe(true);
    } finally {
      await client.close();
      await server.close();
    }
  });
});

async function connected(options: Partial<Parameters<typeof createMcpServer>[1]> = {}) {
  const registry = createRegistry();
  registry.registerAll([
    defineCommand({ id: 'app.search.run', title: 'Search', execute: () => ok({ hits: 2 }) }),
    defineCommand({ id: 'app.fail', title: 'Fail', execute: () => err('nope', 'refused') }),
  ]);
  const server = createMcpServer(registry, { name: 't', version: '0.0.0', ...options });
  const client = new Client({ name: 'c', version: '0.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, close: async () => (await client.close(), await server.close()) };
}

describe('createMcpServer: instructions', () => {
  it('sends a string in the initialize result', async () => {
    const { client, close } = await connected({ instructions: 'Call app_search_run before anything else.' });
    expect(client.getInstructions()).toBe('Call app_search_run before anything else.');
    await close();
  });

  it('sends none for an empty string', async () => {
    const { client, close } = await connected({ instructions: '' });
    expect(client.getInstructions()).toBeUndefined();
    await close();
  });

  it('sends none when none is given', async () => {
    const { client, close } = await connected();
    expect(client.getInstructions()).toBeUndefined();
    await close();
  });
});

describe('createMcpServer: onDispatched', () => {
  it('reports each dispatched call with the command (canonical id), its Result and a duration', async () => {
    const seen: Array<{ id: string; ok: boolean; code?: string; ms: number }> = [];
    const { client, close } = await connected({
      onDispatched: (cmd, result, ms) => seen.push({ id: cmd.id, ok: result.ok, ...(result.ok ? {} : { code: result.error.code }), ms }),
    });
    await client.callTool({ name: 'app_search_run', arguments: {} });
    const refused = await client.callTool({ name: 'app_fail', arguments: {} });
    expect(refused.isError).toBe(true);
    expect(seen.map(({ ms: _ms, ...rest }) => rest)).toEqual([
      { id: 'app.search.run', ok: true },
      { id: 'app.fail', ok: false, code: 'nope' },
    ]);
    expect(seen.every((x) => x.ms >= 0)).toBe(true);
    await close();
  });

  it('measures the duration of the command', async () => {
    const registry = createRegistry();
    registry.register(defineCommand({ id: 'app.slow', title: 'Slow', execute: async () => (await new Promise((r) => setTimeout(r, 30)), ok(1)) }));
    let ms = -1;
    const server = createMcpServer(registry, { name: 't', version: '0.0.0', onDispatched: (_c, _r, d) => (ms = d) });
    const client = new Client({ name: 'c', version: '0.0.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    await client.callTool({ name: 'app_slow', arguments: {} });
    expect(ms).toBeGreaterThanOrEqual(25);
    await client.close();
    await server.close();
  });

  it('also reports a call by its canonical dotted id', async () => {
    const seen: string[] = [];
    const { client, close } = await connected({ onDispatched: (cmd) => seen.push(cmd.id) });
    await client.callTool({ name: 'app.search.run', arguments: {} });
    expect(seen).toEqual(['app.search.run']);
    await close();
  });

  it('logs a rejection of an async hook instead of leaving it unhandled', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client, close } = await connected({ onDispatched: async () => { throw new Error('async boom'); } });
    const reply = await client.callTool({ name: 'app_search_run', arguments: {} });
    expect(reply.isError).toBeFalsy();
    await new Promise((r) => setTimeout(r, 0));
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('app.search.run'), expect.any(Error));
    errors.mockRestore();
    await close();
  });

  it('logs an exception the hook throws and still returns the command result', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let runs = 0;
    const registry = createRegistry();
    registry.register(defineCommand({ id: 'app.once', title: 'Once', execute: () => (runs++, ok('done')) }));
    const server = createMcpServer(registry, { name: 't', version: '0.0.0', onDispatched: () => { throw new Error('hook boom'); } });
    const client = new Client({ name: 'c', version: '0.0.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const r = await client.callTool({ name: 'app_once', arguments: {} });
    expect(r.isError).toBeFalsy();
    expect(runs).toBe(1);
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
    await client.close();
    await server.close();
  });

  it('does not report a call that names no registered command', async () => {
    const seen: string[] = [];
    const { client, close } = await connected({ onDispatched: (cmd) => seen.push(cmd.id) });
    const r = await client.callTool({ name: 'app_nothing', arguments: {} });
    expect(r.isError).toBe(true);
    expect(seen).toEqual([]);
    await close();
  });
});
