# acture-mcp-server

## 1.6.0

### Minor Changes

- c121b84: `createMcpServer` takes two more options. `onDispatched(cmd, result, ms)` is called after each `tools/call` that dispatched a registered command, the third argument being the duration in milliseconds, so a host that counts calls, refusals and error codes no longer wraps every command's `execute`. `instructions` (a string) goes in the MCP `initialize` result, where clients such as Claude Code add it to the model's context.
- b24c751: Pictures in command results: an ok value with `media: [{ data, mediaType: 'image/…' }]` now reaches the model as pictures (an AI SDK content output; MCP `image` items) instead of base64 text. `toAITools` takes `media: 'image-data' | 'file' | false` (default `'image-data'`, for AI SDK 6 and 7). `acture` exports `splitMedia`; `acture-ai-vercel` and `acture-mcp-server` now require `acture` ^1.6.0. Type note: `CallToolResponse.content` is a text item followed by any image items.

### Patch Changes

- ea0c72e: `toAnthropicStrict` now reports a tuple with a rest element as unsupported, so the tool is sent non-strict instead of with a schema that refused every valid call. An `onDispatched` hook that throws or rejects is logged in both `createMcpServer` and `toAITools`, and never crashes the process or changes the tool result. `toAITools`' hook now gets the same arguments as the MCP server's: `(cmd, result, ms)`; a hook of `toAITools` that throws no longer surfaces to the model as a tool error.

## 1.5.0

### Minor Changes

- 387a4f2: New `createPageTransport({ post })`: an MCP SDK transport for a registry that lives in a browser page while the agent loop runs in another process. The page feeds the loop's messages in with `receive(msg)` and posts answers out through the `post` function the host supplies; there is no socket of its own. `createMcpServer(registry, ...).connect(transport)` then gives the loop the usual handshake, `tools/list`, `tools/call`, resources and `tools/list_changed`. Documented in `docs/hand-written-assistant-runtime.md`.

## 1.4.0

### Minor Changes

- eb206ee: `context` now also hides commands whose `when` is false from the tool list: `buildToolsList(registry, { context })`, `createMcpServer(registry, { context })` and `toAITools(registry, { context })`. It may be a function, read on every `tools/list`, build and dispatch, so the list follows a changing context. Without a context every command is listed, as before; `when_clause_failed` at dispatch remains the backstop.

  Function-form `when`s are never run while listing (they stay excluded by `excludeFunctionWhen`). The list is fixed when built: a context that changes needs a rebuild (`toAITools` per step) or, on the MCP server, a `notifications/tools/list_changed`.

## 1.3.1

### Patch Changes

