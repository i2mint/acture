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
 * else its Zod `params` converted by core's `toJsonSchema`) is handed to the AI
 * SDK via `jsonSchema()`, so the wire schema is ours, not whichever converter
 * the SDK bundles (`ai` v4's Zod-v3-only one silently emitted `{}` for a Zod v4
 * schema). `strict` turns on strict tool use. Runtime validation is unaffected: `registry.dispatch`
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
import type {
  Result,
  AnyCommandRecord,
  Context,
  Registry,
  Tier,
} from 'acture';
import {
  ANTHROPIC_STRICT_LIMITS,
  buildToolNameToIdMap,
  chooseStrict,
  fromStrictArgs,
  type StrictLimits,
  strictCost,
  toAnthropicStrict,
  toJsonSchema,
  commandIdToToolName,
  evaluateWhen,
  isFunctionWhen,
  isOk,
  splitMedia,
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
  /** Called after each dispatch with the command, its `Result` and the
   *  dispatch's duration in milliseconds (the same hook `createMcpServer`
   *  takes). Receives the original `AnyCommandRecord` (with the canonical
   *  `cmd.id`, not the sanitized tool name). An exception it throws, or a
   *  rejection of the promise it returns (not awaited), is logged, never
   *  returned: the model must not see a failure for a command that ran. */
  onDispatched?: (cmd: AnyCommandRecord, result: Result<unknown>, ms: number) => void;
  /**
   * Strict tool use (`tool({ strict: true })`: the provider guarantees schema-valid arguments).
   * Needs AI SDK v6 or later (v5 has no per-tool `strict`: the field is ignored). `true` is
   * `{ provider: 'anthropic' }`. `registry.dispatch` still validates with the command's own schema.
   * Default: off. See {@link StrictOptions}.
   */
  strict?: boolean | StrictOptions;
  /**
   * How pictures in a result (`{ ..., media: [{ data, mediaType: 'image/…' }] }`) reach the model:
   * `'image-data'` (default: AI SDK 6 and 7), `'file'` (AI SDK 7 only, whose newer form of the
   * same, without its deprecation notice), or `false` to send them as JSON text. AI SDK 5 always
   * gets JSON text. A result without pictures is sent as JSON, as before.
   */
  media?: 'file' | 'image-data' | false;
}

export interface StrictOptions {
  /**
   * Whose strict mode (default `'anthropic'`).
   * - `'anthropic'`: a strict tool's schema is projected onto the subset it accepts (`toAnthropicStrict`:
   *   bounds, patterns and tuple lengths move into the description, objects are closed). The request
   *   is refused past 20 strict tools, 24 optional and 16 union-typed parameters in all, so tools go
   *   strict in `priority` order, skipping any that does not fit, and the rest are sent non-strict
   *   with their full schemas (so does a tool strict mode cannot take, such as one with a record).
   * - `'openai'`: every tool is strict, with `toJsonSchema(cmd, { strict: true })` (all properties
   *   required, optional ones nullable); the model's `null`s are removed (`fromStrictArgs`) before dispatch.
   */
  provider?: 'anthropic' | 'openai';
  /** Command ids that go strict first (anthropic). The others follow in registry order. */
  priority?: readonly string[];
  /** Override the request-wide limits (anthropic); default `ANTHROPIC_STRICT_LIMITS`. */
  limits?: Partial<StrictLimits>;
}

export { ANTHROPIC_STRICT_LIMITS };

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
  const plan = strictPlan(commands, options.strict);
  for (const cmd of commands) {
    out[commandIdToToolName(cmd.id)] = projectCommand(registry, cmd, options, plan.get(cmd.id) ?? { schema: toJsonSchema(cmd).inputSchema });
  }
  return out;
}

interface Wire {
  schema: Record<string, unknown>;
  strict?: true;
  /** Arguments are cleaned of the nulls strict mode asked the model for (OpenAI). */
  nulls?: boolean;
}

