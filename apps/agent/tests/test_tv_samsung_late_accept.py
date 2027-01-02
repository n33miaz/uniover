"""O "Permitir" aceito com calma na TV Samsung: o controle volta sozinho, sem reinstalar.

Nenhum teste abre o cofre real do Windows nem fala com a rede ou com uma TV.
"""

import asyncio
import threading
from typing import Any

import pytest
import websocket

from uniover_agent.adapters import tv_samsung, tv_samsung_channel
from uniover_agent.adapters.fakes import FakeClock, FakeSecretStore, FakeTransport
from uniover_agent.adapters.tv_samsung import (
    SAMSUNG_CLIENT_NAME,
    SamsungAwaitingPermission,
    SamsungTvDriver,
)
from uniover_agent.adapters.tv_samsung_pairing import SamsungPairingError
from uniover_agent.adapters.tv_samsung_ws import _SamsungTvWs
from uniover_agent.composition import tv as tv_module
from uniover_agent.composition.samsung_tokens import samsung_token_name
from uniover_agent.composition.tv import TvSetup, build_tv, samsung_permission_key, tv_pair
from uniover_agent.config import Settings
from uniover_agent.core import EnvelopeFactory, EnvelopeGate, TvSessionManager
from uniover_agent.core.tv.session import TvSessionError
from uniover_agent.ports import TvPermissionNeeded, TvUnreachable

from .support import AGENT_ID
from .support_tv_samsung import FakeSamsungClient, power_on

HOST = "192.168.0.11"
CONNECTED = '{"event": "ms.channel.connect", "data": {"token": "novo"}}'


class SlowSocket:
    """A TV mostra o aviso e só responde ao canal depois de `accept`."""

    def __init__(self) -> None:
        self.accept = threading.Event()
        self.timeout = 0.02
        self.closed = False

    def settimeout(self, seconds: float) -> None:
        self.timeout = seconds

    def recv(self) -> str:
        if not self.accept.wait(self.timeout):
            raise websocket.WebSocketTimeoutException
        return CONNECTED

    def close(self, *_args: Any, **_kwargs: Any) -> None:
        self.closed = True


