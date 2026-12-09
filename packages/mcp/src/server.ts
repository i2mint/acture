/**
 * MCP server adapter — wraps `@modelcontextprotocol/sdk`'s `Server`
 * and wires the registry through `tools/list` and `tools/call`. Fires
 * `notifications/tools/list_changed` when the registry's tier-filtered
 * view changes (e.g., a command graduates from experimental to stable
 * via re-registration).
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  SubscribeRequestSchema,
  UnsubscribeRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';
import type { AnyCommandRecord, Registry, Result, Tier } from 'acture';
import { buildToolsList, formatToolResponse, resolveContext, resolveDispatchId } from './tools.js';
import type { ContextSource } from './tools.js';
import {
  buildResourcesList,
  buildGetStateTool,
  callGetState,
  readResource,
  DEFAULT_GET_STATE_TOOL_NAME,
  type BuildResourcesListOptions,
  type GetStateToolOptions,
  type ViewSource,
} from './resources.js';

export interface CreateMcpServerOptions {
  /** Server name advertised in the MCP handshake. */
  name: string;
  /** Server version. Typically the consumer's package version. */
  version: string;
  /** Tier filter applied to `tools/list`. Default `['stable']`. */
  tiers?: readonly Tier[] | 'all';
  /** The context for `when` clauses: commands whose `when` is false in it are
   *  left out of `tools/list` (an unavailable tool only invites a failed call;
   *  `when_clause_failed` at dispatch remains the backstop), and it is passed
   *  to `dispatch` on every tool call. A function is called on every request,
   *  so the list and the dispatches follow a context that changes. The server
   *  does not know when it changes: tell clients with
   *  `server.notification({ method: 'notifications/tools/list_changed' })`.
   *  Omit it and every command that passes the tier filter is listed. */
  context?: ContextSource;
  /** Optional READ side. Project a `ViewSource` (typed selectors over app
   *  state) as MCP resources — `resources/list` + `resources/read`, with
   *  `resources/subscribe` liveness wired to the source's `onStateChanged`.
   *  Omit for a tools-only server (the default; unchanged). The `tiers`
   *  filter above applies to views too (`internal` never projected). See
   *  the `acture-ai-assistant` skill and `docs/hand-written-view-registry.md`. */
  views?: ViewSource;
  /** URI scheme + prefix for state-resource URIs. Default `'app://state/'`. */
  resourceUriPrefix?: string;
  /** Also expose a read-only `getState` **tool** (the portable hedge for
   *  tools-only hosts that don't support MCP resources — research-11 §3.2).
   *  Requires `views`. `true` uses defaults; pass `GetStateToolOptions` to
   *  customize the name/description/tiers. Default: off. */
  getStateTool?: boolean | GetStateToolOptions;
  /** Called after each `tools/call` that dispatched a command, with the
   *  command, its `Result` and the dispatch's duration in milliseconds: the
   *  same hook `toAITools` (`acture-ai-vercel`) takes, for a host that counts
   *  calls, refusals and their error codes (an eval, an audit log). `cmd.id`
   *  is the canonical id, not the wire tool name. A call that names no
   *  registered command, and the `getState` tool, do not reach it. It runs
   *  after the command has; an exception it throws, or a rejection of the
   *  promise it returns (not awaited), is logged, never returned: the model must not see a failure for a command that ran.
   *  Sees only MCP calls; to observe every dispatch use the registry's own
   *  hook (`acture-telemetry`). */
  onDispatched?: (cmd: AnyCommandRecord, result: Result<unknown>, ms: number) => void;
  /** The server's instructions, sent in the MCP `initialize` result; clients
   *  such as Claude Code add them to the model's context. For what the tools
   *  only mean together: an order to call them in, where numbers may come
   *  from. */
  instructions?: string;
}

/**
 * Build an MCP `Server` that proxies the acture registry. Caller is
 * responsible for connecting a transport (stdio or otherwise).
 */