/** The strict tools' wire schemas by command id: none unless asked. */
function strictPlan(commands: readonly AnyCommandRecord[], strict: ToAIToolsOptions['strict']): ReadonlyMap<string, Wire> {
  const plan = new Map<string, Wire>();
  if (!strict) return plan;
  const { provider = 'anthropic', priority = [], limits } = strict === true ? {} : strict;
  if (provider === 'openai') {
    for (const cmd of commands) plan.set(cmd.id, { schema: toJsonSchema(cmd, { strict: true }).inputSchema, strict: true, nulls: true });
    return plan;
  }
  const rank = (id: string) => (priority.includes(id) ? priority.indexOf(id) : priority.length);
  const order = commands.map((c) => c.id).sort((a, b) => rank(a) - rank(b)); // stable: registry order within a rank
  const projected = new Map(commands.map((c) => [c.id, toAnthropicStrict(toJsonSchema(c).inputSchema)]));
  const candidates = new Map([...projected].map(([id, p]) => [id, { cost: strictCost(p.schema), supported: p.supported }]));
  for (const id of chooseStrict(candidates, order, limits)) plan.set(id, { schema: projected.get(id)!.schema, strict: true });
  return plan;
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

function projectCommand(
  registry: Registry,
  cmd: AnyCommandRecord,
  options: ToAIToolsOptions,
  { schema, strict, nulls }: Wire,
): Tool {
  const description = applyDeprecationPrefix(cmd, cmd.description);
  return tool({
    description: description ?? cmd.title,
    inputSchema: jsonSchema(schema as Parameters<typeof jsonSchema>[0]),
    ...(strict ? { strict } : {}),
    ...(options.media === false ? {} : { toModelOutput: modelOutput(options.media ?? 'image-data') as never }),
    execute: async (args: unknown) => {
      // `cmd.id` (not the sanitized wire name) is what the registry
      // dispatches on — sanitization is a wire-format concern, not a
      // dispatch concern.
      const t0 = Date.now();
      const result = await registry.dispatch(cmd.id, nulls ? fromStrictArgs(args, cmd.params) : args, resolveContext(options.context));
      const report = (e: unknown) =>
        (globalThis as { console?: { error?: (...a: unknown[]) => void } }).console?.error?.(`acture-ai-vercel: onDispatched failed for ${cmd.id}:`, e);
      try {
        // Not awaited, but a rejection is still caught: unhandled, it would end a Node process.
        void Promise.resolve(options.onDispatched?.(cmd, result, Date.now() - t0) as unknown).catch(report);
      } catch (e) {
        report(e);
      }
      // The AI SDK serializes whatever execute returns to JSON in the
      // tool-result message. Pass the Result through unchanged — the
      // model sees the same `{ ok, value | error }` shape on every
      // surface (errors-as-data per architecture-primer).
      if (isOk(result)) return { ok: true, value: result.value };
      return { ok: false, error: result.error };
    },
  });
}

/** The SDK's `toModelOutput`: pictures as content parts, everything else as the JSON it was. */
function modelOutput(form: 'file' | 'image-data') {
  return (arg: unknown) => {
    // AI SDK 6+ passes `{ toolCallId, input, output }`; 5 passes the output itself (no pictures there).
    const wrapped = typeof arg === 'object' && arg !== null && 'toolCallId' in arg;
    const output = (wrapped ? (arg as unknown as { output: unknown }).output : arg) as { ok: boolean; value?: unknown };
    const pictures = wrapped && output?.ok ? splitMedia(output.value) : undefined;
    // As the SDK's own default does: `toJSON` applied, undefined fields dropped.
    if (!pictures) return { type: 'json', value: output === undefined ? null : JSON.parse(JSON.stringify(output)) };
    const parts = pictures.media.map(({ data, mediaType }) =>
      form === 'file' ? { type: 'file', mediaType, data: { type: 'data', data } } : { type: 'image-data', mediaType, data },
    );
    return { type: 'content', value: [{ type: 'text', text: JSON.stringify({ ...output, value: pictures.rest }) }, ...parts] };
  };
}

function applyDeprecationPrefix(
  cmd: AnyCommandRecord,
  description?: string,
): string | undefined {
  if (cmd.tier !== 'deprecated') return description;
  const base = description ?? '';
  return `${deprecationBanner(cmd.deprecationReason)} ${base}`.trim();
}
