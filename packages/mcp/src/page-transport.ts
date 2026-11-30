/**
 * A transport for the arrangement where the registry lives in a browser page
 * but the agent loop runs somewhere else (another process, another machine).
 *
 * A page cannot listen for connections, so the usual direction is reversed:
 * the page opens a conversation with the loop (for example a streamed HTTP
 * response or a WebSocket it dials out), the loop's MCP messages
 * (`tools/list`, `tools/call`, ...) come down that stream, and the page posts
 * each answer back. This module is the small seam in the middle: it has no
 * socket of its own, it only moves MCP messages between the SDK `Server`
 * and two functions the host supplies.
 *
 *     const transport = createPageTransport({ post: (msg) => send(msg) });
 *     await createMcpServer(registry, { name: 'my-page', version: '1' })
 *       .connect(transport);
 *     stream.onmessage = (msg) => transport.receive(msg); // host's stream
 *
 * Because it is a standard SDK `Transport`, the whole server comes with it:
 * the handshake, `tools/list`, `tools/call`, resources, and
 * `notifications/tools/list_changed` when the registry changes.
 */

import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

export interface PageTransportOptions {
  /** Send one MCP message (a response or a notification) back to the loop.
   *  May be async; a rejection is reported to the server as a transport error. */
  post: (message: JSONRPCMessage) => void | Promise<void>;
}

export interface PageTransport extends Transport {
  /** Hand the transport one MCP message read from the stream (a request or
   *  notification from the agent loop). Messages that arrive before the
   *  server is connected are queued and delivered on connect. */
  receive(message: JSONRPCMessage): void;
}

/** Build a {@link PageTransport}. Pass it to `server.connect(...)`. */
export function createPageTransport(options: PageTransportOptions): PageTransport {
  const queued: JSONRPCMessage[] = [];
  let started = false;
  let closed = false;

  const transport: PageTransport = {
    async start() {
      started = true;
      for (const message of queued.splice(0)) transport.onmessage?.(message);
    },
    async send(message) {
      if (closed) throw new Error('page transport is closed');
      await options.post(message);
    },
    async close() {
      if (closed) return;
      closed = true;
      transport.onclose?.();
    },
    receive(message) {
      if (closed) return;
      if (started && transport.onmessage) transport.onmessage(message);
      else queued.push(message);
    },
  };
  return transport;
}
