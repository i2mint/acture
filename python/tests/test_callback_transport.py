"""``CallbackTransport``: the loop in Python, the registry in a page.

The "page" is simulated by a real MCP server run over memory streams; the
only link between the client and it is the ``send`` callback (loop -> page)
and ``feed`` (page -> loop), as a streamed HTTP response would be.
"""

from __future__ import annotations

import anyio
import pytest
from mcp.shared.message import SessionMessage
from mcp.types.jsonrpc import jsonrpc_message_adapter

from acture import ActureClient, ActureError, CallbackTransport

from .conftest import _echo_handler, _echo_tools, make_acture_like_server


async def _run_page(transport: CallbackTransport, task_group: anyio.abc.TaskGroup):
    """Start the simulated page; return the `send` callback that feeds it."""
    server = make_acture_like_server(tools=_echo_tools(), handler=_echo_handler)
    to_server_in, to_server_out = anyio.create_memory_object_stream[SessionMessage](64)
    from_server_in, from_server_out = anyio.create_memory_object_stream[SessionMessage](64)

    async def page_loop() -> None:
        await server.run(
            to_server_out, from_server_in, server.create_initialization_options()
        )

    async def post_back() -> None:
        async for item in from_server_out:
            # A JSON round trip, as on a real wire.
            await transport.feed(item.message.model_dump(by_alias=True, mode='json', exclude_none=True))

    task_group.start_soon(page_loop)
    task_group.start_soon(post_back)

    async def send(payload: dict) -> None:
        await to_server_in.send(SessionMessage(jsonrpc_message_adapter.validate_python(payload)))

    return send


@pytest.mark.asyncio
async def test_loop_lists_and_calls_through_callbacks() -> None:
    sent: list[dict] = []
    forward: dict = {}

    async def send(payload: dict) -> None:
        sent.append(payload)
        await forward['send'](payload)

    transport = CallbackTransport(send=send)
    async with anyio.create_task_group() as tg:
        forward['send'] = await _run_page(transport, tg)
        async with ActureClient.connect(transport) as client:
            assert sorted(client) == ['app.echo', 'app.fail', 'app.noop']
            assert await client['app.echo'](text='hi') == {'text': 'hi'}
            with pytest.raises(ActureError) as err:
                await client['app.fail']()
            assert err.value.code == 'boom'
        tg.cancel_scope.cancel()
    # What went down the page's stream is plain JSON-RPC.
    assert {m.get('method') for m in sent} >= {'initialize', 'tools/list', 'tools/call'}
    assert all(m['jsonrpc'] == '2.0' for m in sent)


@pytest.mark.asyncio
async def test_feed_before_entering_is_an_error() -> None:
    transport = CallbackTransport(send=lambda payload: None)
    with pytest.raises(RuntimeError, match='before the transport was entered'):
        await transport.feed({'jsonrpc': '2.0', 'method': 'x'})
