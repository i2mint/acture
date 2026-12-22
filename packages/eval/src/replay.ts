/**
 * A backend with no model: it takes the calls a model made in a recorded run
 * and dispatches them again on a freshly opened app. Use it to score old runs
 * against changed commands or changed scores, and to test an eval for free.
 *
 * What it cannot show is what the model would have done differently: the calls
 * are fixed, whatever the results now say.
 */

import { err } from 'acture';
import { armRegistry, toolIds } from './arms.js';
import type { EvalCase, OpenCase, RunBackend, ToolCall, Transcript } from './types.js';

export function replayBackend<S>(options: {
  /** The recorded run of a case; `undefined` when there is none, which fails the case. */
  transcriptOf: (evalCase: EvalCase) => Transcript | undefined | Promise<Transcript | undefined>;
  open: OpenCase<S>;
}): RunBackend<S> {
  const { transcriptOf, open } = options;
  return async (evalCase) => {
    const transcript = await transcriptOf(evalCase);
    if (!transcript) {
      throw new Error(`No transcript for "${evalCase.id}" under arm "${evalCase.arm.id}", trial ${evalCase.trial}`);
    }
    const { id, request, trial, arm } = evalCase;
    const session = await open({ id, request, trial, armId: arm.id });
    const registry = armRegistry(session.registry, arm);
    const ids = toolIds(registry);

    const calls: ToolCall[] = [];
    // One after the other: a later call may depend on what an earlier one did.
    for (const { name, input: recorded } of transcript.calls) {
      const input = recorded === undefined ? {} : recorded;
      const commandId = ids.get(name);
      calls.push(
        commandId === undefined
          ? { name, input, result: err('unknown_tool', `The arm has no tool "${name}"`) }
          : { name, input, commandId, result: await registry.dispatch(commandId, copyJson(input), session.context?.()) },
      );
    }
    return { ...transcript, calls, state: session.state() };
  };
}

/** A handler may keep or change its params; the transcript must not change with them. */
function copyJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}
