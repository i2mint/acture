/**
 * Tool definitions from a registry, for a page with no build step and no Zod.
 *
 * The full entry projects a command to JSON Schema with `toJsonSchema`, which
 * converts a Zod `params`. A page on `acture/lite` has no Zod, so its params
 * schema states the JSON Schema itself: {@link jsonParams} builds a params
 * schema from one, and every projection (this module, `toJsonSchema`, and so
 * `acture-mcp-server` and the AI adapters) uses it as it is. There is no side
 * map of schemas to keep beside the records.
 *
 *     import { createRegistry, defineCommand, jsonParams, ok, toolDefs } from 'acture/lite';
 *     registry.register(defineCommand({
 *       id: 'board.show', title: 'Show cards', description: 'Show cards on the board.',
 *       params: jsonParams({ type: 'object', properties: { items: { type: 'array' } }, required: ['items'] }),
 *       execute: ({ items }) => ok(show(items)),
 *     }));
 *     const tools = toolDefs(registry);   // [{ name: 'board_show', description, inputSchema }]
 *
 * Tool names are `commandIdToToolName(id)`, the same projection the MCP and AI
 * adapters use, so a name a model sends back resolves with `buildToolNameToIdMap`.
 */

import type { AnyCommandRecord, ParamSchema } from './types.js';
import type { ListOptions, Registry } from './registry-core.js';
import { commandIdToToolName } from './tool-name.js';
import { safeParser, type ParamIssue } from './schema-lite.js';

export { shallowCheck } from './schema-lite.js';
export type { ParamIssue } from './schema-lite.js';

/** One tool, as an agent or an MCP `tools/list` wants it. */
export interface ToolDef {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

/** The schema of a command with no params: an object with nothing in it. */
const noParams = (): Record<string, unknown> => ({ type: 'object', properties: {}, additionalProperties: false });

/**
 * A params schema stated as JSON Schema, for a page without Zod.
 *
 * Projections read `jsonSchema` as it is. At dispatch it runs `check`
 * (default {@link shallowCheck}); pass `check: () => []` to accept anything,
 * or a full validator (Ajv, for example) to check deeply.
 */
export function jsonParams<P = Record<string, unknown>>(
  schema: Record<string, unknown>,
  options: { check?: (schema: Record<string, unknown>, input: unknown) => ParamIssue[] } = {},
): ParamSchema<P> & { readonly jsonSchema: Record<string, unknown> } {
  const safeParse = safeParser<P>(schema, options.check);
  // A command dispatched with no arguments is checked as one given none.
  return Object.freeze({
    jsonSchema: schema,
    safeParse: (input: unknown) => safeParse(input === undefined ? {} : input),
  });
}

/** Options for {@link toolDefs}: which commands, as `registry.list` takes them. */
export type ToolDefsOptions = ListOptions;

/**
 * The registry's commands as tool definitions (`name`, `description`,
 * `inputSchema`). Default tiers: `['stable']`, as `registry.list`. With a
 * `context`, a command whose `when` is false in it is left out.
 *
 * A command whose `params` carries no `jsonSchema` (a Zod schema on a page
 * without the full entry) is an error naming it: use {@link jsonParams}, or
 * `toJsonSchema` from the full entry.
 */
export function toolDefs(registry: Registry, options?: ToolDefsOptions): ToolDef[] {
  return registry.list(options).map(toolDef);
}

/** One command as a tool definition (see {@link toolDefs}). */
export function toolDef(cmd: AnyCommandRecord): ToolDef {
  const params = cmd.params as (ParamSchema<unknown> & { jsonSchema?: Record<string, unknown> }) | undefined;
  let inputSchema: Record<string, unknown>;
  if (params === undefined) inputSchema = noParams();
  else if (params.jsonSchema) inputSchema = params.jsonSchema;
  else
    throw new TypeError(
      `${cmd.id}: params has no jsonSchema: state it with jsonParams(), or project with toJsonSchema from 'acture'`,
    );
  const def: ToolDef = { name: commandIdToToolName(cmd.id), inputSchema };
  // The same banner acture-mcp-server puts on a deprecated command.
  const banner = cmd.tier === 'deprecated' ? (cmd.deprecationReason ? `[DEPRECATED — ${cmd.deprecationReason}]` : '[DEPRECATED]') : '';
  const description = [banner, cmd.description ?? ''].join(' ').trim();
  if (description) def.description = description;
  return def;
}
