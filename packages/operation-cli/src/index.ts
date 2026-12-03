/**
 * acture-operation-cli: read a plain operation table as a command line.
 *
 * A package that describes its verbs as one table (`{ name, description, input, effect, run }`)
 * gets its CLI from this one reader instead of a hand-written `parseArgs` loop: flags come from
 * the Zod input shape (kebab-case; a boolean is a flag; an array is a comma separated value; one
 * optional bare argument per command), `--help` from the descriptions, one JSON result on stdout,
 * exit 1 for a failure and 2 for a usage mistake. Any other surface (an MCP server, a tool list,
 * a registry in a page) is another reader of the same table, never a second list.
 *
 * The table is deliberately not acture's `CommandRecord`: it needs no registry and no acture
 * dependency (only `zod`), so a small package can adopt it alone; a registry can be projected
 * into such a table by the host.
 */
import { parseArgs } from 'node:util';
import { z } from 'zod';

/** What an operation does to the host, least to most: a host may serve `read` freely, ask before `write`, keep `destructive` back. */
export type Effect = 'read' | 'write' | 'destructive';

export interface Operation<S extends z.ZodRawShape = z.ZodRawShape, H = unknown> {
  name: string;
  description: string;
  /** The input, as a Zod raw shape (one field per flag). */
  input: S;
  /** For a command line: the input field a bare argument fills (`tool edit <id>`). */
  positional?: keyof S & string;
  /** For a command line: whether several bare arguments are joined into it (`tool search two words`). */
  joined?: boolean;
  effect: Effect;
  run(input: z.output<z.ZodObject<S>>, host: H): Promise<unknown> | unknown;
}

/** Declare an operation with its input type inferred (an identity function, for the types). */
export const define = <S extends z.ZodRawShape, H = unknown>(op: Operation<S, H>): Operation<S, H> => op;

/** A mistake of the caller (an unknown command or flag, a value the schema refuses): exit code 2, not 1. */
export class UsageError extends Error {}

/** A flag every command takes besides its own (`--store`, `--header`): read by the host, not by the operation. */
export interface GlobalFlag {
  type: 'string' | 'boolean';
  multiple?: boolean;
  description?: string;
  /** How it is shown in help: `--store <file|url>`. */
  placeholder?: string;
}

export interface RunCliOptions<H> {
  /** The command's name, for usage and error text. */
  name: string;
  /** One line about what the tool is, shown above the commands. */
  summary?: string;
  /** Flags every command takes; their values reach `host`. `--help` is always known. */
  globals?: Record<string, GlobalFlag>;
  /** Build what `run` receives from the parsed global flags (default: the flags themselves). */
  host?: (globals: Record<string, string | boolean | (string | boolean)[] | undefined>) => H | Promise<H>;
  /** Where output goes (default: the process's streams). */
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
}

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** What an input field is underneath its `optional()` wrappers: `boolean` is a flag, `array` a comma separated value. */
const kindOf = (t: z.ZodType): string | undefined => {
  let inner: any = t;
  while (inner?.def?.innerType) inner = inner.def.innerType;
  return inner?.def?.type;
};

/** The help text of a table. */
export function helpText(operations: readonly Operation<any, any>[], { name, summary, globals = {} }: Pick<RunCliOptions<unknown>, 'name' | 'summary' | 'globals'>): string {
  const lines = [...(summary ? [`${name}: ${summary}`, ''] : []), `Usage: ${name} <command> [options]`, '', 'Commands'];
  for (const op of operations) {
    lines.push(`  ${op.name}${op.positional ? ` <${op.positional}>` : ''}`.padEnd(22) + op.description);
    for (const [key, type] of Object.entries(op.input)) {
      if (key === op.positional) continue;
      lines.push(`      --${kebab(key)}`.padEnd(26) + ((type as z.ZodType).description ?? ''));
    }
  }
  lines.push('', 'Everywhere');
  for (const [flag, g] of Object.entries(globals)) lines.push(`  --${flag}${g.type === 'string' ? ` <${g.placeholder ?? 'value'}>` : ''}`.padEnd(26) + (g.description ?? '') + (g.multiple ? ' (repeatable)' : ''));
  lines.push('  --help');
  return lines.join('\n');
}

