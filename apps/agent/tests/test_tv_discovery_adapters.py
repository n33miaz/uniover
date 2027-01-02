"""TV discovery: the real adapters, only against this PC."""

import asyncio
import json
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest

from uniover_agent.adapters import arp as arp_module
from uniover_agent.adapters.arp import parse_arp_table
from uniover_agent.adapters.tv_discovery import (
    PortState,
    http_json,
    tcp_open,
    tcp_probe,
)

from .support_tv_discovery import SAMSUNG_INFO

# --- adaptadores reais, só contra o próprio PC ----------------------------------------------


@pytest.fixture
def local_server() -> Iterator[int]:
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            body = b"nao e json" if self.path == "/quebrado" else json.dumps(SAMSUNG_INFO).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args: Any) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield server.server_address[1]
    server.shutdown()
    server.server_close()


async def test_tcp_open_tells_an_open_port_from_a_closed_one(local_server: int) -> None:
    assert await tcp_open("127.0.0.1", local_server)
    assert not await tcp_open("127.0.0.1", 1, wait=0.5)


async def test_tcp_probe_tells_open_from_refused_from_silence(
    local_server: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert await tcp_probe("127.0.0.1", local_server) is PortState.OPEN

    async def refused(host: str, port: int) -> None:
        raise ConnectionRefusedError

    monkeypatch.setattr(asyncio, "open_connection", refused)
    assert await tcp_probe("192.168.0.50", 6466) is PortState.REFUSED

    async def no_route(host: str, port: int) -> None:
        raise OSError("sem rota para o destino")

    monkeypatch.setattr(asyncio, "open_connection", no_route)
    assert await tcp_probe("192.168.0.50", 6466) is PortState.SILENT

    async def never(host: str, port: int) -> None:
        await asyncio.sleep(30)

    monkeypatch.setattr(asyncio, "open_connection", never)
    assert await tcp_probe("192.168.0.50", 6466, wait=0.01) is PortState.SILENT


async def test_http_json_reads_objects_and_swallows_failures(local_server: int) -> None:
    base = f"http://127.0.0.1:{local_server}"
    assert await http_json(f"{base}/api/v2/") == SAMSUNG_INFO
    assert await http_json(f"{base}/quebrado") is None
    assert await http_json("http://127.0.0.1:1/api/v2/") is None


@pytest.mark.parametrize(
    ("output", "expected"),
    [
        (
            "Interface: 192.168.0.5\n  192.168.0.40  aa-bb-cc-00-00-09  dynamic\n",
            "AA:BB:CC:00:00:09",
        ),
        ("  224.0.0.22  01-00-5e-00-00-16  static\n  192.168.0.40  ff-ff-ff-ff-ff-ff\n", None),
        ("Nenhuma entrada ARP encontrada.\n", None),
    ],
)
async def test_arp_mac_reads_the_table_and_skips_broadcast(
    monkeypatch: pytest.MonkeyPatch, output: str, expected: str | None
) -> None:
    async def fake_table() -> dict[str, list[str]]:
        return parse_arp_table(output)

    monkeypatch.setattr(arp_module, "arp_table", fake_table)
    assert await arp_module.arp_mac("192.168.0.40") == expected
