import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { createRegistry, defineCommand, ok } from 'acture';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { createMcpServer } from './server.js';
import { createPageTransport } from './page-transport.js';

/** The loop's side: an ordinary SDK client whose "wire" is a JSON round trip
 *  to the page's `receive`, and whose inbox is what the page `post`s. */
function loopAndPage() {
  const registry = createRegistry();
  registry.register(
    defineCommand({
      id: 'board.show',
      title: 'Show cards',
      description: 'Show the cards',
      params: z.object({ count: z.number() }),
      execute: ({ count }) => ok({ shown: count }),
    }),
  );

  const loopSide: Transport = {
    async start() {},
    async close() {},
    async send(message) {
      // Delivered asynchronously, as a stream would.
      const wire = JSON.parse(JSON.stringify(message)) as JSONRPCMessage;
      queueMicrotask(() => page.receive(wire));
    },
  };
  const page = createPageTransport({
    post: (message) => {
      const wire = JSON.parse(JSON.stringify(message)) as JSONRPCMessage;
      queueMicrotask(() => loopSide.onmessage?.(wire));
    },
  });
  return { registry, page, loopSide };
}

describe('createPageTransport', () => {
  it('lets a loop outside the page list and call the registry through it', async () => {
    const { registry, page, loopSide } = loopAndPage();
    const server = createMcpServer(registry, { name: 'page', version: '0.0.0' });
    await server.connect(page);
    const client = new Client({ name: 'loop', version: '0.0.0' });
    await client.connect(loopSide);

    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(['board_show']);
    const res = await client.callTool({ name: 'board_show', arguments: { count: 3 } });
    expect(JSON.stringify(res.content)).toContain('shown');
    expect(res.isError).toBeFalsy();
    await client.close();
  });

  it('tells the loop when the registry changes after the conversation opened', async () => {
    const { registry, page, loopSide } = loopAndPage();
    await createMcpServer(registry, { name: 'page', version: '0.0.0' }).connect(page);
    const client = new Client({ name: 'loop', version: '0.0.0' });
    let changed = 0;
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      changed++;
    });
    await client.connect(loopSide);
    registry.register(
      defineCommand({ id: 'board.hide', title: 'Hide', execute: () => ok(undefined) }),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(changed).toBeGreaterThan(0);
    expect((await client.listTools()).tools).toHaveLength(2);
    await client.close();
  });

  it('queues messages that arrive before the server connects', async () => {
    const seen: JSONRPCMessage[] = [];
    const t = createPageTransport({ post: () => {} });
    t.receive({ jsonrpc: '2.0', method: 'notifications/early' });
    t.onmessage = (m) => seen.push(m);
    expect(seen).toHaveLength(0);
    await t.start();
    expect(seen).toHaveLength(1);
  });

  it('reports a failing post as a rejected send, and closes cleanly', async () => {
    const t = createPageTransport({
      post: () => {
        throw new Error('stream gone');
      },
    });
    await expect(t.send({ jsonrpc: '2.0', method: 'x' })).rejects.toThrow('stream gone');
    let closed = false;
    t.onclose = () => {
      closed = true;
    };
    await t.close();
    expect(closed).toBe(true);
    await expect(t.send({ jsonrpc: '2.0', method: 'x' })).rejects.toThrow(/closed/);
  });
});
