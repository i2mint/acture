"""``http_transport`` against a real streamable-HTTP server on a local port:
the one path the in-memory tests cannot reach, headers included.
"""

from __future__ import annotations

import anyio
import pytest
import uvicorn

from acture import ActureClient

from .conftest import _echo_handler, _echo_tools, make_acture_like_server


@pytest.mark.asyncio
@pytest.mark.parametrize('headers', [None, {'x-token': 'abc'}])
async def test_lists_and_calls_over_http_with_headers(headers) -> None:
    app = make_acture_like_server(tools=_echo_tools(), handler=_echo_handler).streamable_http_app()
    seen: list[str | None] = []

    async def spy(scope, receive, send):
        if scope['type'] == 'http':
            seen.append(dict(scope['headers']).get(b'x-token', b'').decode() or None)
        await app(scope, receive, send)

    server = uvicorn.Server(uvicorn.Config(spy, port=0, log_level='error'))
    async with anyio.create_task_group() as tg:
        tg.start_soon(server.serve)
        with anyio.fail_after(10):
            while not server.started:
                await anyio.sleep(0.01)
            port = server.servers[0].sockets[0].getsockname()[1]
            url = f'http://127.0.0.1:{port}/mcp'
            async with ActureClient.from_http(url, headers=headers) as client:
                assert await client['app.echo'](text='hi') == {'text': 'hi'}
        server.should_exit = True
    assert seen and set(seen) == {headers['x-token'] if headers else None}
