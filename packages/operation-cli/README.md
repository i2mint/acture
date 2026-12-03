# acture-operation-cli

Read a plain operation table as a command line. A package that describes its verbs as one table gets its CLI from this reader instead of a hand-written `parseArgs` loop.

```ts
import { z } from 'zod';
import { define, runCli } from 'acture-operation-cli';

const operations = [
  define({
    name: 'search',
    description: 'Find notes containing every given word.',
    input: { query: z.string().describe('Words that must all appear.'), limit: z.coerce.number().optional() },
    positional: 'query',
    joined: true, // `notes search two words`
    effect: 'read',
    run: (input, host) => host.search(input.query, input.limit),
  }),
] as const;

process.exitCode = await runCli(operations, process.argv.slice(2), { name: 'notes' });
```

- Flags come from the Zod input shape: kebab-case, a boolean is a flag, an array is a comma separated value (`--tags "a, b"`; `--tags ""` is the empty list), one optional bare argument per command.
- `--help` and the command list come from the descriptions.
- One JSON result on stdout; an error is `{"error": ...}` on stderr, exit 1 for a failure and 2 for a usage mistake (`UsageError`, or an input the schema refuses).
- `globals` declares flags every command takes (`--store`); `host(globals)` builds what `run` receives.

The table is not acture's `CommandRecord`: it needs no registry and depends only on `zod`. Any other surface (an MCP server, a tool list for a model) is another reader of the same table. The `effect` field (`read`, `write`, `destructive`) is for those hosts. This package is private until its first release; see acture#107 and #109.
