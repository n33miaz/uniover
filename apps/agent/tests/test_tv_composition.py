"""Composição do agente com a TV: capacidades, estado publicado e comandos de ponta a ponta.

O controle da TV é o dublê (`FakeTvRemote`); a API é o servidor WebSocket falso de loopback.
"""

import asyncio
import json
import logging
import threading
from collections.abc import Awaitable, Callable
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from websockets.asyncio.server import ServerConnection

from uniover_agent.adapters import tv_locate, wol
from uniover_agent.adapters.cloud_link_thread import CLOUD_LINK_THREAD_NAME
from uniover_agent.adapters.fakes import FakeClock, FakeSecretStore, FakeTransport, FakeTvRemote
from uniover_agent.adapters.tv_pairing import is_paired
from uniover_agent.composition import connection as connection_module
from uniover_agent.composition import tv as tv_module
from uniover_agent.composition.connection import build_handler, run
from uniover_agent.composition.pc import build_pc
from uniover_agent.composition.system import EXIT_CREDENTIAL_REJECTED, silence_noisy_loggers
from uniover_agent.composition.tv import (
    TvSetup,
    build_tv,
)
from uniover_agent.composition.tv_lane import TV_LANE_THREAD_NAME
from uniover_agent.config import Settings, tv_cert_dir
from uniover_agent.core import (
    Command,
    CommandResult,
    EnvelopeFactory,
    EnvelopeGate,
    ResultStatus,
    TvSessionError,
    TvState,
)
from uniover_agent.ports import TextFieldStatus, TvNotPaired, TvUnreachable

from .support import (
    AGENT_ID,
    ANDROID_KEYS,
    TOKEN,
    UNLISTED_KEYS,
    FakeApi,
    FakeAudio,
    dump,
    envelope,
    read_until,
)
from .support_pc_composition import FakeInput, FakeLauncher, FakePower
from .support_pc_direct import FakePeer
from .support_tv import write_certificate

TV_HOST = "192.168.0.4"


def pair_fake_tv(
    monkeypatch: pytest.MonkeyPatch, remote: FakeTvRemote
) -> tuple[list[tuple[Any, ...]], list[dict[str, Any]]]:
    """Grava um par de certificado de teste e troca o adaptador real pelo dublê."""
    write_certificate(tv_cert_dir("tv"), "UniOver")
    built: list[tuple[Any, ...]] = []
    options: list[dict[str, Any]] = []

    def fake_adapter(*args: Any, **kwargs: Any) -> FakeTvRemote:
        built.append(args)
        options.append(kwargs)
        return remote

    monkeypatch.setattr(tv_module, "AndroidTvRemoteV2", fake_adapter)
    return built, options


def make_tv(settings: Settings) -> TvSetup | None:
    clock = FakeClock()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
    return build_tv(settings, clock, FakeTransport(), envelopes)


def test_no_tv_host_means_no_tv() -> None:
    assert make_tv(Settings()) is None


def test_host_without_certificate_is_declared_not_paired_and_tells_how_to_pair(
    caplog: pytest.LogCaptureFixture,
) -> None:
    with caplog.at_level(logging.WARNING):
        setup = make_tv(Settings(tv_host=TV_HOST))
    assert "tv-pair" in caplog.text
    assert setup is not None
    assert setup.manager.snapshot().connection == "not_paired"
    assert "tv.remote" in setup.capabilities
    assert "tv.pair.v1" in setup.capabilities
    assert "tv.pair.v1" in setup.handlers


