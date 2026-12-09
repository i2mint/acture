"""Transport helpers for the acture Python client.

Two transports ship in v1:

- **stdio** — launch an acture MCP server as a subprocess and speak
  JSON-RPC over its stdin/stdout. The common Node-side path: a
  ``node dist/cli.js`` (or any other Node executable that runs an
  ``acture-mcp-server``) is launched, and the Python client connects.
- **http** — connect to a long-running ``acture-mcp-server`` over the
  MCP streamable-HTTP transport.

Both are thin wrappers around the official ``mcp`` Python SDK's
``stdio_client`` and ``streamable_http_client``. They exist as factories
so :class:`acture.ActureClient` can take a uniform constructor argument
(an async context manager that yields ``(read, write)`` streams).

Per research-6: ``acture-client`` is a thin facade. Transport-level
configuration that the MCP SDK already exposes (env vars, cwd, headers,
auth) flows through the kwargs of these helpers — the client does not
re-invent the configuration surface.
"""

from __future__ import annotations

import inspect
from contextlib import AsyncExitStack, asynccontextmanager, nullcontext
from typing import Any, AsyncIterator, Awaitable, Callable, Mapping, Sequence

from mcp import StdioServerParameters
from mcp.client.stdio import stdio_client


#: Seconds, as the SDK's own HTTP client has them: the read side stays open for a streamed reply.
HTTP_TIMEOUT = 30.0
HTTP_READ_TIMEOUT = 300.0


@asynccontextmanager
async def stdio_transport(
    command: str,
    args: Sequence[str] = (),
    *,
    env: Mapping[str, str] | None = None,
    cwd: str | None = None,
) -> AsyncIterator[tuple[Any, Any]]:
    """Launch an MCP server over stdio and yield ``(read, write)``.

    Designed to be passed as ``transport=`` to :func:`ActureClient.connect`,
    but usable directly with the ``mcp`` SDK if a caller already has a
    bespoke client loop.

    Args:
        command: executable to launch (e.g. ``"node"``, ``"python"``).
        args: arguments to pass after the executable.
        env: optional environment-variable overrides. Default: inherit.
        cwd: optional working directory for the subprocess.

    Yields:
        A ``(read, write)`` pair of `anyio`-style streams the
        :class:`mcp.ClientSession` constructor expects.
    """
    params = StdioServerParameters(
        command=command,
        args=list(args),
        env=dict(env) if env is not None else None,
        cwd=cwd,
    )
    async with stdio_client(params) as streams:
        yield streams


@asynccontextmanager
async def http_transport(
    url: str,
    *,
    headers: Mapping[str, str] | None = None,
) -> AsyncIterator[tuple[Any, Any]]:
    """Connect to an MCP server over streamable-HTTP and yield ``(read, write)``.

    A thin wrapper over the SDK's ``streamable_http_client``.

    Args:
        url: server URL, including scheme. The MCP spec defines a
             POST-then-stream protocol over a single endpoint; pass
             that endpoint as-is.
        headers: optional HTTP headers (auth bearers, custom routing).

    Yields:
        A ``(read, write)`` pair of streams.
    """
    from mcp.client.streamable_http import streamable_http_client

    # mcp 2 takes headers on an HTTP client, which the caller of
    # `streamable_http_client` then owns and closes.
    owned = nullcontext()
    if headers:
        import httpx2

        timeout = httpx2.Timeout(HTTP_TIMEOUT, read=HTTP_READ_TIMEOUT)
        owned = httpx2.AsyncClient(headers=dict(headers), timeout=timeout)
    async with owned as client:
        async with streamable_http_client(url, http_client=client) as streams:
            yield streams[0], streams[1]


class CallbackTransport:
    """A transport whose far end is a browser page the loop cannot dial.

    The agent loop runs here (Python); the acture registry lives in a page,
    which cannot listen for connections. So the page opens the conversation
    (a streamed HTTP response, a WebSocket it dials out...) and this object
    is the seam in between, with no socket of its own:

    - every MCP message the client writes (``tools/list``, ``tools/call``...)
      goes out through the ``send`` callback you supply, as a JSON-RPC
      ``dict``; push it down the page's stream;
    - every message the page posts back goes in through :meth:`feed`.

    It is an async context manager yielding ``(read, write)`` streams, so it
    plugs in wherever ``stdio_transport`` does::

        transport = CallbackTransport(send=push_to_page)
        async with ActureClient.connect(transport) as client:
            ...                      # elsewhere: transport.feed(message_from_page)

    The matching browser side is ``createPageTransport`` in
    ``acture-mcp-server``. If the page goes away mid-call the client's request
    simply gets no answer: give the session a request timeout (the MCP
    ``ClientSession`` takes ``read_timeout_seconds``) so it comes back as an
    error the model can read; call :meth:`close` when the stream ends to fail
    pending calls at once.
    """

    def __init__(
        self,
        send: Callable[[dict[str, Any]], Awaitable[None] | None],
    ) -> None:
        self._send = send
        self._inbox_in: Any = None
        self._closed = False

    async def feed(self, message: Mapping[str, Any]) -> None:
        """Hand the transport one JSON-RPC message the page posted back."""
        from mcp.shared.message import SessionMessage
        from mcp.types.jsonrpc import jsonrpc_message_adapter

        if self._inbox_in is None:
            raise RuntimeError('acture: CallbackTransport.feed before the transport was entered')
        if self._closed:
            return
        parsed = jsonrpc_message_adapter.validate_python(dict(message))
        await self._inbox_in.send(SessionMessage(parsed))

    async def close(self) -> None:
        """The page's stream ended: end the read side so pending calls fail."""
        self._closed = True
        if self._inbox_in is not None:
            await self._inbox_in.aclose()

    @asynccontextmanager
    async def __call__(self) -> AsyncIterator[tuple[Any, Any]]:
        import anyio
        from mcp.shared.message import SessionMessage

        inbox_in, inbox_out = anyio.create_memory_object_stream[SessionMessage](64)
        outbox_in, outbox_out = anyio.create_memory_object_stream[SessionMessage](64)
        self._inbox_in = inbox_in
        self._closed = False

        async def pump() -> None:
            async with outbox_out:
                async for item in outbox_out:
                    payload = item.message.model_dump(
                        by_alias=True, mode='json', exclude_none=True
                    )
                    out = self._send(payload)
                    if inspect.isawaitable(out):
                        await out

        async with anyio.create_task_group() as tg:
            tg.start_soon(pump)
            try:
                yield inbox_out, outbox_in
            finally:
                self._closed = True
                await outbox_in.aclose()
                await inbox_in.aclose()
                tg.cancel_scope.cancel()

    async def __aenter__(self) -> tuple[Any, Any]:
        self._cm = self()
        return await self._cm.__aenter__()

    async def __aexit__(self, *exc: Any) -> bool | None:
        return await self._cm.__aexit__(*exc)


__all__ = [
    'CallbackTransport',
    'AsyncExitStack',  # re-exported for convenience in user code
    'stdio_transport',
    'http_transport',
]
