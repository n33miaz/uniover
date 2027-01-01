"""Volume que volta sozinho e digitação na TV Samsung."""

import asyncio
import base64
import json
from collections.abc import Collection
from typing import Any, cast

import httpx
import pytest
import websocket

from uniover_agent.adapters import tv_samsung_volume as volume_module
from uniover_agent.adapters import tv_samsung_volume_follow as samsung_module
from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.adapters.tv_samsung import (
    SAMSUNG_DRAWN_APP_IDS,
    VOLUME_UNKNOWN,
    SamsungTvDriver,
    TextOutcome,
)
from uniover_agent.adapters.tv_samsung_volume import SamsungVolume
from uniover_agent.adapters.tv_samsung_ws import _SamsungTvWs
from uniover_agent.core import Command, EnvelopeFactory, EnvelopeGate, ResultStatus
from uniover_agent.core.tv.handlers import tv_text_handler
from uniover_agent.core.tv.samsung_apps import SamsungTvApps
from uniover_agent.core.tv.samsung_text import WholeFieldText
from uniover_agent.core.tv.session import TvSessionManager

HOST = "192.168.0.11"
LEVEL = "<s:Envelope xmlns:s='s'><s:Body><CurrentVolume>{}</CurrentVolume></s:Body></s:Envelope>"


class Client:
    """Canal de mentira: abre na hora e anota os textos recebidos."""

    def __init__(self, outcome: TextOutcome = "sent") -> None:
        self.token: str | None = "token"
        self.outcome: TextOutcome = outcome
        self.texts: list[str] = []

    def open(self) -> object:
        return self

    def close(self) -> None: ...

    def send_key(
        self, key: str, times: int = 1, key_press_delay: float | None = None, cmd: str = "Click"
    ) -> None: ...

    def run_app(self, app_id: str, app_type: str = "DEEP_LINK", meta_tag: str = "") -> None: ...

    def app_list(self) -> list[dict[str, Any]] | None:
        return None

    def app_icon(self, icon_path: str) -> str | None:
        return None

    def icon_catalog(self, icon_paths: Collection[str]) -> None: ...

    def send_text(self, text: str) -> TextOutcome:
        self.texts.append(text)
        return self.outcome


class Tv:
    """O serviço de volume da TV, que pode subir depois, e o relógio das tentativas."""

    def __init__(self, *, up: bool) -> None:
        self.up = up
        self.level = 17
        self.up_after = float("inf")
        self.now = 1000.0
        self.asked = 0
        self.power = True
        self.slept: list[float] = []

    def respond(self, request: httpx.Request) -> httpx.Response:
        self.asked += 1
        if not (self.up or self.now >= self.up_after):
            raise httpx.ConnectTimeout(f"sem resposta de {HOST}", request=request)
        return httpx.Response(200, text=LEVEL.format(self.level))

    def volume(self) -> SamsungVolume:
        return SamsungVolume(
            HOST,
            transport=httpx.MockTransport(self.respond),
            discover=lambda _host: [],
            monotonic=lambda: self.now,
        )

    async def sleep(self, seconds: float) -> None:
        self.slept.append(seconds)
        self.now += seconds
        await asyncio.sleep(0)

    async def read_power(self, _host: str) -> bool | None:
        return self.power

    def driver(self, client: Client | None = None) -> SamsungTvDriver:
        chosen = client or Client()
        return SamsungTvDriver(
            HOST,
            "token",
            "UniOver",
            factory=lambda _host, _token, _name: chosen,
            fetch_power=self.read_power,
            volume=self.volume(),
            sleep=self.sleep,
        )


async def settled(driver: SamsungTvDriver) -> None:
    task = driver._volume_task
    if task is not None:
        await asyncio.wait_for(asyncio.shield(task), 2)


async def test_the_volume_arrives_when_the_session_reopens_by_itself() -> None:
    tv = Tv(up=True)
    driver = tv.driver()
    manager = TvSessionManager(
        FakeClock(), driver, hibernate_seconds=600, volume_reader=driver.read_volume
    )
    await manager.reopen_unattended()
    await settled(driver)
    assert manager.snapshot().volume == 17
    await manager.aclose()


async def test_the_volume_is_read_again_while_the_service_of_a_waking_tv_starts() -> None:
    tv = Tv(up=False)
    tv.up_after = tv.now + 20
    driver = tv.driver()
    levels: list[int] = []
    driver.on_volume(levels.append)
    await driver.connect()
    assert await driver.read_volume() is None
    await settled(driver)
    assert set(levels) == {17}
    asked = tv.asked
    await asyncio.sleep(0.02)
    assert tv.asked == asked  # passada a janela de uso, nada mais vai à rede
    await driver.disconnect()


