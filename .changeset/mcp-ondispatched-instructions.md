---
"acture-mcp-server": minor
---

`createMcpServer` takes two more options. `onDispatched(cmd, result, ms)` is called after each `tools/call` that dispatched a registered command, with the same `(cmd, result)` shape as `toAITools`' hook plus the duration in milliseconds, so a host that counts calls, refusals and error codes no longer wraps every command's `execute`. `instructions` (a string) goes in the MCP `initialize` result, where clients such as Claude Code add it to the model's context.
