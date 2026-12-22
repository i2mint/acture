/**
 * Arms: the commands a case's model gets, and the cases that cross every
 * request with every arm.
 *
 * A tool that is silently missing makes an ablation meaningless, so anything
 * an arm names that the model would not see is an error.
 */

import { commandIdToToolName, createRegistry } from 'acture';
import type { CreateRegistryOptions, Registry } from 'acture';
import type { Arm, EvalCase } from './types.js';

/**
 * The registry an arm's model works with: exactly the arm's tools. The source
 * registry is left as it was.
 *
 * Throws when the arm names a command the registry does not have, names one
 * twice, or names an internal one (no adapter shows those to a model), and
 * when two commands would get the same tool name.
 *
 * `options` are the source registry's own, needed only when it was created
 * with a `defaultTier`.
 */
export function armRegistry(source: Registry, arm: Arm, options?: CreateRegistryOptions): Registry {
  const { commands, extra = [] } = arm;
  const known = () => source.list({ tiers: 'all' }).map((c) => c.id).join(', ') || '(none)';
  const chosen =
    commands === undefined
      ? source.list()
      : commands === 'all'
        ? source.list({ tiers: 'all' })
        : commands.map((id) => {
            const command = source.get(id);
            if (!command) throw new Error(`Arm "${arm.id}": no command "${id}". Known: ${known()}`);
            return command;
          });

  const registry = createRegistry({ ...options, strictDuplicates: true });
  registry.registerAll([...chosen, ...extra]);

  const shown = new Set(registry.list({ tiers: 'all' }).map((c) => c.id));
  for (const { id } of [...chosen, ...extra]) {
    if (!shown.has(id)) throw new Error(`Arm "${arm.id}": "${id}" is internal, so a model never sees it`);
  }
  toolIds(registry);
  return registry;
}

/** Tool name to command id, for every command of an arm's registry. */
export function toolIds(registry: Registry): ReadonlyMap<string, string> {
  const ids = new Map<string, string>();
  for (const { id } of registry.list({ tiers: 'all' })) {
    const name = commandIdToToolName(id);
    const other = ids.get(name);
    if (other !== undefined) throw new Error(`Commands "${other}" and "${id}" share the tool name "${name}"`);
    ids.set(name, id);
  }
  return ids;
}

/** Every request under every arm, `trials` times each (default 1). */
export function crossCases(options: {
  requests: readonly { readonly id: string; readonly request: string }[];
  arms: readonly Arm[];
  /** The base system prompt; an arm's own `prompt` replaces it. */
  system: EvalCase['system'];
  trials?: number;
}): EvalCase[] {
  const { requests, arms, system, trials = 1 } = options;
  if (!Number.isInteger(trials) || trials < 1) throw new RangeError(`trials must be a whole number from 1, not ${trials}`);
  return arms.flatMap((arm) =>
    requests.flatMap(({ id, request }) =>
      Array.from({ length: trials }, (_, trial) => ({ id, request, arm, trial, system: arm.prompt ?? system })),
    ),
  );
}
