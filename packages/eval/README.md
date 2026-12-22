# acture-eval

> **acture is a development tool first.** This package is an *optional accelerator*: an agent can hand-write the same harness in your project, with no `acture-*` dependency. See [`docs/positioning.md`](../../docs/positioning.md).

Find out how well a model uses your commands, and whether a change to them (a new command, a renamed one, a shorter prompt) helps. Scoring is by code, over the calls the model made and the state your app ended up in. There is no judge model.

```ts
import { crossCases, meanBy, memoryStore, replayBackend, runCases, scoreCalls } from 'acture-eval';
import type { ExpectedCall, RunOutput, Transcript } from 'acture-eval';

const cases = crossCases({
  requests: [{ id: 'leeks', request: 'Plant leeks and water them.' }],
  arms: [
    { id: 'base' }, // what the adapters show by default
    { id: 'no-list', commands: ['plot.plant', 'plot.water'] },
  ],
  system: (tool) => `You keep a garden. Start with ${tool('plot.plant')}.`,
});

const recorded: Record<string, Transcript> = { /* 'base/leeks': { reply, turns, calls: [{ name, input }] } */ };
const backend = replayBackend({
  transcriptOf: (c) => recorded[`${c.arm.id}/${c.id}`],
  open: () => openApp(), // { registry, state: () => ... }, a fresh app every time
});

// Keep what the model did, then score it: a new score needs no new run.
type Row = { arm: string; request: string; output: RunOutput<Garden> };
const store = memoryStore<Row>();
await runCases({ cases, store, run: async (c) => ({ arm: c.arm.id, request: c.id, output: await backend(c) }) });

const expected: Record<string, ExpectedCall[]> = { leeks: [{ command: 'plot.plant' }, { command: 'plot.water' }] };
const table = meanBy(
  store.records,
  (r) => r.value.arm,
  (r) => scoreCalls(r.value.output.calls, expected[r.value.request] ?? []),
);
```

- **`runCases`** runs a few cases at a time, stores one record per finished case, and skips the cases the store already holds. `limit` and `shouldStop` cap a run; a case whose run throws is reported and retried next time.
- **Arms** are data: which commands the model gets, any extra ones, and the prompt. An arm that names an unknown or internal command is an error. Calls still go through your app's own registry, so undo or telemetry wrapped around it keeps working.
- **`replayBackend`** dispatches the calls of a recorded run again on a fresh app, so a change to a command or to a score is checked without calling a model. It cannot show what the model would have done differently.
- **`scoreCalls`** counts matched, extra, unknown, invalid, failed and missing calls. `callCost` weighs them by costs you state, and `meanBy` averages any metrics per arm.

A backend is any `(evalCase) => Promise<RunOutput>`, and a store is `{ keys, append }`. To keep results on disk, so that a stopped or killed run goes on from where it was:

```ts
import { jsonlStore } from 'acture-eval/node';

const store = jsonlStore<Row>('results/garden.jsonl'); // one record per line; `await store.records()` reads them
```

Backends that call a model are not here yet; see [acture#129](https://github.com/i2mint/acture/issues/129). This package is private until its first release.