async def test_a_tv_never_paired_is_paired_from_the_phone_without_a_restart(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    built: list[FakeTvRemote] = []

    class Remote(FakeTvRemote):
        async def connect(self) -> None:
            if not is_paired(tv_cert_dir("tv")):
                raise TvNotPaired("par certificado/chave da TV ausente")
            await super().connect()

        def forget_client(self) -> None:
            return None

    def fake_adapter(*_args: Any, **_kwargs: Any) -> FakeTvRemote:
        built.append(Remote())
        return built[-1]

    async def fake_pair(
        _host: str,
        name: str,
        cert_dir: Path,
        ask_code: Callable[[], Awaitable[str]],
        **_guard: Any,
    ) -> None:
        assert await ask_code() == "A1B2C3"
        write_certificate(cert_dir, name)

    async def answers() -> bool:
        return True

    monkeypatch.setattr(tv_module, "AndroidTvRemoteV2", fake_adapter)
    monkeypatch.setattr(tv_module, "pair_tv", fake_pair)
    monkeypatch.setattr(tv_module, "build_liveness", lambda *_args: answers)
    setup = make_tv(Settings(tv_host=TV_HOST))
    assert setup is not None
    # Abrir o controle antes de parear só confirma o que falta.
    with pytest.raises(TvSessionError):
        await setup.manager.wake()
    assert setup.manager.snapshot().connection == "not_paired"

    await setup.handlers["tv.permission.lease.v1"](
        Command("l-1", "tv.permission.lease.v1", {"leaseId": "tela", "seconds": 30})
    )
    pair = setup.handlers["tv.pair.v1"]
    assert (await pair(Command("c-1", "tv.pair.v1", {}))).status is ResultStatus.OK
    done = await pair(Command("c-2", "tv.pair.v1", {"code": "A1B2C3"}))
    assert done.status is ResultStatus.OK
    for _ in range(200):
        if setup.manager.snapshot().connection == "hot":
            break
        await asyncio.sleep(0.01)
    assert setup.manager.snapshot().connection == "hot"
    for close in setup.closers:
        await close()


def test_host_with_certificate_builds_the_session(monkeypatch: pytest.MonkeyPatch) -> None:
    remote = FakeTvRemote()
    built, _options = pair_fake_tv(monkeypatch, remote)
    setup = make_tv(Settings(tv_host=TV_HOST, tv_client_name="Casa"))
    assert setup is not None
    assert built == [(TV_HOST, "Casa", tv_cert_dir("tv"))]
    assert setup.manager.snapshot().connection == "hibernating"
    assert setup.capabilities == [
        "tv.remote",
        "tv.kind.android",
        *ANDROID_KEYS[:4],
        "tv.permission.lease.v1",
        *ANDROID_KEYS[4:],
    ]
    assert set(setup.handlers) == {
        "tv.key.v1",
        "tv.key.v2",
        "tv.key.v3",
        "tv.power.off.v1",
        "tv.power.on.v1",
        "tv.text.v1",
        "tv.wake.v1",
        "tv.app.launch.v1",
        "tv.discover.v1",
        "tv.select.v1",
        "tv.pair.v1",
        "tv.permission.lease.v1",
    }
    assert "tv.pair.v1" in setup.background_commands
    # o resumo dos tempos das teclas, o relógio do laço e a validade da tela de espera,
    # and the one of the other known TVs
    assert len(setup.background) == 4
    assert setup.after_hello == []


async def test_android_wake_on_lan_uses_the_saved_mac(monkeypatch: pytest.MonkeyPatch) -> None:
    remote = FakeTvRemote()
    pair_fake_tv(monkeypatch, remote)
    sent: list[tuple[str, str]] = []
    monkeypatch.setattr(wol, "_send", lambda mac, host: sent.append((mac, host)))
    setup = make_tv(Settings(tv_host=TV_HOST, tv_mac="AA:BB:CC:00:00:09"))
    assert setup is not None
    wake_on_lan = setup.manager._wake_on_lan
    assert wake_on_lan is not None
    assert await wake_on_lan() is True
    assert sent == [("AA:BB:CC:00:00:09", TV_HOST)]


async def test_android_wake_on_lan_without_a_mac_does_not_send_a_packet(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    remote = FakeTvRemote()
    pair_fake_tv(monkeypatch, remote)
    sent: list[tuple[str, str]] = []
    monkeypatch.setattr(wol, "_send", lambda mac, host: sent.append((mac, host)))
    setup = make_tv(Settings(tv_host=TV_HOST))
    assert setup is not None
    wake_on_lan = setup.manager._wake_on_lan
    assert wake_on_lan is not None
    assert await wake_on_lan() is False
    assert sent == []


async def test_the_composed_pairing_asks_the_tv_for_a_code_and_reopens_the_session(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    remote = FakeTvRemote()
    pair_fake_tv(monkeypatch, remote)
    paired_with: list[tuple[str, str, Path]] = []

    async def fake_pair_tv(
        host: str,
        client_name: str,
        cert_dir: Path,
        ask_code: Callable[[], Awaitable[str]],
        **_guard: Any,
    ) -> None:
        paired_with.append((host, client_name, cert_dir))
        assert await ask_code() == "A1B2C3"

    monkeypatch.setattr(tv_module, "pair_tv", fake_pair_tv)
    setup = make_tv(Settings(tv_host=TV_HOST, tv_client_name="Casa"))
    assert setup is not None
    await setup.handlers["tv.permission.lease.v1"](
        Command("l-1", "tv.permission.lease.v1", {"leaseId": "tela", "seconds": 30})
    )
    handler = setup.handlers["tv.pair.v1"]
    shown = await handler(Command("1", "tv.pair.v1", {}))
    assert shown.status is ResultStatus.OK
    assert remote.connects == 0  # pedir o código nunca abre a sessão nem envia tecla
    done = await handler(Command("2", "tv.pair.v1", {"code": "A1B2C3"}))
    assert done.status is ResultStatus.OK
    assert paired_with == [(TV_HOST, "Casa", tv_cert_dir("tv"))]
    # A resposta sai assim que o par é aceito; a sessão reabre logo depois, sem tecla.
    for _ in range(50):
        if setup.manager.snapshot().connection == "hot":
            break
        await asyncio.sleep(0.01)
    assert remote.forgotten == 1
    assert remote.keys == []
    assert setup.manager.snapshot().connection == "hot"


def test_text_ime_options_are_passed_to_the_android_adapter(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    remote = FakeTvRemote()
    _built, options = pair_fake_tv(monkeypatch, remote)
    setup = make_tv(
        Settings(
            tv_host=TV_HOST,
            tv_text_cursor="field_end",
            tv_text_trace=True,
            tv_text_counters="echo",
        )
    )
    assert setup is not None
    assert options[0]["text_cursor"] == "field_end"
    assert "text_debug_values" not in options[0]
    assert options[0]["text_trace"] is True
    assert options[0]["text_counters"] == "echo"


@pytest.mark.parametrize("mac_on_first_connect", [True, False])
async def test_android_learns_mac_on_the_first_authenticated_session_or_after_hibernation(
    monkeypatch: pytest.MonkeyPatch,
    isolated_env: Path,
    mac_on_first_connect: bool,
) -> None:
    write_certificate(tv_cert_dir("tv"), "UniOver")
    checks = 0

    async def arp_mac(host: str) -> str | None:
        nonlocal checks
        assert host == TV_HOST
        checks += 1
        return "AA:BB:CC:00:00:09" if mac_on_first_connect or checks == 2 else None

    async def open_port(host: str, port: int, wait: float) -> bool:
        assert (host, port) == (TV_HOST, 6466)
        return True

    class CallbackRemote(FakeTvRemote):
        def __init__(self, on_connected: Any) -> None:
            super().__init__()
            self._callback = on_connected

        async def connect(self) -> None:
            await super().connect()
            await self._callback()

    remotes: list[CallbackRemote] = []

    def fake_adapter(*args: Any, **kwargs: Any) -> CallbackRemote:
        remote = CallbackRemote(kwargs["on_connected"])
        remotes.append(remote)
        return remote

    monkeypatch.setattr(tv_module, "AndroidTvRemoteV2", fake_adapter)
    monkeypatch.setattr(tv_module, "arp_mac", arp_mac)
    monkeypatch.setattr(tv_locate, "tcp_open", open_port)
    clock = FakeClock()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
    setup = build_tv(
        Settings(tv_host=TV_HOST, tv_hibernate_seconds=1),
        clock,
        FakeTransport(),
        envelopes,
    )
    assert setup is not None
    await setup.manager.wake()
    if not mac_on_first_connect:
        assert setup.known.mac is None
        clock.advance(1)
        assert await setup.manager.hibernate_if_idle()
        await setup.manager.wake()
    assert setup.known.mac == "AA:BB:CC:00:00:09"
    assert checks == (1 if mac_on_first_connect else 2)
    assert remotes[0].sent == []
    saved = await asyncio.to_thread(isolated_env.read_text, encoding="utf-8")
    assert saved.count("tv_mac") == 1
    await setup.manager.aclose()


@pytest.mark.parametrize("message_type", ["tv.key.v1", "tv.key.v2"])
async def test_the_composed_key_handler_accepts_power_and_blocks_nothing(
    monkeypatch: pytest.MonkeyPatch, message_type: str
) -> None:
    remote = FakeTvRemote()
    pair_fake_tv(monkeypatch, remote)
    setup = make_tv(Settings(tv_host=TV_HOST))
    assert setup is not None
    handler = build_handler(FakeClock(), setup)
    result = await handler(Command("1", message_type, {"key": "POWER"}))
    assert result.status is ResultStatus.OK
    assert remote.sent == [("POWER", "SHORT")]
    # Nenhuma tecla vem recusada de fábrica: o mecanismo de bloqueio existe, mas a lista é vazia.
    for key in ("HOME", "MUTE", "VOLUME_DOWN"):
        result = await handler(Command("2", message_type, {"key": key}))
        assert result.status is ResultStatus.OK
    assert [key for key, _ in remote.sent] == ["POWER", "HOME", "MUTE", "VOLUME_DOWN"]


async def test_typing_by_keys_is_on_unless_the_settings_turn_it_off(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    remote = FakeTvRemote()
    pair_fake_tv(monkeypatch, remote)
    with caplog.at_level(logging.INFO):
        default = make_tv(Settings(tv_host=TV_HOST))
    assert default is not None
    assert default.text is not None
    assert default.text.keys_enabled is True
    assert "teclas do controle remoto ligadas" in caplog.text
    await default.handlers["tv.text.v1"](Command("1", "tv.text.v1", {"text": "mat"}))
    assert (remote.keys, remote.texts) == (["TYPE_M", "TYPE_A", "TYPE_T"], [])

    remote.keys.clear()
    remote.texts.clear()
    with caplog.at_level(logging.INFO):
        wired = make_tv(Settings(tv_host=TV_HOST, tv_text_by_keys=False))
    assert wired is not None
    assert wired.text is not None
    assert wired.text.keys_enabled is False
    assert "desligadas" in caplog.text
    await wired.handlers["tv.text.v1"](Command("2", "tv.text.v1", {"text": "mat"}))
    assert (remote.keys, remote.texts) == ([], ["mat"])


async def test_the_text_field_the_tv_reports_reaches_the_composed_typing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    remote = FakeTvRemote()
    pair_fake_tv(monkeypatch, remote)
    setup = make_tv(Settings(tv_host=TV_HOST))
    assert setup is not None
    remote.push_text_field(TextFieldStatus("abc", 3, 3, "Buscar", 1))
    await setup.handlers["tv.text.v1"](Command("1", "tv.text.v1", {"text": "abcd"}))
    assert (remote.keys, remote.texts) == (["TYPE_D"], [])


async def test_the_composed_typing_forgets_the_field_when_the_session_goes_to_sleep(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    remote = FakeTvRemote()
    pair_fake_tv(monkeypatch, remote)
    clock = FakeClock()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
    setup = build_tv(
        Settings(tv_host=TV_HOST, tv_hibernate_seconds=1), clock, FakeTransport(), envelopes
    )
    assert setup is not None
    await setup.manager.wake()
    remote.push_text_field(TextFieldStatus("abc", 3, 3, "Buscar", 1))
    clock.advance(60)
    assert await setup.manager.hibernate_if_idle()
    # Estado de antes de a sessão dormir não vale: volta a pausa de antes, que nunca apaga às cegas.
    await setup.handlers["tv.text.v1"](Command("1", "tv.text.v1", {"text": "xyz"}))
    assert (remote.keys, remote.texts) == (["TYPE_X", "TYPE_Y", "TYPE_Z"], [])
    await setup.manager.aclose()


@pytest.mark.parametrize("fresh", [True, False])
async def test_only_a_fresh_field_report_during_opening_limits_the_resumed_erase(
    monkeypatch: pytest.MonkeyPatch,
    fresh: bool,
) -> None:
    class DropOnKey(FakeTvRemote):
        fail: str | None = None

        async def send_key(
            self,
            key: str,
            direction: str = "SHORT",
            *,
            before_send: Callable[[], None] | None = None,
        ) -> None:
            if key == self.fail:
                raise TvUnreachable("controle indisponível")
            await super().send_key(key, direction, before_send=before_send)

    remote = DropOnKey()
    pair_fake_tv(monkeypatch, remote)
    setup = make_tv(Settings(tv_host=TV_HOST))
    assert setup is not None and setup.text is not None
    await setup.manager.wake()
    remote.push_text_field(TextFieldStatus("x" * 202, 202, 202, "Buscar", 1, 10))
    try:
        remote.fail = "TYPE_Y"
        with pytest.raises(TvSessionError):
            await setup.text.set_text("x" * 201 + "y")
        remote.fail = None
        with pytest.raises(TvSessionError, match="grande demais"):
            await setup.text.set_text("xyz")
        await remote.disconnect()
        remote.on_connect = lambda: remote.push_text_field(
            TextFieldStatus("xx", 2, 2, "Buscar", 1, 11 if fresh else 10)
        )
        remote.keys.clear()

        if fresh:
            await setup.text.set_text("xyz")
            assert remote.keys == ["DEL", "DEL", "TYPE_X", "TYPE_Y", "TYPE_Z"]
        else:
            with pytest.raises(TvSessionError) as caught:
                await setup.text.set_text("xyz")
            assert caught.value.code == "text_resync_abandoned"
            assert remote.keys == []
            with pytest.raises(TvSessionError, match="grande demais"):
                await setup.text.set_text("xyz")
            assert remote.keys == ["DEL"] * 200
    finally:
        await setup.manager.aclose()


async def test_a_reset_ime_counter_after_the_session_ends_still_limits_the_resumed_erase(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Fim de sessão com a limpeza interrompida e contador de IME reiniciado na conexão nova.

    O limiar da limpeza é capturado antes da reconexão, preso à conexão antiga: o relato da nova,
    com contador menor, ainda é fresco e limita a retomada (sem reenviar a faixa inteira de `DEL`).
    """
    remote = FakeTvRemote()
    pair_fake_tv(monkeypatch, remote)
    setup = make_tv(Settings(tv_host=TV_HOST))
    assert setup is not None and setup.text is not None
    await setup.manager.wake()
    remote.push_text_field(TextFieldStatus("x" * 202, 202, 202, "Buscar", 1, 10))
    original = remote.send_key

    async def drop_on_y(
        key: str, direction: str = "SHORT", *, before_send: Callable[[], None] | None = None
    ) -> None:
        if key == "TYPE_Y":
            raise TvUnreachable("controle indisponível")
        await original(key, direction, before_send=before_send)

    try:
        monkeypatch.setattr(remote, "send_key", drop_on_y)
        with pytest.raises(TvSessionError):
            await setup.text.set_text("x" * 201 + "y")
        monkeypatch.setattr(remote, "send_key", original)
        with pytest.raises(TvSessionError, match="grande demais"):
            await setup.text.set_text("xyz")
        await remote.disconnect()
        remote.on_connect = lambda: remote.push_text_field(
            TextFieldStatus("xx", 2, 2, "Buscar", 1, 3)  # contador reiniciado, menor que 10
        )
        remote.keys.clear()
        await setup.text.set_text("xyz")
        assert remote.keys == ["DEL", "DEL", "TYPE_X", "TYPE_Y", "TYPE_Z"]
    finally:
        await setup.manager.aclose()


@pytest.mark.parametrize(
    ("reports", "deletes"),
    [
        pytest.param([("xx", 3), ("xxx", 10)], 3, id="grows-past-the-old-value"),
        pytest.param([("xx", 3), ("xxx", 10), ("x", 9)], 3, id="late-echo-after-growing"),
        pytest.param([("xxx", 10)], None, id="repeat-of-the-old-value-first"),
    ],
)
async def test_the_erase_threshold_follows_the_reports_of_the_new_connection(
    monkeypatch: pytest.MonkeyPatch,
    reports: list[tuple[str, int]],
    deletes: int | None,
) -> None:
    """O limiar da limpeza interrompida (10) avança com cada relato aceito na conexão nova.

    Depois do contador reiniciado (3), o 10 é um relato novo e vale. Como primeiro relato, o 10 não
    se distingue da repetição do último de antes da queda: a retomada é abandonada, sem teclas.
    """
    remote = FakeTvRemote()
    pair_fake_tv(monkeypatch, remote)
    setup = make_tv(Settings(tv_host=TV_HOST))
    assert setup is not None and setup.text is not None
    await setup.manager.wake()
    remote.push_text_field(TextFieldStatus("x" * 202, 202, 202, "Buscar", 1, 10))
    original = remote.send_key

    async def drop_on_y(
        key: str, direction: str = "SHORT", *, before_send: Callable[[], None] | None = None
    ) -> None:
        if key == "TYPE_Y":
            raise TvUnreachable("controle indisponível")
        await original(key, direction, before_send=before_send)

    def push_reports() -> None:
        for value, sequence in reports:
            remote.push_text_field(
                TextFieldStatus(value, len(value), len(value), "Buscar", 1, sequence)
            )

    try:
        monkeypatch.setattr(remote, "send_key", drop_on_y)
        with pytest.raises(TvSessionError):
            await setup.text.set_text("x" * 201 + "y")
        monkeypatch.setattr(remote, "send_key", original)
        with pytest.raises(TvSessionError, match="grande demais"):
            await setup.text.set_text("xyz")
        await remote.disconnect()
        remote.on_connect = push_reports
        remote.keys.clear()

        if deletes is None:
            with pytest.raises(TvSessionError) as caught:
                await setup.text.set_text("xyz")
            assert caught.value.code == "text_resync_abandoned"
            assert remote.keys == []
        else:
            await setup.text.set_text("xyz")
            assert remote.keys == ["DEL"] * deletes + ["TYPE_X", "TYPE_Y", "TYPE_Z"]
    finally:
        await setup.manager.aclose()


async def test_the_composed_typing_forgets_the_field_when_another_app_takes_focus(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    remote = FakeTvRemote()
    pair_fake_tv(monkeypatch, remote)
    clock = FakeClock()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
    setup = build_tv(Settings(tv_host=TV_HOST), clock, FakeTransport(), envelopes)
    assert setup is not None
    await setup.manager.wake()
    remote.push_app("com.exemplo.video")
    remote.push_text_field(TextFieldStatus("abc", 3, 3, "Buscar", 1))
    remote.push_app("com.exemplo.video")  # o eco da mesma edição repete o app: nada muda
    clock.advance(60)
    await setup.handlers["tv.text.v1"](Command("1", "tv.text.v1", {"text": "abcd"}))
    assert remote.keys == ["TYPE_D"]
    remote.push_app("com.exemplo.musica")
    clock.advance(60)
    await setup.handlers["tv.text.v1"](Command("2", "tv.text.v1", {"text": "xyz"}))
    assert remote.keys == ["TYPE_D", "TYPE_X", "TYPE_Y", "TYPE_Z"]
    await setup.manager.aclose()


async def test_without_a_tv_the_tv_commands_are_refused() -> None:
    handler = build_handler(FakeClock())
    result = await handler(Command("1", "tv.wake.v1", {}))
    assert result.status.value == "rejected"


def served(got: list[dict[str, Any]], commands: set[str]) -> bool:
    """Every command answered and the powered-on state published."""
    replied = {m["correlationId"] for m in got if m["type"] == "command.result.v1"}
    states = [m["body"] for m in got if m["type"] == "tv.state.v1"]
    hot = {"power": "on", "volume": None, "app": None, "connection": "hot"}
    return commands <= replied and hot in states


async def test_run_declares_the_capability_and_serves_tv_commands(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    remote = FakeTvRemote()
    pair_fake_tv(monkeypatch, remote)
    ids = {
        "wake": "0192f1e4-0000-7000-8000-0000000000a1",
        "key": "0192f1e4-0000-7000-8000-0000000000a2",
        "power": "0192f1e4-0000-7000-8000-0000000000a3",
        "package": "0192f1e4-0000-7000-8000-0000000000a4",
        "text": "0192f1e4-0000-7000-8000-0000000000a5",
        "text_final": "0192f1e4-0000-7000-8000-0000000000a6",
        "text_invalid": "0192f1e4-0000-7000-8000-0000000000a7",
    }

    async def script(connection: ServerConnection) -> None:
        await connection.send(dump(envelope("tv.wake.v1", {}, id=ids["wake"])))
        await asyncio.sleep(0.3)
        remote.push_power(True)
        await connection.send(
            dump(envelope("tv.key.v2", {"key": "HOME", "direction": "SHORT"}, id=ids["key"]))
        )
        await connection.send(dump(envelope("tv.key.v1", {"key": "POWER"}, id=ids["power"])))
        package = {"target": {"kind": "package", "value": "com.netflix.ninja"}}
        await connection.send(dump(envelope("tv.app.launch.v1", package, id=ids["package"])))
        await connection.send(dump(envelope("tv.text.v1", {"text": "mat"}, id=ids["text"])))
        await connection.send(
            dump(envelope("tv.text.v1", {"text": "matrix"}, id=ids["text_final"]))
        )
        # Texto longo demais fica fora do contrato: o envelope recusa antes de chegar ao handler.
        too_long = {"text": "x" * 201}
        await connection.send(dump(envelope("tv.text.v1", too_long, id=ids["text_invalid"])))
        await read_until(connection, api, lambda got: served(got, set(ids.values())))
        await connection.close(4403, "revoked")

    store = FakeSecretStore()
    store.set(AGENT_ID, TOKEN)
    silence_noisy_loggers()
    async with FakeApi(script) as api:
        settings = Settings(
            api_url=api.http_url,
            agent_id=AGENT_ID,
            allow_insecure=True,
            tv_host=TV_HOST,
            pc_control=False,
        )
        with caplog.at_level(logging.DEBUG):
            assert await run(settings, lambda: store) == EXIT_CREDENTIAL_REJECTED

    hello = api.received[0]
    assert hello["type"] == "agent.hello.v1"
    assert hello["body"]["capabilities"] == [
        "transport.keepalive.v1",
        "agent.logs.v1",
        "agent.maintenance.v1",
        "agent.diagnostics.v1",
        "tv.remote",
        "tv.kind.android",
        # These wait for the API to list them in `features`.
        *[key for key in ANDROID_KEYS if key not in UNLISTED_KEYS],
    ]
    # A tela do dono mostra o tipo e o endereço da TV que este PC controla.
    assert hello["body"]["tv"] == {"kind": "android", "host": TV_HOST}

    # Logo depois do `hello`, a API recebe o estado atual: controle dormindo, poder desconhecido.
    first_state = api.received[1]
    assert first_state["type"] == "tv.state.v1"
    assert first_state["body"] == {
        "power": "unknown",
        "volume": None,
        "app": None,
        "connection": "hibernating",
    }
    states = [m["body"] for m in api.received if m["type"] == "tv.state.v1"]
    assert {"power": "on", "volume": None, "app": None, "connection": "hot"} in states

    results = {
        m["correlationId"]: m["body"] for m in api.received if m["type"] == "command.result.v1"
    }
    assert results[ids["wake"]] == {"ok": True}
    assert results[ids["key"]] == {"ok": True}
    assert results[ids["power"]] == {"ok": True}
    assert results[ids["package"]]["error"]["code"] == "unsupported"
    assert results[ids["text"]] == {"ok": True}
    assert results[ids["text_final"]] == {"ok": True}
    assert results[ids["text_invalid"]]["ok"] is False

    # As duas teclas chegaram ao controle, na ordem: POWER não é mais recusado pelo agente.
    typed = [key for key in remote.keys if key.startswith("TYPE_")]
    assert [sent for sent in remote.sent if not sent[0].startswith("TYPE_")] == [
        ("HOME", "SHORT"),
        ("POWER", "SHORT"),
    ]
    # Só o acréscimo vai à TV (nada de reenviar o campo inteiro): "mat" e depois "matrix" = "rix".
    # O vazio nem chega ao handler.
    assert typed == ["TYPE_M", "TYPE_A", "TYPE_T", "TYPE_R", "TYPE_I", "TYPE_X"]
    # Ao encerrar, a sessão com a TV é fechada.
    assert not remote.connected
    assert remote.disconnects >= 1
    assert TOKEN not in caplog.text


async def test_run_without_certificate_tells_the_api_the_tv_is_not_paired(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def script(connection: ServerConnection) -> None:
        wanted = {"agent.hello.v1", "tv.state.v1"}
        await read_until(connection, api, lambda got: wanted <= {m["type"] for m in got})
        await connection.close(4403, "revoked")

    store = FakeSecretStore()
    store.set(AGENT_ID, TOKEN)
    async with FakeApi(script) as api:
        settings = Settings(
            api_url=api.http_url,
            agent_id=AGENT_ID,
            allow_insecure=True,
            tv_host=TV_HOST,
            pc_control=False,
        )
        await run(settings, lambda: store)
    hello = next(m for m in api.received if m["type"] == "agent.hello.v1")
    assert {"tv.remote", "tv.kind.android"} <= set(hello["body"]["capabilities"])
    states = [m["body"]["connection"] for m in api.received if m["type"] == "tv.state.v1"]
    assert states and set(states) == {"not_paired"}


@pytest.mark.parametrize("tv_lane_thread", [False, True])
async def test_later_deliveries_extend_the_composition_with_one_line_each(
    monkeypatch: pytest.MonkeyPatch, tv_lane_thread: bool
) -> None:
    """O que os marcadores precisam: handlers, capacidades, tarefa de fundo e envio de eventos.

    Com a faixa da TV num laço próprio, o mesmo vale, e tudo da TV roda na thread dela, que não
    sobra depois do encerramento."""
    remote = FakeTvRemote()
    pair_fake_tv(monkeypatch, remote)
    original = tv_module.build_tv
    ran: list[str] = []
    threads: set[str] = set()
    refresh_id = "0192f1e4-0000-7000-8000-0000000000b1"

    def extended(*args: Any, **kwargs: Any) -> TvSetup | None:
        setup = original(*args, **kwargs)
        assert setup is not None

        async def refresh_apps(command: Command) -> CommandResult:
            ran.append("apps")
            threads.add(threading.current_thread().name)
            return CommandResult(command.id, ResultStatus.OK)

        async def loop_forever() -> None:
            ran.append("fundo")
            threads.add(threading.current_thread().name)
            await asyncio.Event().wait()

        async def event_after_hello() -> None:
            # Com o transporte e as mensagens da composição, uma entrega envia seus eventos.
            state = TvState("unknown", None, None, "hibernating")
            await setup.transport.send(setup.envelopes.tv_state(state))

        setup.handlers["tv.apps.refresh.v1"] = refresh_apps
        setup.capabilities.append("tv.adb")
        setup.background.append(loop_forever)
        setup.after_hello.append(event_after_hello)
        return setup

    monkeypatch.setattr(connection_module, "build_tv", extended)

    async def script(connection: ServerConnection) -> None:
        await connection.send(dump(envelope("tv.apps.refresh.v1", {}, id=refresh_id)))

        def answered(got: list[dict[str, Any]]) -> bool:
            types = [m["type"] for m in got]
            return "command.result.v1" in types and types.count("tv.state.v1") >= 2

        await read_until(connection, api, answered)
        await connection.close(4403, "revoked")

    store = FakeSecretStore()
    store.set(AGENT_ID, TOKEN)
    async with FakeApi(script) as api:
        settings = Settings(
            api_url=api.http_url,
            agent_id=AGENT_ID,
            allow_insecure=True,
            tv_host=TV_HOST,
            pc_control=False,
            tv_lane_thread=tv_lane_thread,
        )
        assert await run(settings, lambda: store) == EXIT_CREDENTIAL_REJECTED

    lane = {TV_LANE_THREAD_NAME} if tv_lane_thread else {threading.current_thread().name}
    assert threads == lane
    assert not [t for t in threading.enumerate() if t.name == TV_LANE_THREAD_NAME]
    assert api.received[0]["body"]["capabilities"] == [
        "transport.keepalive.v1",
        "agent.logs.v1",
        "agent.maintenance.v1",
        "agent.diagnostics.v1",
        "tv.remote",
        "tv.kind.android",
        # These wait for the API to list them in `features`.
        *[key for key in ANDROID_KEYS if key not in UNLISTED_KEYS],
        "tv.adb",
    ]
    assert sorted(ran) == ["apps", "fundo"]
    # O estado inicial (anunciado pela composição) e o evento da extensão saem depois do `hello`.
    states = [m for m in api.received if m["type"] == "tv.state.v1"]
    assert len(states) >= 2
    results = {
        m["correlationId"]: m["body"] for m in api.received if m["type"] == "command.result.v1"
    }
    assert results[refresh_id] == {"ok": True}


async def test_the_tv_lane_stops_when_the_composition_fails_while_starting(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A faixa sobe antes do resto da montagem: uma falha logo depois não deixa a thread viva."""
    pair_fake_tv(monkeypatch, FakeTvRemote())

    def broken_pc(*_args: Any, **_kwargs: Any) -> None:
        raise RuntimeError("falha na montagem do PC")

    monkeypatch.setattr(connection_module, "build_pc", broken_pc)
    store = FakeSecretStore()
    store.set(AGENT_ID, TOKEN)

    async def script(connection: ServerConnection) -> None:
        await connection.close(4403, "revoked")

    async with FakeApi(script) as api:
        settings = Settings(
            api_url=api.http_url,
            agent_id=AGENT_ID,
            allow_insecure=True,
            tv_host=TV_HOST,
            pc_control=False,
            tv_lane_thread=True,
        )
        with pytest.raises(RuntimeError, match="montagem do PC"):
            await run(settings, lambda: store)

    assert not [t for t in threading.enumerate() if t.name == TV_LANE_THREAD_NAME]


@pytest.mark.parametrize("cloud_link_thread", [True, False])
async def test_with_tv_keys_on_the_direct_channel_the_cloud_is_read_on_its_own_thread(
    monkeypatch: pytest.MonkeyPatch, cloud_link_thread: bool
) -> None:
    """A tecla da nuvem executa igual nos dois modos, e a thread não sobra no fim."""
    remote = FakeTvRemote()
    pair_fake_tv(monkeypatch, remote)
    monkeypatch.setattr(
        connection_module,
        "build_pc",
        partial(
            build_pc,
            platform="win32",
            pc_input=FakeInput(),
            power=FakePower(),
            launcher=FakeLauncher(),
            audio=FakeAudio(),
            prioritize=lambda: True,
            protect_memory=lambda minimum: True,
            direct_factory=FakePeer,
            direct_available=lambda: True,
        ),
    )
    key_id = "0192f1e4-0000-7000-8000-0000000000b2"
    during: set[str] = set()
    answers: list[dict[str, Any]] = []

    async def script(connection: ServerConnection) -> None:
        during.update(thread.name for thread in threading.enumerate())
        await connection.send(dump(envelope("tv.key.v3", {"key": "HOME"}, id=key_id)))
        async with asyncio.timeout(10):
            while not answers:
                message = json.loads(await connection.recv())
                if message.get("correlationId") == key_id:
                    answers.append(message["body"])
        await connection.close(4403, "revoked")

    store = FakeSecretStore()
    store.set(AGENT_ID, TOKEN)
    async with FakeApi(script) as api:
        settings = Settings(
            api_url=api.http_url,
            agent_id=AGENT_ID,
            allow_insecure=True,
            tv_host=TV_HOST,
            pc_control=True,
            cloud_link_thread=cloud_link_thread,
        )
        assert await run(settings, lambda: store) == EXIT_CREDENTIAL_REJECTED

    assert (CLOUD_LINK_THREAD_NAME in during) is cloud_link_thread
    assert CLOUD_LINK_THREAD_NAME not in {thread.name for thread in threading.enumerate()}
    assert answers == [{"ok": True}]
