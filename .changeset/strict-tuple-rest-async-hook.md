---
"acture": patch
"acture-ai-vercel": patch
"acture-mcp-server": patch
---

`toAnthropicStrict` now reports a tuple with a rest element as unsupported, so the tool is sent non-strict instead of with a schema that refused every valid call. An `onDispatched` hook that throws or rejects is logged in both `createMcpServer` and `toAITools`, and never crashes the process or changes the tool result. `toAITools`' hook now gets the same arguments as the MCP server's: `(cmd, result, ms)`; a hook of `toAITools` that throws no longer surfaces to the model as a tool error.