/**
 * Run the command named by `argv[0]` over `operations`. Returns the exit code: 0 on success,
 * 1 for a failure (a thrown error; printed as `{"error": ...}` on stderr), 2 for a usage
 * mistake (also on stderr; no command given prints the help and returns 2).
 */
export async function runCli<H = Record<string, unknown>>(
  operations: readonly Operation<any, H>[],
  argv: readonly string[],
  options: RunCliOptions<H>,
): Promise<number> {
  const out = options.stdout ?? ((t: string) => void process.stdout.write(t));
  const err = options.stderr ?? ((t: string) => void process.stderr.write(t));
  const globals = options.globals ?? {};
  const names = operations.map((o) => o.name).join(', ');
  const [name, ...rest] = argv;
  if (!name || name === '--help' || name === '-h' || name === 'help') {
    out(`${helpText(operations, options)}\n`);
    return name ? 0 : 2;
  }
  const op = operations.find((o) => o.name === name);
  try {
    if (name.startsWith('-')) throw new UsageError(`the command comes first: ${options.name} <command> [options]; commands: ${names}`);
    if (!op) throw new UsageError(`unknown command ${JSON.stringify(name)}; commands: ${names}`);
    const flags: Record<string, { type: 'string' | 'boolean'; multiple?: boolean }> = { help: { type: 'boolean' } };
    for (const [flag, g] of Object.entries(globals)) flags[flag] = { type: g.type, ...(g.multiple ? { multiple: true } : {}) };
    for (const [key, type] of Object.entries(op.input)) flags[kebab(key)] = { type: kindOf(type as z.ZodType) === 'boolean' ? 'boolean' : 'string' };
    let parsed;
    try {
      parsed = parseArgs({ args: rest, options: flags, allowPositionals: true, strict: true });
    } catch (e) {
      throw new UsageError((e as Error).message);
    }
    if (parsed.values.help) {
      out(`${helpText(operations, options)}\n`);
      return 0;
    }
    const input: Record<string, unknown> = {};
    for (const [key, type] of Object.entries(op.input)) {
      const v = parsed.values[kebab(key)];
      if (v === undefined) continue;
      // a list is written comma separated on a command line; "" is the empty list
      input[key] = kindOf(type as z.ZodType) === 'array' ? String(v).split(',').map((part) => part.trim()).filter(Boolean) : v;
    }
    if (parsed.positionals.length) {
      if (!op.positional) throw new UsageError(`${op.name} takes no bare argument, got ${JSON.stringify(parsed.positionals[0])}`);
      if (parsed.positionals.length > 1 && !op.joined) throw new UsageError(`${op.name} takes one <${op.positional}>, got ${parsed.positionals.length}: ${parsed.positionals.join(' ')}`);
      input[op.positional] = parsed.positionals.join(' ');
    }
    const checked = z.object(op.input).safeParse(input);
    if (!checked.success) throw new UsageError(checked.error.issues.map((i) => `--${kebab(String(i.path[0] ?? ''))}: ${i.message}`).join('; '));
    const globalValues = Object.fromEntries(Object.keys(globals).map((g) => [g, parsed.values[g]])) as Record<string, any>;
    const host = options.host ? await options.host(globalValues) : (globalValues as H);
    out(`${JSON.stringify(await op.run(checked.data, host), null, 2)}\n`);
    return 0;
  } catch (e) {
    // a value the schema refuses inside `run` is the caller's mistake too
    const usage = e instanceof UsageError || e instanceof z.ZodError;
    const message = e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ') : (e as Error).message;
    err(`${JSON.stringify({ error: message })}\n`);
    return usage ? 2 : 1;
  }
}
