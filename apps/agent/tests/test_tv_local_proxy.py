"""Calls to the TV stay on the local network: a proxy of the system never reaches it."""

import asyncio
from collections.abc import AsyncIterator

import pytest
import websocket
from websocket._url import get_proxy_info

from uniover_agent.adapters.tv_discovery import get_json_bounded
from uniover_agent.adapters.tv_roku import roku_call
from uniover_agent.adapters.tv_samsung import SamsungTvDriver
from uniover_agent.adapters.tv_samsung_ws import _SamsungTvWs

# Nothing listens on the discard port: a call that goes through the proxy fails.
DEAD_PROXY = "http://127.0.0.1:9"
BODY = b'{"ok": true}'


@pytest.fixture(autouse=True)
def proxy(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"):
        monkeypatch.setenv(name, DEAD_PROXY)
        monkeypatch.setenv(name.lower(), DEAD_PROXY)
    monkeypatch.delenv("NO_PROXY", raising=False)
    monkeypatch.delenv("no_proxy", raising=False)


@pytest.fixture
async def tv_url() -> AsyncIterator[str]:
    async def answer(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        await reader.readuntil(b"\r\n\r\n")
        head = f"HTTP/1.1 200 OK\r\nContent-Length: {len(BODY)}\r\nConnection: close\r\n\r\n"
        writer.write(head.encode() + BODY)
        await writer.drain()
        writer.close()

    server = await asyncio.start_server(answer, "127.0.0.1", 0)
    async with server:
        yield f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}/"


async def test_the_discovery_read_ignores_the_system_proxy(tv_url: str) -> None:
    assert await get_json_bounded(tv_url) == {"ok": True}


async def test_the_roku_call_ignores_the_system_proxy(tv_url: str) -> None:
    assert await roku_call(tv_url) == (200, BODY)


async def test_the_samsung_rest_client_ignores_the_system_proxy(tv_url: str) -> None:
    async with await SamsungTvDriver("127.0.0.1", None, "teste")._rest_client() as client:
        assert (await client.get(tv_url)).content == BODY


def test_the_samsung_websocket_ignores_the_system_proxy(monkeypatch: pytest.MonkeyPatch) -> None:
    excluded: list[list[str] | None] = []

    def refuse(url: str, *args: object, **options: object) -> None:
        excluded.append(options.get("http_no_proxy"))  # type: ignore[arg-type]
        raise ConnectionRefusedError

    monkeypatch.setattr(websocket, "create_connection", refuse)
    with pytest.raises(ConnectionRefusedError):
        _SamsungTvWs("192.168.0.11", port=8001, name="teste").open()
    assert get_proxy_info("192.168.0.11", False, no_proxy=excluded[0])[0] is None
