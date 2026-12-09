/**
 * Tool-list construction + dispatch translation. Pure functions — no
 * SDK dependency — so hosts can wire this through any MCP transport
 * (stdio, HTTP, in-browser WebSocket) without forcing a Node import.
 */

import type {
  AnyCommandRecord,
  Context,
  Registry,
  Result,
  Tier,
} from 'acture';
import {
  buildToolNameToIdMap,
  commandIdToToolName,
  evaluateWhen,
  isFunctionWhen,
  toJsonSchema,
} from 'acture';
import { safeStringify } from './serialize.js';
import { splitMedia } from './media.js';

/** MCP tool envelope as understood by `tools/list`. The SDK's exact
 *  type lives in `@modelcontextprotocol/sdk/types.js`; we mirror the
 *  shape here so callers without the SDK on their classpath can
 *  consume this module too. */
export interface McpToolDescriptor {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  /** MCP tool annotations — behavioural hints for the host's UX (auto-approve
   *  vs confirm). Hints, not security; a host MUST treat annotations from an
   *  untrusted server as untrusted (MCP spec; research-11 §4). Omitted here for
   *  command-tools until commands carry a side-effect class; the read-only
   *  `getState` tool sets `readOnlyHint`. */
  annotations?: McpToolAnnotations;
}

/** The MCP tool-annotation vocabulary. Defaults are hostile — an omitted
 *  annotation reads as `destructiveHint: true` + `openWorldHint: true` on
 *  strict hosts, so opt in to `readOnlyHint` for low-friction reads. */
export interface McpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

/** A context, or a function returning the current one (read on every call, for
 *  contexts that change while the server or the model session lives). */
export type ContextSource = Context | (() => Context);

/** Resolve a {@link ContextSource} to the context to use right now. */
export function resolveContext(source: ContextSource | undefined): Context | undefined {
  return typeof source === 'function' ? source() : source;
}

export interface BuildToolsListOptions {
  /** Tier filter. Default `['stable']` per research-5. */
  tiers?: readonly Tier[] | 'all';
  /** When true, skip commands whose `when` is a function (function
   *  escape hatches are not exposable to MCP per research-5). Default
   *  is true — exposing opaque availability is unsafe for AI clients. */
  excludeFunctionWhen?: boolean;
  /** When given, commands whose `when` is false in this context are left out
   *  of the list: a tool the model cannot usefully call only invites a failed
   *  call (`when_clause_failed` at dispatch, which stays as the backstop).
   *  Without it every command passing the other filters is listed, as before.
   *  A function is called on every build, so the list follows the context. */
  context?: ContextSource;
}

/** Banner format `[DEPRECATED — <reason>]` is deterministic so downstream
 *  diffs detect deprecation-banner-only changes and skip flagging them as
 *  breaking. Per `acture-tier-system` skill §"What @deprecated does". */
const DEPRECATION_PREFIX_BARE = '[DEPRECATED]';
function deprecationBanner(reason?: string): string {
  return reason && reason.length > 0
    ? `[DEPRECATED — ${reason}]`
    : DEPRECATION_PREFIX_BARE;
}

export function buildToolsList(
  registry: Registry,
  options: BuildToolsListOptions = {},
): McpToolDescriptor[] {
  const excludeFn = options.excludeFunctionWhen ?? true;
  const context = resolveContext(options.context);
  // `registry.list` is asked for tiers only: given a context it would also run
  // function `when`s, which are about to be dropped and may throw on a context
  // they were never written for. Availability is checked here, after that.
  const list = registry.list(
    options.tiers !== undefined ? { tiers: options.tiers } : undefined,
  );
  const out: McpToolDescriptor[] = [];
  for (const cmd of list) {
    if (excludeFn && isFunctionWhen(cmd.when)) continue;
    if (context !== undefined && !evaluateWhen(cmd.when, context)) continue;
    out.push(projectCommand(cmd));
  }
  return out;
}

