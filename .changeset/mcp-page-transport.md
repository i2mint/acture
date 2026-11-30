---
"acture-mcp-server": minor
---

New `createPageTransport({ post })`: an MCP SDK transport for a registry that lives in a browser page while the agent loop runs in another process. The page feeds the loop's messages in with `receive(msg)` and posts answers out through the `post` function the host supplies; there is no socket of its own. `createMcpServer(registry, ...).connect(transport)` then gives the loop the usual handshake, `tools/list`, `tools/call`, resources and `tools/list_changed`. Documented in `docs/hand-written-assistant-runtime.md`.