class Tv:
    """Conta as conexões: cada uma a mais faria o aviso aparecer de novo na tela."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.sockets: list[SlowSocket] = []
        self.granted = False

        def connect(*_args: Any, **_kwargs: Any) -> SlowSocket:
            socket = SlowSocket()
            if self.granted:
                socket.accept.set()
            self.sockets.append(socket)
            return socket

        monkeypatch.setattr(websocket, "create_connection", connect)
        monkeypatch.setattr(tv_samsung_channel, "SAMSUNG_PERMISSION_SLICE_SECONDS", 0.02)

    def accept(self) -> None:
        self.granted = True
        self.sockets[-1].accept.set()


async def until(condition: Any) -> None:
    async with asyncio.timeout(5):
        while not condition():  # noqa: ASYNC110 - a condição vem de outra thread
            await asyncio.sleep(0.01)


def driver_for(saved: list[str], power: Any = power_on) -> SamsungTvDriver:
    return SamsungTvDriver(
        HOST, "velho", SAMSUNG_CLIENT_NAME, fetch_power=power, save_token=saved.append
    )


async def test_an_accept_after_the_short_wait_brings_the_remote_back(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tv = Tv(monkeypatch)
    saved: list[str] = []
    driver = driver_for(saved)
    changes: list[bool] = []
    driver.on_permission(changes.append)
    with pytest.raises(TvPermissionNeeded):
        await driver.connect()
    assert not tv.sockets[0].closed  # o aviso segue na tela: a conexão dele também
    tv.accept()
    await until(lambda: saved == ["novo"])
    await until(lambda: changes == [False])
    assert not driver.permission_needed
    await driver.connect()
    assert driver.connected
    assert len(tv.sockets) == 1  # the accepted connection is the session: no second opening
    assert not tv.sockets[0].closed
    assert tv.sockets[0].timeout == tv_samsung.SAMSUNG_TIMEOUT_SECONDS
    await driver.disconnect()
    assert tv.sockets[0].closed


async def test_a_pending_answer_is_not_a_refusal_and_opens_nothing_else(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level("INFO", logger=tv_samsung.__name__)
    tv = Tv(monkeypatch)
    driver = driver_for([])
    for _ in range(3):
        with pytest.raises(TvPermissionNeeded):
            await driver.connect()
    assert not driver.permission_needed
    assert not driver.permission_granted
    assert len(tv.sockets) == 1
    assert "motivo pending" in caplog.text
    await driver.aclose()
    # The wait ended with no accept: only a phone on the waiting screen asks again.
    assert driver.permission_needed
    with pytest.raises(TvPermissionNeeded):
        await driver.connect()
    assert "motivo marked:timeout" in caplog.text
    assert HOST not in caplog.text
    assert "velho" not in caplog.text
    assert len(tv.sockets) == 1


async def test_an_accepted_connection_nobody_used_is_not_kept_for_later(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = 0.0
    tv = Tv(monkeypatch)
    saved: list[str] = []
    driver = SamsungTvDriver(
        HOST,
        "velho",
        SAMSUNG_CLIENT_NAME,
        fetch_power=power_on,
        save_token=saved.append,
        monotonic=lambda: now,
    )
    with pytest.raises(TvPermissionNeeded):
        await driver.connect()
    tv.accept()
    await until(lambda: saved == ["novo"])
    now = tv_samsung.SAMSUNG_ACCEPTED_KEEP_SECONDS + 1
    await driver.connect()
    assert driver.connected
    assert tv.sockets[0].closed
    assert len(tv.sockets) == 2
    await driver.disconnect()


async def test_closing_the_driver_closes_an_accepted_connection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tv = Tv(monkeypatch)
    saved: list[str] = []
    driver = driver_for(saved)
    with pytest.raises(TvPermissionNeeded):
        await driver.connect()
    tv.accept()
    await until(lambda: saved == ["novo"])
    await driver.aclose()
    assert tv.sockets[0].closed
    assert not driver.permission_needed


async def test_nobody_accepting_shows_the_prompt_only_once(monkeypatch: pytest.MonkeyPatch) -> None:
    tv = Tv(monkeypatch)
    driver = driver_for([])
    with pytest.raises(TvPermissionNeeded):
        await driver.connect()
    await driver.aclose()
    assert tv.sockets[0].closed
    # Depois disso a TV não é mais tocada: só o celular na tela de espera pede de novo.
    with pytest.raises(TvPermissionNeeded):
        await driver.connect()
    assert len(tv.sockets) == 1


async def test_a_tv_in_standby_is_not_a_missing_permission(monkeypatch: pytest.MonkeyPatch) -> None:
    tv = Tv(monkeypatch)

    async def standby(_host: str) -> bool | None:
        return False

    driver = driver_for([], standby)
    with pytest.raises(TvUnreachable):
        await driver.connect()
    assert not driver.permission_needed
    assert tv.sockets[0].closed


async def test_the_session_reopens_by_itself_after_the_grant() -> None:
    client = FakeSamsungClient()
    driver = SamsungTvDriver(
        HOST,
        "velho",
        SAMSUNG_CLIENT_NAME,
        factory=lambda *_args: client,
        fetch_power=power_on,
        permission_needed=True,
    )
    manager = TvSessionManager(FakeClock(), driver)
    with pytest.raises(TvSessionError):
        await manager.wake()
    assert manager.snapshot().connection == "disconnected"
    driver._set_permission_needed(False)
    await manager.permission_granted()
    assert manager.snapshot().connection == "hot"


def test_giving_up_wakes_the_thread_that_waits_for_the_tv(monkeypatch: pytest.MonkeyPatch) -> None:
    tv = Tv(monkeypatch)
    client = _SamsungTvWs(HOST, token=None, port=8002, timeout=1, name="UniOver")
    client.keep_pending = True
    with pytest.raises(SamsungAwaitingPermission):
        client.open()
    waiting = threading.Thread(target=lambda: _swallow(client), daemon=True)
    waiting.start()
    client.close()
    waiting.join(2)
    assert not waiting.is_alive()
    assert tv.sockets[0].closed


def _swallow(client: _SamsungTvWs) -> None:
    try:
        client.resume(60)
    except SamsungAwaitingPermission:
        return


# --- o pedido da instalação continua quando o agente parte --------------------------------------


def settings() -> Settings:
    return Settings(tv_kind="samsung", tv_host=HOST, tv_name="sala")


def service(store: FakeSecretStore) -> TvSetup:
    clock = FakeClock()
    transport = FakeTransport()
    transport._connected = True
    setup = build_tv(
        settings(),
        clock,
        transport,
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
        store,
    )
    assert setup is not None
    return setup


async def test_tv_pair_for_samsung_never_contacts_the_tv(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    asked = 0

    async def pair(*_args: Any, **_kw: Any) -> str:
        nonlocal asked
        asked += 1
        return "novo"

    monkeypatch.setattr(tv_module, "pair_samsung_tv", pair)
    store = FakeSecretStore()
    assert await tv_pair(settings(), None, None, None, store, if_needed=True) == 0
    assert await tv_pair(settings(), None, None, None, store, code_on_phone=True) == 9
    assert asked == 0
    assert store.get(samsung_permission_key("sala")) == "needed"
    assert store.get(samsung_token_name("sala")) is None
    assert "celular" in capsys.readouterr().out


async def test_a_leftover_unanswered_mark_never_asks_the_tv(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    asked = 0

    async def pair(*_args: Any, **_kw: Any) -> str:
        nonlocal asked
        asked += 1
        raise SamsungPairingError("ninguém aceitou")

    async def available(_self: SamsungTvDriver) -> None:
        return None

    monkeypatch.setattr(tv_module, "pair_samsung_tv", pair)
    monkeypatch.setattr(SamsungTvDriver, "unavailable", available)
    store = FakeSecretStore()
    store.set(samsung_permission_key("sala"), "unanswered")
    for _ in range(3):
        setup = service(store)
        for step in (*setup.after_hello, *setup.after_hello):
            await step()
        await asyncio.sleep(0.02)
        for close in setup.closers:
            await close()
    assert asked == 0
    assert store.get(samsung_permission_key("sala")) == "unanswered"


async def test_if_needed_does_not_touch_the_tv_that_forgot_the_token(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    asked = 0

    async def pair(*_args: Any, **_kw: Any) -> str:
        nonlocal asked
        asked += 1
        return "novo"

    monkeypatch.setattr(tv_module, "pair_samsung_tv", pair)
    store = FakeSecretStore()
    store.set(samsung_token_name("sala"), "velho")
    store.set(samsung_permission_key("sala"), "needed")
    assert await tv_pair(settings(), None, None, None, store, if_needed=True) == 0
    assert asked == 0
    assert store.get(samsung_token_name("sala")) == "velho"
    assert store.get(samsung_permission_key("sala")) == "needed"
