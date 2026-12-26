"""As leituras HTTP da TV Samsung têm corpo e prazo limitados: um aparelho que não é a TV não pode
fazer o agente guardar uma resposta enorme nem ficar esperando por ela. Nada de rede."""

import asyncio
import gzip
from collections.abc import AsyncIterator, Awaitable, Callable

import httpx
import pytest

from uniover_agent.adapters import tv_samsung_volume as volume_module
from uniover_agent.adapters.tv_samsung import SamsungTvDriver
from uniover_agent.adapters.tv_samsung_volume import SamsungVolume, rendering_control_url

HOST = "192.168.0.11"
SERVICE = "urn:schemas-upnp-org:service:RenderingControl:1"
DESCRIPTION = (
    f"<root><service><serviceType>{SERVICE}</serviceType>"
    "<controlURL>/control</controlURL></service></root>"
)
SOAP = "<Envelope><CurrentVolume>12</CurrentVolume></Envelope>"
HUGE = 1024 * 1024
CHUNK = 64 * 1024


class Body(httpx.AsyncByteStream):
    """Entrega o corpo em pedaços e conta quanto foi lido."""

    def __init__(self, data: bytes, pause: float = 0.0) -> None:
        self.data = data
        self.pause = pause
        self.sent = 0

    async def __aiter__(self) -> AsyncIterator[bytes]:
        for start in range(0, len(self.data), CHUNK):
            await asyncio.sleep(self.pause)
            chunk = self.data[start : start + CHUNK]
            self.sent += len(chunk)
            yield chunk


def answering(
    body: Body, headers: dict[str, str] | None = None, seen: list[httpx.Request] | None = None
) -> httpx.MockTransport:
    def respond(request: httpx.Request) -> httpx.Response:
        if seen is not None:
            seen.append(request)
        return httpx.Response(200, stream=body, headers=headers)

    return httpx.MockTransport(respond)


def padded(document: str) -> bytes:
    return document.encode() + b" " * HUGE


Read = Callable[[httpx.MockTransport], Awaitable[object]]


async def read_description(transport: httpx.MockTransport) -> object:
    reader = SamsungVolume(HOST, transport=transport)
    return await reader._control_of(f"http://{HOST}:9197/dmr")


async def read_level(transport: httpx.MockTransport) -> object:
    return await SamsungVolume(HOST, transport=transport)._get_volume(f"http://{HOST}:9197/control")


async def read_app_list(transport: httpx.MockTransport) -> object:
    driver = SamsungTvDriver(HOST, None, "teste", rest_transport=transport)
    async with await driver._rest_client() as client:
        return await driver._probe_app(client, asyncio.Semaphore(1), "app")


async def read_app_status(transport: httpx.MockTransport) -> object:
    return await SamsungTvDriver(HOST, None, "teste", rest_transport=transport).app_status("app")


READS = [
    pytest.param(read_description, DESCRIPTION, id="description"),
    pytest.param(read_level, SOAP, id="volume"),
    pytest.param(read_app_list, '{"name": "App"}', id="app-list"),
    pytest.param(read_app_status, '{"running": true}', id="app-status"),
]


@pytest.mark.parametrize(("read", "document"), READS)
async def test_an_oversized_answer_is_dropped_before_it_is_all_read(
    read: Read, document: str
) -> None:
    body = Body(padded(document))
    assert await read(answering(body)) is None
    assert body.sent < HUGE


@pytest.mark.parametrize(("read", "document"), READS)
async def test_a_compressed_answer_is_refused_and_none_is_asked_for(
    read: Read, document: str
) -> None:
    seen: list[httpx.Request] = []
    body = Body(gzip.compress(document.encode()))
    assert await read(answering(body, {"Content-Encoding": "gzip"}, seen)) is None
    assert seen[0].headers["Accept-Encoding"] == "identity"
    assert body.sent == 0


@pytest.mark.parametrize(
    ("read", "document"), [(read_description, DESCRIPTION), (read_level, SOAP)]
)
async def test_volume_xml_with_a_dtd_is_refused(read: Read, document: str) -> None:
    body = Body(f'<!DOCTYPE x [<!ENTITY a "b">]>{document}'.encode())
    assert await read(answering(body)) is None


def test_a_description_with_a_dtd_has_no_control_url() -> None:
    assert rendering_control_url(f"<!DOCTYPE root>{DESCRIPTION}", "http://tv/") is None


@pytest.mark.parametrize(
    ("read", "document"), [(read_description, DESCRIPTION), (read_level, SOAP)]
)
async def test_a_volume_answer_that_trickles_hits_the_total_deadline(
    read: Read, document: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(volume_module, "UPNP_TOTAL_SECONDS", 0.2, raising=False)
    body = Body(document.encode() + b" " * (CHUNK * 3), pause=0.15)
    assert await read(answering(body)) is None


ACTIONS = [
    pytest.param(SamsungTvDriver.close_app, "DELETE", id="close"),
    pytest.param(SamsungTvDriver._launch_app_rest, "POST", id="launch"),
]
Act = Callable[[SamsungTvDriver, str], Awaitable[bool]]


@pytest.mark.parametrize(("act", "method"), ACTIONS)
async def test_an_app_command_never_reads_a_large_compressed_answer(act: Act, method: str) -> None:
    seen: list[httpx.Request] = []
    body = Body(gzip.compress(b" " * HUGE, compresslevel=0))
    transport = answering(body, {"Content-Encoding": "gzip"}, seen)
    assert await act(SamsungTvDriver(HOST, None, "teste", rest_transport=transport), "app") is False
    assert [request.method for request in seen] == [method]
    assert seen[0].headers["Accept-Encoding"] == "identity"
    assert body.sent == 0


@pytest.mark.parametrize(("act", "method"), ACTIONS)
async def test_an_app_command_stops_reading_an_oversized_answer(act: Act, method: str) -> None:
    body = Body(b" " * HUGE)
    driver = SamsungTvDriver(HOST, None, "teste", rest_transport=answering(body))
    assert await act(driver, "app") is False
    assert body.sent < HUGE


@pytest.mark.parametrize(("act", "method"), ACTIONS)
@pytest.mark.parametrize("answer", [b"", b"true", b'{"ok": true}', b" " * CHUNK])
async def test_an_app_command_accepts_a_normal_answer(act: Act, method: str, answer: bytes) -> None:
    driver = SamsungTvDriver(HOST, None, "teste", rest_transport=answering(Body(answer)))
    assert await act(driver, "app") is True


@pytest.mark.parametrize(("act", "method"), ACTIONS)
async def test_the_app_id_is_one_piece_of_the_address(act: Act, method: str) -> None:
    seen: list[httpx.Request] = []
    driver = SamsungTvDriver(HOST, None, "teste", rest_transport=answering(Body(b""), seen=seen))
    assert await act(driver, "org.example/a?b#c") is True
    assert seen[0].url.raw_path == b"/api/v2/applications/org.example%2Fa%3Fb%23c"
