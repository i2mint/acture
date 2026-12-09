---
"acture-ai-vercel": minor
"acture-mcp-server": minor
---

Pictures in command results: an ok value with `media: [{ data, mediaType: 'image/…' }]` now reaches the model as pictures (an AI SDK content output; MCP `image` items) instead of base64 text. `toAITools` takes `media: 'file' | 'image-data' | false` (`'image-data'` for AI SDK 6). `acture-ai-vercel` now requires `acture` ^1.6.0, which its strict mode already imports from. Type note: `CallToolResponse.content` is a text item followed by any image items.
