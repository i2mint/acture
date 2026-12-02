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

/** One tool, as an agent or an MCP `tools/list` wants it. */
export interface ToolDef {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

/** One problem {@link jsonParams}'s check found, in the shape `dispatch` reports. */
export interface ParamIssue {
  path: readonly (string | number)[];
  message: string;
}

/** The schema of a command with no params: an object with nothing in it. */
const noParams = (): Record<string, unknown> => ({ type: 'object', properties: {}, additionalProperties: false });

const TYPE_OF: Record<string, (v: unknown) => boolean> = {
  string: (v) => typeof v === 'string',
  number: (v) => typeof v === 'number' && Number.isFinite(v),
  integer: (v) => Number.isInteger(v),
  boolean: (v) => typeof v === 'boolean',
  array: (v) => Array.isArray(v),
  object: (v) => typeof v === 'object' && v !== null && !Array.isArray(v),
  null: (v) => v === null,
};

function typeMatches(type: unknown, value: unknown): boolean {
  const types = Array.isArray(type) ? type : [type];
  return types.some((t) => typeof t !== 'string' || !(t in TYPE_OF) || TYPE_OF[t]!(value));
}

/**
 * The check {@link jsonParams} runs at dispatch: the arguments are an object,
 * every `required` key is there, and each top-level property has its declared
 * `type` (and is one of its `enum`). Nested values are not checked: a page
 * that needs more passes its own `check`.
 */
export function shallowCheck(schema: Record<string, unknown>, input: unknown): ParamIssue[] {
  if (!TYPE_OF.object!(input)) return [{ path: [], message: 'expected an object of arguments' }];
  const args = input as Record<string, unknown>;
  const issues: ParamIssue[] = [];
  for (const key of (schema['required'] as string[] | undefined) ?? []) {
    if (args[key] === undefined) issues.push({ path: [key], message: 'required' });
  }
  const properties = (schema['properties'] as Record<string, Record<string, unknown>> | undefined) ?? {};
  for (const [key, value] of Object.entries(args)) {
    const prop = properties[key];
    if (prop === undefined || value === undefined) continue;
    if ('type' in prop && !typeMatches(prop['type'], value))
      issues.push({ path: [key], message: `expected ${JSON.stringify(prop['type'])}` });
    else if (Array.isArray(prop['enum']) && !(prop['enum'] as unknown[]).includes(value))
      issues.push({ path: [key], message: `expected one of ${JSON.stringify(prop['enum'])}` });
  }
  return issues;
}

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
  const check = options.check ?? shallowCheck;
  return Object.freeze({
    jsonSchema: schema,
    safeParse(input: unknown) {
      const value = input === undefined ? {} : input;
      const issues = check(schema, value);
      return issues.length === 0
        ? ({ success: true, data: value as P } as const)
        : ({ success: false, error: { issues } } as const);
    },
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