export function createMcpServer(
  registry: Registry,
  options: CreateMcpServerOptions,
): Server {
  const { instructions } = options;
  const server = new Server(
    { name: options.name, version: options.version },
    {
      capabilities: options.views
        ? { tools: { listChanged: true }, resources: { subscribe: true } }
        : { tools: { listChanged: true } },
      ...(instructions ? { instructions } : {}),
    },
  );

  const listOptions: Parameters<typeof buildToolsList>[1] = options.tiers !== undefined
    ? { tiers: options.tiers }
    : {};
  // The context is read per request, so `tools/list` is built with the current
  // one. The name-collision check below deliberately ignores it: a command
  // hidden now may be listed later, and must not collide then.
  const listNow = (): ReturnType<typeof buildToolsList> =>
    buildToolsList(registry, { ...listOptions, ...(options.context !== undefined ? { context: options.context } : {}) });

  // Optional read side. `views` also powers the getState TOOL below (the
  // portable hedge for tools-only hosts) and the resources block further down.
  const views = options.views;
  const getStateOpts: GetStateToolOptions | null =
    views && options.getStateTool
      ? typeof options.getStateTool === 'object'
        ? options.getStateTool
        : {}
      : null;
  const getStateName = getStateOpts
    ? getStateOpts.name ?? DEFAULT_GET_STATE_TOOL_NAME
    : null;

  // Fail fast on a getState-tool ↔ command-tool name collision. Otherwise
  // `tools/list` emits two tools with the same name (strict hosts — the
  // Anthropic API — reject the ENTIRE array, so every tool call in the session
  // fails), and `tools/call` for that name is unconditionally routed to
  // getState below, silently shadowing the command. A dotted command id like
  // `app.getState` sanitizes to `app_getState` — exactly the default name — so
  // this is a realistic footgun, not a theoretical one.
  if (getStateName !== null) {
    const clash = buildToolsList(registry, listOptions).some((t) => t.name === getStateName);
    if (clash) {
      throw new Error(
        `createMcpServer: getState tool name '${getStateName}' collides with a command's wire ` +
          `tool name. MCP/Anthropic reject duplicate tool names, and the command would be shadowed ` +
          `on tools/call. Pass a distinct \`getStateTool: { name }\` or rename the command.`,
      );
    }
  }

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools:
      views && getStateOpts
        ? [...listNow(), buildGetStateTool(views, getStateOpts)]
        : listNow(),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const params = request.params as { name: string; arguments?: unknown };
    const args = params.arguments ?? {};
    if (views && getStateName && params.name === getStateName) {
      const gs = callGetState(views, args);
      return { content: gs.content, ...(gs.isError ? { isError: true } : {}) };
    }
    const t0 = Date.now();
    const id = resolveDispatchId(registry, params.name);
    const cmd = options.onDispatched ? registry.get(id) : undefined; // before dispatch: a command may unregister itself
    const result = await registry.dispatch(id, args, resolveContext(options.context));
    const response = formatToolResponse(result);
    if (cmd) {
      const report = (e: unknown) =>
        (globalThis as { console?: { error?: (...a: unknown[]) => void } }).console?.error?.(`acture-mcp-server: onDispatched failed for ${cmd.id}:`, e);
      try {
        // Not awaited (the reply must not wait on an audit log), but an async hook's rejection is
        // still caught: unhandled, it would end a Node process.
        void Promise.resolve(options.onDispatched!(cmd, result, Date.now() - t0) as unknown).catch(report);
      } catch (e) {
        report(e);
      }
    }
    return {
      content: response.content,
      ...(response.isError ? { isError: true } : {}),
    };
  });

  // Fire tools/list_changed whenever the registry's view changes. The
  // SDK swallows notification errors so we don't try/catch.
  registry.onCommandsChanged(() => {
    void server.notification({ method: 'notifications/tools/list_changed' });
  });

  // ── Read side (optional) — resources/list + resources/read + subscribe ──
  if (views) {
    const listOpts: BuildResourcesListOptions = {};
    if (options.tiers !== undefined) listOpts.tiers = options.tiers;
    if (options.resourceUriPrefix !== undefined) listOpts.uriPrefix = options.resourceUriPrefix;
    const readOpts: { uriPrefix?: string } =
      options.resourceUriPrefix !== undefined ? { uriPrefix: options.resourceUriPrefix } : {};

    server.setRequestHandler(ListResourcesRequestSchema, async () => ({
      resources: buildResourcesList(views, listOpts),
    }));

    server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
      const { uri } = request.params as { uri: string };
      // The pure `readResource` returns an SDK-free `ResourceContents`
      // mirror; upcast to the SDK's `ReadResourceResult` (structurally the
      // text-contents variant) so `resources.ts` keeps zero SDK dependency.
      return readResource(views, uri, readOpts) as ReadResourceResult;
    });

    // resources/subscribe → track URIs; fire resources/updated when the
    // ViewSource signals a state change. A ViewSource without
    // `onStateChanged` still supports subscribe; clients just re-read.
    const subscribed = new Set<string>();
    server.setRequestHandler(SubscribeRequestSchema, async (request) => {
      subscribed.add((request.params as { uri: string }).uri);
      return {};
    });
    server.setRequestHandler(UnsubscribeRequestSchema, async (request) => {
      subscribed.delete((request.params as { uri: string }).uri);
      return {};
    });
    views.onStateChanged?.(() => {
      for (const uri of subscribed) {
        void server.sendResourceUpdated({ uri });
      }
    });
  }

  return server;
}

/**
 * Convenience: bind the server to a fresh stdio transport. Returns a
 * promise that resolves when the transport finishes its handshake.
 */
export async function connectStdio(server: Server): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