async def test_a_tv_that_woke_is_asked_without_waiting_half_an_hour() -> None:
    tv = Tv(up=False)
    driver = tv.driver()
    await driver.connect()
    await settled(driver)
    assert driver._upnp.available is False
    asked = tv.asked
    # Só reabrir a sessão, sem a TV ter dormido, não volta a perguntar.
    await driver.disconnect()
    await driver.connect()
    await settled(driver)
    assert tv.asked == asked
    await driver.disconnect()
    tv.power = False
    assert await driver.read_power() is False
    tv.power, tv.up = True, True
    tv.now += 90
    levels: list[int] = []
    driver.on_volume(levels.append)
    await driver.connect()
    await settled(driver)
    assert levels == [17]
    await driver.disconnect()


async def test_a_tv_that_had_a_volume_is_never_taken_as_without_the_service() -> None:
    tv = Tv(up=True)
    reader = tv.volume()
    assert await reader.read() == 17
    tv.up = False
    for _ in range(6):
        assert await reader.read() is None
        tv.now += volume_module.RETRY_STEPS_SECONDS[-1]
    assert reader.available is None
    tv.up = True
    assert await reader.read() == 17


async def test_an_unknown_volume_leaves_one_event_without_the_address() -> None:
    tv = Tv(up=False)
    driver = tv.driver()
    events: list[tuple[str, str, str]] = []
    driver.record_with(lambda kind, severity, detail: events.append((kind, severity, detail)))
    await driver.connect()
    await settled(driver)
    for _ in range(3):
        await driver.read_volume()
    unknown = [event for event in events if event[0] == VOLUME_UNKNOWN]
    assert len(unknown) == 1
    assert "ConnectTimeout" in unknown[0][2]
    assert HOST not in unknown[0][2]
    await driver.disconnect()


async def test_the_number_follows_the_remote_of_the_tv_only_while_ours_is_in_use() -> None:
    tv = Tv(up=True)
    driver = tv.driver()
    levels: list[int] = []
    driver.on_volume(levels.append)
    await driver.connect()
    assert await driver.read_volume() == 17
    asked, since = tv.asked, tv.now
    tv.level = 25
    await settled(driver)
    assert levels[-1] == 25
    # Uma leitura a cada poucos segundos, e nenhuma depois da janela de uso.
    assert 5 <= tv.asked - asked <= (tv.now - since) / samsung_module.SAMSUNG_VOLUME_FOLLOW_SECONDS
    assert tv.now - since <= samsung_module.SAMSUNG_VOLUME_FOLLOW_WINDOW_SECONDS + 10
    asked, tv.level = tv.asked, 40
    await asyncio.sleep(0.02)
    assert tv.asked == asked
    # Qualquer tecla do nosso controle retoma o acompanhamento.
    await driver.send_key("UP")
    await settled(driver)
    assert levels[-1] == 40
    await driver.disconnect()


async def test_a_volume_key_asks_again_a_tv_that_was_given_up() -> None:
    tv = Tv(up=False)
    driver = tv.driver()
    await driver.connect()
    await settled(driver)
    assert driver._upnp.available is False
    tv.up = True
    asked = tv.asked
    await driver.send_key("VOLUME_UP")
    assert await driver.read_volume() is None
    assert tv.asked == asked  # ainda no descanso
    await settled(driver)
    tv.now += volume_module.REST_STEPS_SECONDS[0]
    await driver.send_key("UP")
    await settled(driver)
    assert tv.asked == asked  # só a tecla de volume (ou abrir o controle) pergunta
    await driver.send_key("VOLUME_UP")
    assert await driver.read_volume() == 17
    await driver.disconnect()


async def test_a_number_the_keys_do_not_move_is_not_shown(
    caplog: pytest.LogCaptureFixture,
) -> None:
    tv = Tv(up=True)
    driver = tv.driver()
    levels: list[int] = []
    driver.on_volume(levels.append)
    await driver.connect()
    assert await driver.read_volume() == 17
    with caplog.at_level("INFO", logger=volume_module.__name__):
        for _ in range(volume_module.STILL_READINGS - 1):
            await driver.send_key("VOLUME_UP")
            assert await driver.read_volume() == 17
        await driver.send_key("VOLUME_UP")
        assert await driver.read_volume() is None
        levels.clear()
        await settled(driver)
        assert levels == []
        lines = [record.getMessage() for record in caplog.records]
    assert len(lines) == 1
    assert "não acompanha as teclas" in lines[0]
    tv.level = 20
    await driver.send_key("VOLUME_UP")
    assert await driver.read_volume() == 20
    await driver.disconnect()


async def test_the_log_has_one_line_per_change_of_how_the_volume_is_read(
    caplog: pytest.LogCaptureFixture,
) -> None:
    tv = Tv(up=False)
    tv.up_after = tv.now + 20
    driver = tv.driver()
    with caplog.at_level("INFO", logger=volume_module.__name__):
        await driver.connect()
        await driver.read_volume()
        await settled(driver)
        await driver.disconnect()
        await driver.connect()
        await driver.read_volume()
        await driver.disconnect()
        lines = [record.getMessage() for record in caplog.records]
    assert len(lines) == 2
    assert "sem leitura" in lines[0]
    assert "ConnectTimeout" in lines[0]
    assert "lido pelo caminho" in lines[1]
    assert all(HOST not in line for line in lines)


