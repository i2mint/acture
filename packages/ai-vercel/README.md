# acture-ai-vercel

> **acture is a development tool first.** This package is an *optional accelerator* — an agent can hand-write this integration into your project instead, with no `acture-*` dependency. Installing it is a deliberate, opt-in choice to reuse tested code rather than own it. See [`docs/positioning.md`](../../docs/positioning.md).

Project an [acture](https://npm.im/acture) registry as [Vercel AI SDK](https://sdk.vercel.ai) tool definitions. Drop directly into `streamText({ tools })` / `generateText({ tools })`.

## Install

```sh
pnpm add acture-ai-vercel ai acture zod
```

Requires **AI SDK v5 or later** (`ai@^5 || ^6 || ^7`), where a tool's schema field is
`inputSchema`. For `ai@^4` — which called it `parameters` — use `acture-ai-vercel@1`.
Staying on v4 is not recommended: its final `@ai-sdk/google` predates Gemini 3 and
drops the `thoughtSignature` Gemini 3 requires you to echo back, so multi-step tool
calling fails outright.

## Use

```ts
import { streamText, isStepCount } from 'ai';
import { anthropic } from '@ai-sdk/anthropic';
import { toAITools } from 'acture-ai-vercel';
import { registry } from './registry';

const result = streamText({
  model: anthropic('claude-sonnet-5'),
  tools: toAITools(registry),
  prompt: 'Add three nodes labeled A, B, C and connect them in a triangle.',
  stopWhen: isStepCount(8),
});

for await (const part of result.fullStream) {
  // ...
}
```

## Strict tool use

```ts
tools: toAITools(registry, { strict: { priority: ['app.present'] } })   // or strict: true
```

`strict` makes the provider guarantee schema-valid arguments. **Needs AI SDK v6 or later** (v5 has no per-tool `strict`; the field is ignored). `registry.dispatch` still validates with the command's own schema, so nothing is lost at runtime.

- **Anthropic** (default). Strict mode accepts a subset of JSON Schema, so each strict tool's schema is projected onto it (`toAnthropicStrict` in `acture`): bounds, patterns and tuple lengths move into the description in words, objects are closed. A request is refused past 20 strict tools, 24 optional and 16 union-typed parameters across all of them, so tools go strict in `priority` order (command ids) and one that does not fit is skipped (a later, smaller one may still fit). The rest, and any tool strict mode cannot take (a record), are sent non-strict with their full schemas. `limits` overrides the numbers.
- **OpenAI**: `strict: { provider: 'openai' }` makes every tool strict with `toJsonSchema(cmd, { strict: true })` (all properties required, optional ones nullable); the `null`s the model sends are removed (`fromStrictArgs`) before dispatch.

A command's own `params.jsonSchema` (from `jsonParams()`) is used as stated when not strict.

## Pictures in results

A command that returns a picture puts it in `media`: `ok({ frame: 3, media: [{ data: base64, mediaType: 'image/jpeg' }] })`. The model then sees the picture, not its base64 as text: `toAITools` sends the rest of the value as text and each picture as a file part, and `acture-mcp-server` sends MCP `image` items. The default form works on AI SDK 6 and 7; on 7 pass `media: 'file'` to avoid the SDK's deprecation notice. `media: false` sends plain JSON, as AI SDK 5 always does. Whether a picture is seen also depends on the provider: OpenAI's chat-completions API receives tool results as text. A chat that keeps tool results across turns should drop old pictures from them.

## Tier filter

Default: `{ tiers: ['stable'] }`. Pass `tiers: ['stable', 'experimental']` to expose experimental commands to the model.

## `@deprecated` banners

Description rewrites to `[DEPRECATED] <original>` so the model sees the deprecation before composing tool calls.

## Errors-as-data

Tool `execute` resolves to:

```ts
{ ok: true,  value: ... }        // on success
{ ok: false, error: { code, message, details } }  // on failure
```

The model sees the same shape on every surface (palette, hotkeys, MCP, AI SDK). This is the central guarantee of acture's architecture.

## Why convert to JSON Schema (not pass Zod through)?

The AI SDK accepts a Zod schema on `inputSchema` directly, but we convert each
command's `params` up front with Zod 4's native `z.toJSONSchema()` and hand the SDK a
ready schema via `jsonSchema()`.

This keeps the wire schema *ours*: what the model sees is decided here, not by whichever
Zod-to-JSON-Schema converter the SDK happens to bundle. That coupling has already bitten
us once — `ai` v4 shipped a Zod-**v3**-only converter that, given a Zod **v4** schema,
silently emitted `{}`. The model then saw a tool with no parameters and could not call it,
with no error anywhere.

Runtime validation is unaffected. `registry.dispatch` still validates against the original
Zod schema, so refinements JSON Schema cannot express (`z.refine` predicates and friends)
are still enforced on every dispatch — the JSON Schema is only what the model is *shown*.

## See also

- [`acture-schema-bridge`](https://github.com/i2mint/acture/blob/main/.claude/skills/acture-schema-bridge/SKILL.md)
- [`acture-tier-system`](https://github.com/i2mint/acture/blob/main/.claude/skills/acture-tier-system/SKILL.md)
- [`acture-mcp-server`](../mcp) — the MCP server counterpart