- 7bdca33: Harden the MCP boundary against non-serializable app values and tool-name
  collisions (adversarial pre-wiring review):

  - **Errors-as-data is never broken by a thrown `JSON.stringify`.** `callGetState`,
    `readResource`, and `formatToolResponse` now serialize app-supplied values
    through a guarded `safeStringify`. A `BigInt`, a circular reference, or a
    throwing `toJSON` in a view value or command result previously threw a
    `TypeError` past the tool-call handler (a JSON-RPC protocol crash instead of
    an `isError` result); it now returns an `unserializable_state` payload. An
    `err(...)` whose `details` is unserializable still delivers its `code`/`message`.
  - **`ok(undefined)` no longer emits a malformed `text: undefined` content field**
    (which drops on the wire and fails a strict client's `CallToolResult` schema);
    it serializes as `"null"`.
  - **`createMcpServer({ getStateTool })` fails fast on a name collision.** A command
    whose sanitized wire name equals the getState tool name (e.g. `app.getState` →
    `app_getState`) would emit a duplicate tool (strict hosts reject the entire
    `tools/list`) and silently shadow the command on `tools/call`. Construction now
    throws a clear, actionable error instead.

## 1.3.0

### Minor Changes

- e58263e: Add a read-only **`getState` tool** — the portable read-side hedge for tools-only
  hosts (research-11 §3.2). MCP resources are the correct read side but the
  least-supported MCP primitive; a single `getState` tool works on **any**
  tools-capable host (tools-only MCP hosts like Cursor, or a direct Anthropic/Vercel
  tool projection).

  - **Pure:** `buildGetStateTool(views, opts)` → a wire-safe (`app_getState` by
    default), `readOnlyHint` tool descriptor whose `view` param enumerates the listed
    view ids; `callGetState(views, args)` reads the requested view (errors-as-data —
    invalid `view` → `isError`, unknown/internal view → `null`). Feed the descriptor
    into a `tools/list` alongside `buildToolsList`, or straight into a non-MCP tool
    array.
  - **Server:** `createMcpServer(registry, { views, getStateTool: true })` merges the
    tool into `tools/list` and routes it in `tools/call`. Default off; requires `views`.
  - `McpToolDescriptor` gained an optional `annotations` field (`readOnlyHint` etc.);
    the getState tool sets it. Additive; command-tool projection is unchanged.

## 1.2.0

### Minor Changes

- a78169a: Add a read-side **MCP resources** projection — the state-exposure half of an
  "operate my app" AI assistant (research-11 §3). Where `buildToolsList` projects
  commands (actions) to MCP tools, the new `buildResourcesList` / `readResource`
  project **views** (typed selectors over app state) to MCP resources, so a model
  can _see_ current state before it acts.

  - **Pure layer (`resources.ts`, no SDK dependency):** `buildResourcesList(views, opts)`,
    `readResource(views, uri)`, `viewIdToUri`, and the `ViewSource` interface —
    mirroring the hand-written `ViewRegistry` (`list` / `read` / `onStateChanged`)
    from `docs/hand-written-view-registry.md`. Tier-filtered like tools (`internal`
    never projected); a `ViewSource` supplies the state, so acture-mcp stays
    state-library-agnostic.
  - **Server glue (`createMcpServer`):** a new optional `views` option wires
    `resources/list` + `resources/read`, advertises the `resources` capability, and
    wires `resources/subscribe` liveness to the source's `onStateChanged`
    (`notifications/resources/updated`). Omit `views` for a tools-only server — the
    default is unchanged, fully backward-compatible.

  Additive only; no change to the existing tools projection.

## 1.1.0

### Minor Changes

- 8343c90: Sanitize command ids to wire-safe tool names for LLM tool-calling adapters (refs #24).

  OpenAI, Anthropic, and MCP all constrain tool / function names to `^[a-zA-Z0-9_-]{1,64}$`. The dotted command ids that acture encourages (`app.search.run`, `app.corpus.create`) were emitted verbatim as the tool name, which made every projected tool rejected at request-validation time with e.g.:

  > Invalid `tools[0].function.name`: `app.search.run`. Expected a string that matches the pattern `^[a-zA-Z0-9_-]+$`.

  **`acture` (core)**

  - Added `commandIdToToolName(id)` — pure, idempotent projection that replaces forbidden chars with `_` and truncates with a stable hash suffix past 64 chars.
  - Added `buildToolNameToIdMap(ids)` — inverse map for translating tool-call events back to canonical `cmd.id`.
  - Exported `TOOL_NAME_PATTERN` / `TOOL_NAME_MAX_LENGTH` constants.

  **`acture-ai-vercel`**

  - `toAITools(registry)` now keys its output by the sanitized wire name. Dispatch still uses the canonical `cmd.id` (closed over per tool), so `onDispatched` and the registry's command lookup are unchanged.
  - Added `toToolNameMap(registry, opts)` — `{ toolName: cmd.id }` for the same filter `toAITools` would apply, so consumers can recover the original id from `tool-call` events.

  **`acture-mcp-server`**

  - `buildToolsList(...)` names are sanitized the same way.
  - `callTool(registry, name, ...)` now accepts **either** form: the canonical `cmd.id` or the sanitized wire name an MCP client would echo back on `tools/call`.

## 1.0.1

### Patch Changes

- 6d803a5: Pin the MCP protocol-spec version this package is built against (currently `2025-11-25`). New test (`spec-version.test.ts`) asserts the SDK's `LATEST_PROTOCOL_VERSION` matches the pinned expected value and that `SUPPORTED_PROTOCOL_VERSIONS` still contains the older dates we interoperate with — so an SDK upgrade that bumps the spec is caught explicitly and can be evaluated as a deliberate, semver-major refresh of `acture-mcp-server` rather than an accidental transitive-dep pickup. README documents the policy and points at the test's upgrade checklist.
