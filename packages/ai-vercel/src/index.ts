/**
 * `acture-ai-vercel` — project an acture registry as Vercel AI SDK
 * tool definitions.
 *
 * **Requires AI SDK v5 or later** (`ai@^5`), where a tool's schema field
 * is `inputSchema`. The v4 line called it `parameters` and is no longer
 * supported — it is also a dead end for Google: the final v4-era
 * `@ai-sdk/google` predates Gemini 3 and drops the `thoughtSignature`
 * that Gemini 3 requires you to echo back on `functionCall` parts, so
 * multi-step tool calling 400s. See the v1 → v2 note in CHANGELOG.md.
 *
 * Each command's JSON Schema (its own `params.jsonSchema` when it states one,
 * else its Zod `params` converted with Zod 4's native `z.toJSONSchema()`) is
 * handed to the AI SDK via `jsonSchema()` — see `parameterJsonSchema` for why
 * we keep that conversion ours. `strict` turns on strict tool use. Runtime validation is unaffected: `registry.dispatch`
 * still validates against the original Zod schema, so refinements a JSON
 * Schema cannot express (e.g. `z.refine` predicates) are still enforced.
 *
 * **Tool-name sanitization.** The returned record is keyed by a wire-safe
 * tool name (per OpenAI / Anthropic's shared `^[a-zA-Z0-9_-]{1,64}$`
 * constraint), produced by `commandIdToToolName(cmd.id)`. Dotted ids like
 * `app.search.run` therefore reach the model as `app_search_run` — the
 * raw form is rejected by both providers (refs #24). Each tool's
 * `execute` closes over the original `cmd.id`, so dispatch and any
 * `onDispatched` callback always see the canonical id; only the name on
 * the wire is rewritten. Use {@link toToolNameMap} to recover the
 * `cmd.id` from a tool-call's reported name (for traces / macros / UI).
 *
 * Tier filter and deprecation banners mirror `acture-mcp-server`.
 */

import { jsonSchema, tool } from 'ai';
import type { Tool } from 'ai';
import { z } from 'zod';
import type {
  AnyCommandRecord,
  Context,
  Registry,
  Tier,
} from 'acture';
import { STRICT_OPTIONAL_LIMIT, chooseStrict, toStrictSchema } from './strict.js';
import {
  buildToolNameToIdMap,
  commandIdToToolName,
  evaluateWhen,
  isFunctionWhen,
  isOk,
} from 'acture';

/** See `acture-mcp-server` tools.ts: identical banner format. */
const DEPRECATION_PREFIX_BARE = '[DEPRECATED]';
function deprecationBanner(reason?: string): string {
  return reason && reason.length > 0
    ? `[DEPRECATED — ${reason}]`
    : DEPRECATION_PREFIX_BARE;
}

/** A context, or a function returning the current one (read on every call). */
export type ContextSource = Context | (() => Context);

function resolveContext(source: ContextSource | undefined): Context | undefined {
  return typeof source === 'function' ? source() : source;
}

export interface ToAIToolsOptions {
  /** Tier filter. Default `['stable']`. */
  tiers?: readonly Tier[] | 'all';
  /** Skip commands with function-form when-clause. Default true. */
  excludeFunctionWhen?: boolean;
  /** The context for `when` clauses: commands whose `when` is false in it are
   *  left out of the tools (an unavailable tool only invites a failed call;
   *  `when_clause_failed` at dispatch remains the backstop), and it is
   *  forwarded to every dispatch. A function is called each time tools are
   *  built and each time one is dispatched, so rebuild the tools (e.g.
   *  `toAITools` per step) when the context changes: a tool hidden when the
   *  tools were built stays hidden, even if a step makes it available. Omit it and every
   *  command that passes the tier filter is projected. */
  context?: ContextSource;
  /** Called after each dispatch — useful for logging tool-call results.
   *  Receives the original `AnyCommandRecord` (with the canonical `cmd.id`,
   *  not the sanitized tool name). */
  onDispatched?: (cmd: AnyCommandRecord, result: unknown) => void;
  /**
   * Strict tool use (`tool({ strict: true })`: the provider guarantees schema-valid arguments).
   * `true` or an options object turns it on. A strict tool's schema is projected onto the subset
   * strict mode accepts (see {@link toStrictSchema}); `registry.dispatch` still validates with the
   * command's own schema. Anthropic refuses a request whose strict tools have more than 24 optional
   * parameters in all, so tools go strict in `priority` order (command ids; the rest follow in
   * registry order) until `budget` is spent, and the remaining tools are sent non-strict with their
   * full schemas. Default: off.
   */
  strict?: boolean | StrictOptions;
}

export interface StrictOptions {
  /** Optional parameters across the strict tools, at most. Default {@link STRICT_OPTIONAL_LIMIT} (24). */
  budget?: number;
  /** Command ids that go strict first. */
  priority?: readonly string[];
}

export { STRICT_OPTIONAL_LIMIT, optionalCount, toStrictSchema } from './strict.js';

/**
 * Project the registry into `Record<string, Tool>` ready for
 * `streamText({ tools: ... })`.
 *
 * Keys are wire-safe tool names (see module doc / refs #24). Use
 * {@link toToolNameMap} to recover the original `cmd.id` from a tool-call's
 * reported name. Both functions apply the same tier + when filter so a key
 * present in the record always has a corresponding entry in the map.
 */
