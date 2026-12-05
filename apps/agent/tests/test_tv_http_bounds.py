"""A leitura JSON do REST da TV: corpo limitado, prazo total e identidade antes da energia."""

import gzip
import json
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest

from tests.test_tv_relocator import OLD_HOST, TV_INFO, Lan, settings_for_old_host
from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.adapters.tv_discovery import MAX_JSON_BYTES, get_json_bounded
from uniover_agent.composition.connection import build_relocator
from uniover_agent.core.tv.presence import TvProbeResult

SLOW_PAUSE_SECONDS = 1.5


class Handler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        if self.path == "/big":
            body = json.dumps({"device": {"padding": "x" * (MAX_JSON_BYTES * 2)}}).encode()
            self._send(200, body)
        elif self.path == "/slow":
            # Cabeçalho e um pedaço do corpo, e depois silêncio: cada etapa responde a tempo.
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", "1000")
            self.end_headers()
            self.wfile.write(b'{"device": ')
            self.wfile.flush()
            time.sleep(SLOW_PAUSE_SECONDS)
        elif self.path == "/bomb":
            # Pequeno comprimido, enorme depois de expandido: o servidor ignora o Accept-Encoding.
            body = gzip.compress(json.dumps({"pad": "x" * (MAX_JSON_BYTES * 400)}).encode())
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif self.path == "/error":
            self._send(500, b'{"device": {}}')
        else:
            self._send(200, b'{"device": {"type": "Samsung SmartTV"}}')

    def _send(self, status: int, body: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format: str, *args: Any) -> None:
        return


@pytest.fixture
def base_url() -> Iterator[str]:
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


async def test_a_small_json_object_is_read(base_url: str) -> None:
    assert await get_json_bounded(base_url + "/ok") == {"device": {"type": "Samsung SmartTV"}}


async def test_a_body_over_the_limit_is_refused(base_url: str) -> None:
    assert await get_json_bounded(base_url + "/big") is None
    assert await get_json_bounded(base_url + "/big", max_bytes=MAX_JSON_BYTES * 4) is not None


async def test_a_compressed_body_is_refused_before_it_expands(base_url: str) -> None:
    assert len(gzip.compress(b"x" * (MAX_JSON_BYTES * 400))) < MAX_JSON_BYTES
    assert await get_json_bounded(base_url + "/bomb", max_bytes=MAX_JSON_BYTES * 1000) is None


async def test_a_body_that_never_finishes_ends_at_the_total_time(base_url: str) -> None:
    started = time.monotonic()
    assert await get_json_bounded(base_url + "/slow", step_seconds=5.0, total_seconds=0.3) is None
    assert time.monotonic() - started < SLOW_PAUSE_SECONDS


async def test_an_error_status_is_only_refused_when_asked(base_url: str) -> None:
    assert await get_json_bounded(base_url + "/error") == {"device": {}}
    assert await get_json_bounded(base_url + "/error", require_ok=True) is None


async def probe_once(
    monkeypatch: pytest.MonkeyPatch, power: str, **known: str
) -> list[TvProbeResult | None]:
    lan = Lan()
    lan.install(monkeypatch)
    lan.rest[OLD_HOST] = {"device": {**TV_INFO["device"], "PowerState": power}}
    seen: list[TvProbeResult | None] = []
    relocator = build_relocator(
        settings_for_old_host(**known),
        FakeClock(),
        lambda: False,
        on_probe=lambda result, _epoch: seen.append(result),
    )
    assert relocator is not None
    await relocator.step()
    return seen


@pytest.mark.parametrize("power", ["off", "standby"])
async def test_the_power_state_of_a_samsung_without_a_stored_identity_is_not_trusted(
    monkeypatch: pytest.MonkeyPatch, power: str
) -> None:
    # `tv_id_hint` vem de `settings_for_old_host`: aqui se tira a identidade guardada.
    lan = Lan()
    lan.install(monkeypatch)
    lan.rest[OLD_HOST] = {"device": {**TV_INFO["device"], "PowerState": power}}
    seen: list[TvProbeResult | None] = []
    settings = settings_for_old_host().model_copy(update={"tv_id_hint": None, "tv_mac": None})
    relocator = build_relocator(
        settings, FakeClock(), lambda: False, on_probe=lambda result, _epoch: seen.append(result)
    )
    assert relocator is not None
    await relocator.step()
    assert seen == ["reachable"]


@pytest.mark.parametrize("power", ["off", "standby"])
async def test_the_power_state_of_a_samsung_with_the_stored_identity_is_reported(
    monkeypatch: pytest.MonkeyPatch, power: str
) -> None:
    assert await probe_once(monkeypatch, power) == [power]
