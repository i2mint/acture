/**
 * Arms: the commands a case's model gets, and the cases that cross every
 * request with every arm.
 *
 * A tool that is silently missing makes an ablation meaningless, so anything
 * an arm names that the model would not see is an error.
 */

import { commandIdToToolName, isFunctionWhen } from 'acture';
import type { Registry } from 'acture';
import type { Arm, EvalCase } from './types.js';

/**
 * The registry an arm's model works with: exactly the arm's commands, as a
 * fixed view over the app's own registry. Dispatches go through the app's
 * registry, so what the app wrapped around it (undo, telemetry) still runs,
 * and its handlers can still reach commands the arm leaves out.
 *
 * `source` is changed: the arm's extras are registered on it, in place of a
 * command of the same id the arm leaves out. Open a fresh one per case; one
 * that already took an arm's extras is refused.
 *
 * Throws when the arm names a command the registry does not have, names one
 * twice, or names an internal one, and when two commands would get the same
 * tool name.
 *
 * A backend must show the model all of it. The adapters leave some commands
 * out by default, so pass them `tiers: 'all', excludeFunctionWhen: false`.
 */
export function armRegistry(source: Registry, arm: Arm): Registry {
  const { commands, extra = [] } = arm;
  const fail = (why: string) => new Error(`Arm "${arm.id}": ${why}`);
  if (withExtras.has(source)) throw fail("this registry already holds an arm's extras; open a fresh app per case");
  const showable = new Set(idsOf(source.list({ tiers: 'all' })));

  const chosen = new Set<string>();
  const choose = (id: string) => {
    if (chosen.has(id)) throw fail(`"${id}" is there twice`);
    chosen.add(id);
  };
  if (commands === undefined) source.list().filter((c) => !isFunctionWhen(c.when)).forEach((c) => choose(c.id));
  else if (commands === 'all') showable.forEach(choose);
  else {
    for (const id of commands) {
      if (!source.has(id)) throw fail(`no command "${id}". Known: ${[...showable].join(', ') || '(none)'}`);
      if (!showable.has(id)) throw fail(`"${id}" is internal, so a model never sees it`);
      choose(id);
    }
  }
  idsOf(extra).forEach(choose);
  if (extra.length > 0) withExtras.add(source);
  for (const command of extra) {
    source.unregister(command.id);
    source.register(command);
    if (!idsOf(source.list({ tiers: 'all' })).includes(command.id)) {
      throw fail(`"${command.id}" is internal, so a model never sees it`);
    }
  }

  const fixed = (): never => {
    throw fail('its registry is a fixed view; change the arm instead');
  };
  const view: Registry = {
    register: fixed,
    registerAll: fixed,
    unregister: fixed,
    get: (id) => (chosen.has(id) ? source.get(id) : undefined),
    has: (id) => chosen.has(id) && source.has(id),
    list: (options) => source.list(options).filter((c) => chosen.has(c.id)),
    size: () => [...chosen].filter((id) => source.has(id)).length,
    dispatch: async (id, params, ctx, options) =>
      chosen.has(id)
        ? source.dispatch(id, params, ctx, options)
        : { ok: false, error: { code: 'unknown_command', message: `The arm has no command "${id}"` } },
    onCommandsChanged: (listener) => source.onCommandsChanged(listener),
  };
  toolIds(view);
  return view;
}

/** Registries changed by an arm: the next arm would silently get its extras. */
const withExtras = new WeakSet<Registry>();

const idsOf = (commands: readonly { readonly id: string }[]) => commands.map((c) => c.id);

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
