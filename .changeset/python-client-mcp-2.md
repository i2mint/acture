---
"acture": minor
---

The Python client (PyPI `acture`) now needs `mcp>=2,<3`. `call_raw` returns the SDK's own result, so its fields are now `is_error` and `structured_content`; `input_schema`, the `Command` calls and `ActureError` are unchanged. `http_transport(headers=...)` works with mcp 2's HTTP client.

Also from mcp 2: an HTTP redirect to another origin is no longer followed, and the content-block dicts returned for a result without structured content use wire names (`_meta`, not `meta`).
