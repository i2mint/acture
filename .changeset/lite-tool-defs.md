---
"acture": minor
---

`acture/lite` can hand its commands to an agent as tools without Zod: `jsonParams(schema)` states a command's params as JSON Schema (checked shallowly at dispatch, or by a `check` of your own), and `toolDefs(registry)` returns `{ name, description, inputSchema }` per command. `ParamSchema` gains an optional `jsonSchema`, which `toJsonSchema` (and so the MCP and AI adapters) uses as it is.
