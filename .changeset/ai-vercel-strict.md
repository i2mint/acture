---
"acture": minor
"acture-ai-vercel": minor
---

`acture-ai-vercel`: `toAITools` builds each tool's schema with core's `toJsonSchema`, so a command's own `params.jsonSchema` (from `jsonParams()`) is what the model sees, as `toolDefs` and the MCP server already read it.

New `strict` option for strict tool use (`tool({ strict: true })`, which needs AI SDK v6 or later: v5 has no per-tool `strict` and ignores it). `strict: true` is Anthropic's mode: a strict tool's schema is projected onto the JSON Schema subset it accepts, and tools go strict in `priority` order until the request's limits (20 strict tools, 24 optional and 16 union-typed parameters in all) are spent; a tool that does not fit, or that strict mode cannot take (a record), is sent non-strict with its full schema. `strict: { provider: 'openai' }` makes every tool strict with core's OpenAI-style schema and removes the `null`s it asked the model for before dispatch. `registry.dispatch` always validates with the command's own schema.

`acture` (core) exports the Anthropic profile: `toAnthropicStrict(schema)` (the projection, with what it could not keep as `warnings` and `supported: false` for an open object or a root union), `strictCost(schema)` (optional and union-typed parameters, counted at each `$ref` use; a recursive schema costs `Infinity`), `chooseStrict(candidates, order, limits)` and `ANTHROPIC_STRICT_LIMITS`.