async def type_on(client: Client, text: str) -> tuple[ResultStatus, str]:
    driver = Tv(up=True).driver(client)
    manager = TvSessionManager(FakeClock(), driver, hibernate_seconds=600)
    handler = tv_text_handler(manager, reconciler=WholeFieldText(manager))
    result = await handler(Command("t", "tv.text.v1", {"text": text}))
    await manager.aclose()
    return result.status, result.code


@pytest.mark.parametrize("text", ["maçã", ""])
async def test_the_whole_text_goes_to_the_tv(text: str) -> None:
    client = Client()
    assert await type_on(client, text) == (ResultStatus.OK, "")
    assert client.texts == [text]


@pytest.mark.parametrize(
    ("outcome", "code"),
    [
        ("closed", "text_field_closed"),
        ("unconfirmed", "text_unconfirmed"),
        ("refused", "unsupported"),
    ],
)
async def test_a_text_the_tv_did_not_take_is_reported(outcome: TextOutcome, code: str) -> None:
    _, reported = await type_on(Client(outcome), "oi")
    assert reported == code


class Socket:
    """O soquete da TV: entrega os avisos roteirizados e guarda o que foi enviado."""

    def __init__(self, *before: dict[str, Any], after: tuple[dict[str, Any], ...] = ()) -> None:
        self.incoming = [json.dumps(event) for event in before]
        self.after = [json.dumps(event) for event in after]
        self.sent: list[dict[str, Any]] = []

    def settimeout(self, _seconds: float | None) -> None: ...

    def send(self, payload: str) -> None:
        self.sent.append(json.loads(payload))
        if self.sent[-1]["params"].get("TypeOfRemote") == "SendInputString":
            self.incoming += self.after

    def recv(self) -> str:
        if not self.incoming:
            raise websocket.WebSocketTimeoutException
        return self.incoming.pop(0)


def channel(sock: Socket) -> _SamsungTvWs:
    client = _SamsungTvWs(HOST, token="t", port=8002, timeout=1, name="UniOver", key_press_delay=0)
    client.connection = cast(websocket.WebSocket, sock)
    return client


START = {"event": "ms.remote.imeStart", "data": "entry"}
END = {"event": "ms.remote.imeEnd"}


def test_the_text_is_sent_whole_in_base64_to_the_open_keyboard() -> None:
    sock = Socket(START)
    assert channel(sock).send_text("maçã") == "sent"
    params = sock.sent[-1]["params"]
    assert sock.sent[-1]["method"] == "ms.remote.control"
    assert params["TypeOfRemote"] == "SendInputString"
    assert base64.b64decode(params["Cmd"]).decode("utf-8") == "maçã"


def test_a_closed_keyboard_receives_nothing() -> None:
    sock = Socket(START, END)
    assert channel(sock).send_text("oi") == "closed"
    assert sock.sent == []


@pytest.mark.parametrize(
    ("after", "expected"),
    [
        ((), "unconfirmed"),
        (({"event": "ms.remote.imeUpdate", "data": "b2k="},), "sent"),
        (({"event": "ms.error", "data": {"message": "unrecognized"}},), "refused"),
    ],
)
def test_the_answer_decides_when_the_keyboard_state_is_unknown(
    after: tuple[dict[str, Any], ...], expected: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("uniover_agent.adapters.tv_samsung_ws.SAMSUNG_TEXT_ANSWER_SECONDS", 0.05)
    assert channel(Socket(after=after)).send_text("oi") == expected


def test_a_keyboard_notice_does_not_hide_the_app_list() -> None:
    listed = {
        "event": "ed.installedApp.get",
        "data": {"data": [{"appId": "1", "name": "App", "icon": "/i.png"}]},
    }
    assert [app["appId"] for app in channel(Socket(START, listed)).app_list() or []] == ["1"]


async def test_apps_without_an_icon_go_to_the_end_of_the_list() -> None:
    class Listing:
        async def app_list(self) -> list[dict[str, Any]] | None:
            return [
                {"appId": "999", "name": "Sem"},
                {"appId": "111299001912", "name": "YouTube"},
                {"appId": "998", "name": "Outro sem"},
                {"appId": "3201907018807", "name": "Netflix"},
            ]

        async def run_app(self, app_id: str) -> None: ...

    class Awake:
        async def wake(self) -> None: ...

    apps = SamsungTvApps(
        Awake(),
        Listing(),
        FakeTransport(),
        EnvelopeFactory("agent:pc", EnvelopeGate("agent:pc"), FakeClock()),
        drawn_app_ids=SAMSUNG_DRAWN_APP_IDS,
    )
    assert [app.label for app in await apps.refresh()] == ["YouTube", "Netflix", "Sem", "Outro sem"]