function projectCommand(cmd: AnyCommandRecord): McpToolDescriptor {
  const envelope = toJsonSchema(cmd);
  const description = applyDeprecationPrefix(cmd, envelope.description);
  const out: McpToolDescriptor = {
    // MCP tool names share the OpenAI/Anthropic constraint
    // `^[a-zA-Z0-9_-]{1,64}$`; dotted command ids like `app.search.run`
    // would be rejected by strict MCP clients. Sanitize at the wire
    // boundary (refs #24); dispatch (`callTool`) translates back.
    name: commandIdToToolName(cmd.id),
    inputSchema: envelope.inputSchema,
  };
  if (description !== undefined) out.description = description;
  return out;
}

/** Apply the `@deprecated` banner per `acture-tier-system` §"What
 *  @deprecated does at runtime". Prefix is deterministic so downstream
 *  diffs detect deprecation-banner-only changes and skip flagging them
 *  as breaking. */
function applyDeprecationPrefix(
  cmd: AnyCommandRecord,
  description?: string,
): string | undefined {
  if (cmd.tier !== 'deprecated') return description;
  const base = description ?? '';
  return `${deprecationBanner(cmd.deprecationReason)} ${base}`.trim();
}

/* ───────────────────────── dispatch ────────────────────────────────── */

export interface CallToolResponse {
  /** MCP-conventional content array. We mirror the SDK shape minimally. */
  content: [{ type: 'text'; text: string }, ...Array<{ type: 'image'; data: string; mimeType: string }>];
  /** MCP-conventional flag for "this was an error result". `Result.ok = false`
   *  maps here so the model sees errors as data, not as a tool-call exception. */
  isError?: boolean;
  /** Convenience pass-through of the acture Result. The MCP SDK ignores
   *  unknown top-level fields. */
  _actureResult?: Result<unknown>;
}

/**
 * Dispatch a registered command and return an MCP-shaped response.
 * Errors are reported as `isError: true` content (errors-as-data per
 * `acture-architecture-primer` §"errors as data").
 *
 * `name` may be either the canonical `cmd.id` (e.g. `'app.search.run'`)
 * or the sanitized wire tool name {@link buildToolsList} emits
 * (`'app_search_run'`). The latter is what MCP clients send back on
 * `tools/call` for commands with dotted ids (refs #24). When neither
 * form resolves, the dispatch returns the registry's usual
 * unknown-command error result.
 */
export async function callTool(
  registry: Registry,
  name: string,
  args: unknown,
  ctx?: Context,
): Promise<CallToolResponse> {
  const dispatchId = resolveDispatchId(registry, name);
  const result = await registry.dispatch(dispatchId, args, ctx);
  return formatToolResponse(result);
}

/** Direct id wins; sanitized name falls back to the inverse map. */
export function resolveDispatchId(registry: Registry, name: string): string {
  if (registry.has(name)) return name;
  const map = buildToolNameToIdMap(registry.list({ tiers: 'all' }).map((c) => c.id));
  return map[name] ?? name;
}

/** Build an MCP response from an arbitrary acture Result. Exposed for
 *  hosts that want to dispatch directly and pre/post-process. Serialization
 *  is guarded ({@link safeStringify}): an `ok(undefined)` result yields a
 *  well-formed `"null"` text (not a dropped `text: undefined` field), and a
 *  non-JSON-serializable value or `error.details` surfaces as errors-as-data
 *  instead of throwing past the tool-call boundary. A value carrying pictures
 *  (`media`, see `media.ts`) becomes a text item plus one `image` item each. */
export function formatToolResponse(result: Result<unknown>): CallToolResponse {
  if (result.ok) {
    const pictures = splitMedia(result.value);
    const serialized = safeStringify(pictures ? pictures.rest : result.value);
    if (serialized.error) return { content: [{ type: 'text', text: serialized.text }], isError: true, _actureResult: result };
    const images = (pictures?.media ?? []).map((m) => ({ type: 'image' as const, data: m.data, mimeType: m.mediaType }));
    return { content: [{ type: 'text', text: serialized.text }, ...images], _actureResult: result };
  }
  const { code, message, details } = result.error;
  // Preserve the error code/message even when `details` is not serializable —
  // errors-as-data must never itself throw or lose the primary error.
  const full = safeStringify({ code, message, details });
  const errorPayload = full.error
    ? safeStringify({ code, message, details: '[unserializable]' }).text
    : full.text;
  return {
    content: [{ type: 'text', text: errorPayload }],
    isError: true,
    _actureResult: result,
  };
}