export function toAITools(
  registry: Registry,
  options: ToAIToolsOptions = {},
): Record<string, Tool> {
  const out: Record<string, Tool> = {};
  const commands = selectCommands(registry, options);
  const schemas = new Map(commands.map((c) => [c.id, parameterJsonSchema(c.params)]));
  const strict = strictIds(commands, schemas, options.strict);
  for (const cmd of commands) {
    const schema = schemas.get(cmd.id)!;
    out[commandIdToToolName(cmd.id)] = projectCommand(registry, cmd, options, strict.has(cmd.id) ? { schema: toStrictSchema(schema), strict: true } : { schema });
  }
  return out;
}

/**
 * Build a `{ toolName: cmd.id }` map for the same commands {@link toAITools}
 * would project under `options`.
 *
 * When the model dispatches a tool call by name, the AI SDK reports the
 * **sanitized** wire name (e.g. `'app_search_run'`). Look it up here to
 * recover the original `cmd.id` (`'app.search.run'`) for traces, the
 * command palette, telemetry, or macro replay.
 *
 * @example
 * const tools = toAITools(registry);
 * const nameToId = toToolNameMap(registry);
 * // …after streamText emits a tool-call event with `toolName`:
 * const cmdId = nameToId[toolName] ?? toolName;
 */
export function toToolNameMap(
  registry: Registry,
  options: ToAIToolsOptions = {},
): Record<string, string> {
  return buildToolNameToIdMap(selectCommands(registry, options).map((c) => c.id));
}

function selectCommands(
  registry: Registry,
  options: ToAIToolsOptions,
): readonly AnyCommandRecord[] {
  const excludeFn = options.excludeFunctionWhen ?? true;
  const context = resolveContext(options.context);
  // Tiers only: given a context `registry.list` would run function `when`s that
  // are about to be dropped, and they may throw on a context they were never
  // written for. Availability is checked after that.
  const list = registry.list(
    options.tiers !== undefined ? { tiers: options.tiers } : undefined,
  );
  return list.filter(
    (cmd) =>
      !(excludeFn && isFunctionWhen(cmd.when)) &&
      (context === undefined || evaluateWhen(cmd.when, context)),
  );
}

/**
 * A command's `params` as a JSON Schema: its own `jsonSchema` when it states one (as
 * `toolDefs` and the MCP server read it), else its Zod schema's, converted up front with Zod 4's
 * native `z.toJSONSchema()`. That keeps the wire schema ours: the exact JSON Schema the model sees
 * is decided here, not by whichever Zod-to-JSON-Schema converter the SDK happens to bundle, a
 * coupling that already bit us once (`ai` v4 shipped a Zod-v3-only converter that silently emitted
 * `{}` for a Zod v4 schema, leaving the model with a parameter-less tool it could not call).
 *
 * Runtime validation is unaffected: `registry.dispatch` still validates against the original
 * schema, so refinements a JSON Schema cannot express (e.g. `z.refine` predicates) are still
 * enforced. A command with no `params` projects to an empty object schema.
 */
function parameterJsonSchema(params: AnyCommandRecord['params']): Record<string, unknown> {
  const own = (params as { jsonSchema?: Record<string, unknown> } | undefined)?.jsonSchema;
  if (own) return own;
  return z.toJSONSchema((params ?? z.object({})) as z.ZodType<unknown>) as Record<string, unknown>;
}

/** The command ids that go strict: none unless asked; otherwise in priority order within the budget. */
function strictIds(commands: readonly AnyCommandRecord[], schemas: ReadonlyMap<string, Record<string, unknown>>, strict: ToAIToolsOptions['strict']): ReadonlySet<string> {
  if (!strict) return new Set();
  const { budget = STRICT_OPTIONAL_LIMIT, priority = [] } = strict === true ? {} : strict;
  const rank = (id: string) => (priority.includes(id) ? priority.indexOf(id) : priority.length);
  const order = commands.map((c) => c.id).sort((a, b) => rank(a) - rank(b)); // stable: registry order within a rank
  const projected = new Map(order.map((id) => [id, toStrictSchema(schemas.get(id)!)]));
  return chooseStrict(projected, order, budget);
}

function projectCommand(
  registry: Registry,
  cmd: AnyCommandRecord,
  options: ToAIToolsOptions,
  { schema, strict }: { schema: Record<string, unknown>; strict?: true },
): Tool {
  const description = applyDeprecationPrefix(cmd, cmd.description);
  return tool({
    description: description ?? cmd.title,
    inputSchema: jsonSchema(schema as Parameters<typeof jsonSchema>[0]),
    ...(strict ? { strict } : {}),
    execute: async (args: unknown) => {
      // `cmd.id` (not the sanitized wire name) is what the registry
      // dispatches on — sanitization is a wire-format concern, not a
      // dispatch concern.
      const result = await registry.dispatch(cmd.id, args, resolveContext(options.context));
      options.onDispatched?.(cmd, result);
      // The AI SDK serializes whatever execute returns to JSON in the
      // tool-result message. Pass the Result through unchanged — the
      // model sees the same `{ ok, value | error }` shape on every
      // surface (errors-as-data per architecture-primer).
      if (isOk(result)) return { ok: true, value: result.value };
      return { ok: false, error: result.error };
    },
  });
}

function applyDeprecationPrefix(
  cmd: AnyCommandRecord,
  description?: string,
): string | undefined {
  if (cmd.tier !== 'deprecated') return description;
  const base = description ?? '';
  return `${deprecationBanner(cmd.deprecationReason)} ${base}`.trim();
}
