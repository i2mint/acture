---
"acture": minor
"acture-ai-vercel": minor
"acture-mcp-server": minor
---

Pictures in command results: an ok value with `media: [{ data, mediaType: 'image/…' }]` now reaches the model as pictures (an AI SDK content output; MCP `image` items) instead of base64 text. `toAITools` takes `media: 'image-data' | 'file' | false` (default `'image-data'`, for AI SDK 6 and 7). `acture` exports `splitMedia`; `acture-ai-vercel` and `acture-mcp-server` now require `acture` ^1.6.0. Type note: `CallToolResponse.content` is a text item followed by any image items.
