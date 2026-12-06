---
"acture-ai-vercel": minor
---

`toAITools` uses a command's own `params.jsonSchema` when it has one (as `toolDefs` and the MCP server do), instead of always converting a Zod schema, so one command sends one schema through every surface.

New `strict` option for strict tool use (`tool({ strict: true })`, where the provider guarantees schema-valid arguments): `toAITools(registry, { strict: true })` or `{ strict: { budget, priority } }`. A strict tool's schema is projected onto the JSON Schema subset strict mode accepts (`toStrictSchema`: numeric and length bounds, patterns and tuple lengths move into the description in words, `oneOf` becomes `anyOf`, objects are closed, other keywords are dropped), and `registry.dispatch` still validates with the command's own schema. Anthropic refuses a request whose strict tools have more than 24 optional parameters in all, so tools go strict in `priority` order until `budget` (default 24, `STRICT_OPTIONAL_LIMIT`) is spent and the rest are sent non-strict with their full schemas. `optionalCount` and `toStrictSchema` are exported.
