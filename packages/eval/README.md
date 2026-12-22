# acture-eval

> **acture is a development tool first.** This package is an *optional accelerator*: an agent can hand-write the same harness in your project, with no `acture-*` dependency. See [`docs/positioning.md`](../../docs/positioning.md).

Find out how well a model uses your commands, and whether a change to them (a new command, a renamed one, a shorter prompt) helps. Scoring is by code, over the calls the model made and the state your app ended up in. There is no judge model.

```ts
import { crossCases, memoryStore, replayBackend, runCases, scoreCalls } from 'acture-eval';

const cases = crossCases({
  requests: [{ id: 'leeks', request: 'Plant leeks and water them.' }],
  arms: [
    { id: 'base' },                                    // every stable command
    { id: 'no-list', commands: ['plot.plant', 'plot.water'] },
  ],
  system: (tool) => `You keep a garden. Start with ${tool('plot.plant')}.`,
});

const backend = replayBackend({
  transcriptOf: (c) => recorded[`${c.arm.id}/${c.id}`],  // { reply, turns, calls: [{ name, input }] }
  open: () => openApp(),                                 // a fresh { registry, state: () => ... } per case
});

const store = memoryStore();
await runCases({
  cases,
  store,
  run: async (c) => {
    const output = await backend(c);
    return { arm: c.arm.id, ...scoreCalls(output.calls, expected[c.id]), watered: allWatered(output.state) };
  },
});
```

- **`runCases`** runs a few cases at a time, stores one record per finished case, and skips the cases the store already holds. `limit` and `shouldStop` cap a run; a case whose run throws is reported and retried next time.
- **Arms** are data: which commands the model gets, any extra ones, and the prompt. An arm that names an unknown or internal command is an error, not a tool that is silently missing.
- **`replayBackend`** dispatches the calls of a recorded run again on a fresh app, so a change to a command or to a score is checked without calling a model. It cannot show what the model would have done differently.
- **`scoreCalls`** counts matched, extra, unknown, invalid, failed and missing calls. `callCost` weighs them by costs you state, and `meanBy` averages any metrics per arm.

A backend is any `(evalCase) => Promise<RunOutput>`, and a store is `{ keys, append }`. Backends that call a model and a store on disk are not here yet; see [acture#129](https://github.com/i2mint/acture/issues/129). This package is private until its first release.
