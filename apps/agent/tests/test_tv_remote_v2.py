"""Adaptador do Remote v2: contra a biblioteca real (TV falsa em loopback) e contra um duplo.

Nada aqui fala com uma TV de verdade. A TV falsa fala o protocolo, então cobre a biblioteca; o
que só uma TV real responde (TGuard, Netflix, tempo de religação) está nas medições pendentes.
O envio pelo IME e a recuperação de texto após queda ficam em arquivos próprios.
"""

import asyncio
import socket
import ssl
from pathlib import Path

import pytest
from androidtvremote2 import CannotConnect, ConnectionClosed, InvalidAuth
from androidtvremote2.remotemessage_pb2 import RemoteDirection, RemoteKeyCode

from uniover_agent.adapters import tv_remote_v2 as remote_module
from uniover_agent.adapters.system_clock import SystemClock
from uniover_agent.adapters.tv_remote_v2 import (
    KEY_CODES,
    STANDBY_KEY,
    AndroidTvRemoteV2,
    _lost_future,
)
from uniover_agent.core import SessionState, TvSessionManager
from uniover_agent.ports import (
    TvCertificateRefused,
    TvNotPaired,
    TvPortClosed,
    TvUnreachable,
)

from .support_tv import FakeTvServer, write_certificate
from .support_tv_remote import (
    FakeLibrary,
    _ClosingTransport,
    duplo_adapter,
    eventually,
    make_adapter,
)

# --- contra a biblioteca real e a TV falsa ------------------------------------------------------


async def test_library_still_exposes_the_connection_lost_future_the_adapter_relies_on(
    tmp_path: Path,
) -> None:
    """Se uma atualização da biblioteca mover o atributo interno, este teste falha alto."""
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)
        await adapter.connect()
        try:
            assert _lost_future(adapter._client) is not None
        finally:
            await adapter.disconnect()
    assert _lost_future(object()) is None


async def test_connects_and_translates_the_pushed_state(tmp_path: Path) -> None:
    power: list[bool] = []
    volume: list[int | None] = []
    apps: list[str] = []
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)
        adapter.on_power(power.append)
        adapter.on_volume(volume.append)
        adapter.on_app(apps.append)
        assert not adapter.connected
        await adapter.connect()
        try:
            assert adapter.connected
            assert adapter.hardware == ("TCL", "S65A")
            await eventually(lambda: bool(volume) and bool(apps))
        finally:
            await adapter.disconnect()
    assert power == [True]
    assert volume == [20]
    assert apps == ["com.exemplo.video"]
    assert not adapter.connected


async def test_keys_and_links_reach_the_tv_as_the_right_android_codes(tmp_path: Path) -> None:
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)
        await adapter.connect()
        try:
            await adapter.send_key("HOME")
            await adapter.send_key("UP", "START_LONG")
            await adapter.send_key("NUM_3", "END_LONG")
            await adapter.launch_link("https://www.youtube.com/watch?v=abc")
            await eventually(lambda: len(server.keys) == 3 and len(server.links) == 1)
        finally:
            await adapter.disconnect()
    assert server.keys == [
        (RemoteKeyCode.Value("KEYCODE_HOME"), RemoteDirection.Value("SHORT")),
        (RemoteKeyCode.Value("KEYCODE_DPAD_UP"), RemoteDirection.Value("START_LONG")),
        (RemoteKeyCode.Value("KEYCODE_3"), RemoteDirection.Value("END_LONG")),
    ]
    assert server.links == ["https://www.youtube.com/watch?v=abc"]


async def test_every_key_goes_on_the_wire(tmp_path: Path) -> None:
    # `POWER` inclusive: o agente a envia como as demais (a TV aqui é a falsa, em loopback).
    keys = list(KEY_CODES)
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)
        await adapter.connect()
        try:
            for key in keys:
                await adapter.send_key(key)
            await eventually(lambda: len(server.keys) == len(keys))
        finally:
            await adapter.disconnect()
    expected = [RemoteKeyCode.Value(KEY_CODES[key]) for key in keys]
    assert [code for code, _ in server.keys] == expected


async def test_the_edit_key_that_erases_goes_on_the_wire_as_the_androids_del(
    tmp_path: Path,
) -> None:
    # `DEL` não é do contrato de teclas (a API não o envia); só o agente o usa para apagar.
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)
        await adapter.connect()
        try:
            await adapter.send_key("DEL")
            await eventually(lambda: len(server.keys) == 1)
        finally:
            await adapter.disconnect()
    assert [code for code, _ in server.keys] == [RemoteKeyCode.Value("KEYCODE_DEL")]
    assert "DEL" not in KEY_CODES


async def test_the_standby_key_goes_on_the_wire_as_the_androids_sleep(tmp_path: Path) -> None:
    # Só o agente a usa, depois de um POWER sem efeito: `KEYCODE_SLEEP` não liga uma TV dormindo.
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)
        await adapter.connect()
        try:
            await adapter.send_key(STANDBY_KEY)
            await eventually(lambda: len(server.keys) == 1)
        finally:
            await adapter.disconnect()
    assert [code for code, _ in server.keys] == [RemoteKeyCode.Value("KEYCODE_SLEEP")]
    assert STANDBY_KEY not in KEY_CODES


async def test_the_typing_keys_go_on_the_wire_as_the_androids_letter_and_punctuation_keys(
    tmp_path: Path,
) -> None:
    # `TYPE_*` não é do contrato de teclas: só o agente usa, para digitar sem o ADB.
    names = [
        "TYPE_A",
        "TYPE_Z",
        "TYPE_SPACE",
        "TYPE_PERIOD",
        "TYPE_COMMA",
        "TYPE_MINUS",
        "TYPE_SLASH",
    ]
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)
        await adapter.connect()
        try:
            for name in names:
                await adapter.send_key(name)
            await eventually(lambda: len(server.keys) == len(names))
        finally:
            await adapter.disconnect()
    assert [code for code, _ in server.keys] == [
        RemoteKeyCode.Value(f"KEYCODE_{suffix}")
        for suffix in ["A", "Z", "SPACE", "PERIOD", "COMMA", "MINUS", "SLASH"]
    ]
    assert not [name for name in names if name in KEY_CODES]


async def test_an_unknown_typing_key_is_refused_without_naming_the_character(
    tmp_path: Path,
) -> None:
    adapter = duplo_adapter(tmp_path, FakeLibrary())
    await adapter.connect()
    with pytest.raises(ValueError, match="tecla desconhecida") as caught:
        await adapter.send_key("TYPE_SENHA")
    assert "SENHA" not in str(caught.value)
    await adapter.disconnect()


async def test_a_dropped_connection_is_detected_and_keys_are_refused(tmp_path: Path) -> None:
    availability: list[bool] = []
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)
        adapter.on_available(availability.append)
        await adapter.connect()
        try:
            server.drop_all()
            await eventually(lambda: availability == [False])
            assert not adapter.connected
            # A biblioteca descartaria esta tecla em silêncio; o adaptador recusa em voz alta.
            with pytest.raises(TvUnreachable):
                await adapter.send_key("HOME")
            with pytest.raises(TvUnreachable):
                await adapter.launch_link("https://exemplo.test/a")
            with pytest.raises(TvUnreachable):
                await adapter.send_text("oi")
        finally:
            await adapter.disconnect()


async def test_connecting_again_after_a_drop_works(tmp_path: Path) -> None:
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)
        await adapter.connect()
        server.drop_all()
        await eventually(lambda: not adapter.connected)
        await adapter.connect()
        try:
            await adapter.send_key("BACK")
            await eventually(lambda: len(server.keys) == 1)
        finally:
            await adapter.disconnect()
        assert server.connections == 2


async def test_voluntary_disconnect_does_not_report_unavailable(tmp_path: Path) -> None:
    availability: list[bool] = []
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)
        adapter.on_available(availability.append)
        await adapter.connect()
        await adapter.disconnect()
        await adapter.disconnect()  # idempotente
        await asyncio.sleep(0.1)
    assert availability == []
    assert not adapter.connected


async def test_a_tv_that_never_answers_is_given_up_on_after_the_timeout(tmp_path: Path) -> None:
    # A biblioteca espera `remote_start` sem limite; o adaptador precisa impor o dele.
    async with FakeTvServer(tmp_path, send_start=False) as server:
        adapter = make_adapter(tmp_path, server.port, connect_timeout=0.3)
        with pytest.raises(TvUnreachable) as caught:
            await adapter.connect()
        # Sem resposta é "não sei" (standby, rede): não se confunde com porta fechada.
        assert not isinstance(caught.value, TvPortClosed)
        assert not adapter.connected


async def test_closed_port_means_the_service_is_down(tmp_path: Path) -> None:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    adapter = make_adapter(tmp_path, port, connect_timeout=8.0)  # o Windows leva ~2 s para desistir
    # Recusa ativa: a TV está na rede e o serviço do controle morreu (pede reparo).
    with pytest.raises(TvPortClosed):
        await adapter.connect()


async def test_missing_certificate_means_not_paired(tmp_path: Path) -> None:
    adapter = AndroidTvRemoteV2("127.0.0.1", "UniOver", tmp_path / "vazio")
    with pytest.raises(TvNotPaired):
        await adapter.connect()


async def test_session_manager_recovers_by_itself_when_the_tv_drops_the_service(
    tmp_path: Path,
) -> None:
    """Ponta a ponta sem TV real: gerenciador + adaptador + biblioteca + TV falsa."""
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)
        manager = TvSessionManager(SystemClock(), adapter, backoff=(0.01, 0.01, 0.01))
        await manager.send_key("HOME")
        await eventually(lambda: manager.snapshot().volume == 20 and len(server.keys) == 1)
        assert manager.snapshot().power == "on"

        server.drop_all()
        await eventually(lambda: server.connections == 2 and adapter.connected)
        await manager.settle()
        assert manager.state is SessionState.HOT

        await manager.send_key("BACK")
        await eventually(lambda: len(server.keys) == 2)
        await manager.aclose()
        assert not adapter.connected
        assert manager.snapshot().power == "unknown"
        assert manager.snapshot().connection == "hibernating"


async def test_after_power_the_tv_reports_standby_and_the_agent_sends_no_other_key(
    tmp_path: Path,
) -> None:
    """A TV avisa que desligou e fecha a sessão (ainda atende o serviço), sem TV real."""
    power = (RemoteKeyCode.Value("KEYCODE_POWER"), RemoteDirection.Value("SHORT"))
    async with FakeTvServer(tmp_path, standby_on_power=True) as server:
        adapter = make_adapter(tmp_path, server.port)
        manager = TvSessionManager(SystemClock(), adapter, backoff=(0.01, 0.01, 0.01))
        states: list[tuple[str, str]] = []
        manager.subscribe(lambda state: states.append((state.power, state.connection)))
        await manager.wake()
        await eventually(lambda: manager.snapshot().power == "on")

        await manager.send_key("POWER")
        # A TV disse "desligada" com a sessão aberta, derrubou a sessão, e o agente reabriu uma vez.
        await eventually(lambda: server.connections == 2 and adapter.connected)
        await manager.settle()
        await eventually(
            lambda: (manager.snapshot().power, manager.snapshot().connection) == ("off", "hot")
        )
        assert states.index(("off", "hot")) < states.index(("unknown", "disconnected"))

        # O app segue pedindo para aquecer e chega um toque duplo: nem tecla nem conexão nova.
        for _ in range(3):
            await manager.wake()
        await manager.send_key("POWER")
        await asyncio.sleep(0.2)
        assert server.keys == [power]
        assert server.connections == 2
        assert manager.state is SessionState.HOT
        await manager.aclose()


# --- contra um duplo da biblioteca --------------------------------------------------------------


async def test_rejected_certificate_means_not_paired_and_closes_the_library(
    tmp_path: Path,
) -> None:
    library = FakeLibrary(InvalidAuth("Need to pair"))
    adapter = duplo_adapter(tmp_path, library)
    with pytest.raises(TvNotPaired):
        await adapter.connect()
    assert library.disconnects >= 1
    assert not adapter.connected


def invalid_auth(cause: BaseException | None) -> InvalidAuth:
    error = InvalidAuth("Need to pair")
    error.__cause__ = cause
    return error


@pytest.mark.parametrize(
    "cause", [ssl.SSLEOFError(), ConnectionResetError(), ssl.SSLZeroReturnError()]
)
async def test_a_tls_connection_cut_is_unreachable_not_a_refused_certificate(
    tmp_path: Path, cause: BaseException
) -> None:
    adapter = duplo_adapter(tmp_path, FakeLibrary(invalid_auth(cause)))
    with pytest.raises(TvUnreachable) as caught:
        await adapter.connect()
    assert not isinstance(caught.value, TvNotPaired)


async def test_a_certificate_verification_failure_is_a_refused_certificate(
    tmp_path: Path,
) -> None:
    adapter = duplo_adapter(tmp_path, FakeLibrary(invalid_auth(ssl.SSLError("bad certificate"))))
    with pytest.raises(TvCertificateRefused):
        await adapter.connect()


def cannot_connect(cause: BaseException | None) -> CannotConnect:
    error = CannotConnect("x")
    error.__cause__ = cause
    return error


@pytest.mark.parametrize(
    "error",
    [
        cannot_connect(TimeoutError()),
        cannot_connect(OSError("rede inacessível")),
        cannot_connect(None),
        ConnectionClosed("x"),
        OSError("x"),
    ],
)
async def test_connection_errors_mean_unreachable_but_not_a_closed_port(
    tmp_path: Path, error: Exception
) -> None:
    adapter = duplo_adapter(tmp_path, FakeLibrary(error))
    with pytest.raises(TvUnreachable) as caught:
        await adapter.connect()
    assert not isinstance(caught.value, TvPortClosed)


async def test_refused_connection_means_a_closed_port(tmp_path: Path) -> None:
    adapter = duplo_adapter(tmp_path, FakeLibrary(cannot_connect(ConnectionRefusedError())))
    with pytest.raises(TvPortClosed):
        await adapter.connect()


async def test_error_text_from_the_library_never_reaches_the_message(tmp_path: Path) -> None:
    adapter = duplo_adapter(tmp_path, FakeLibrary(CannotConnect("código-secreto-123")))
    with pytest.raises(TvUnreachable) as caught:
        await adapter.connect()
    assert "secreto" not in str(caught.value)


async def test_unknown_key_and_direction_are_programming_errors(tmp_path: Path) -> None:
    library = FakeLibrary()
    adapter = duplo_adapter(tmp_path, library)
    await adapter.connect()
    with pytest.raises(ValueError, match="tecla desconhecida"):
        await adapter.send_key("EXPLODIR")
    with pytest.raises(ValueError, match="direção desconhecida"):
        await adapter.send_key("HOME", "DOUBLE")
    assert library.sent == []
    await adapter.disconnect()


async def test_send_without_a_session_is_unreachable(tmp_path: Path) -> None:
    adapter = duplo_adapter(tmp_path, FakeLibrary())
    with pytest.raises(TvUnreachable):
        await adapter.send_key("HOME")
    with pytest.raises(TvUnreachable):
        await adapter.send_text("oi")


async def test_library_closed_error_during_send_means_unreachable(tmp_path: Path) -> None:
    library = FakeLibrary()
    adapter = duplo_adapter(tmp_path, library)
    await adapter.connect()
    library.send_error = ConnectionClosed("fechou")
    with pytest.raises(TvUnreachable):
        await adapter.send_key("HOME")
    with pytest.raises(TvUnreachable):
        await adapter.launch_link("https://exemplo.test/a")
    with pytest.raises(TvUnreachable):
        await adapter.send_text("oi")
    await adapter.disconnect()


async def test_text_without_a_library_protocol_means_unreachable(tmp_path: Path) -> None:
    library = FakeLibrary()
    adapter = duplo_adapter(tmp_path, library)
    await adapter.connect()
    # A ausência do atributo reproduz a biblioteca depois de já ter descartado o protocolo.
    del library._remote_message_protocol
    try:
        with pytest.raises(TvUnreachable):
            await adapter.send_text("oi")
    finally:
        await adapter.disconnect()


async def test_text_on_a_closing_transport_means_unreachable_instead_of_being_dropped(
    tmp_path: Path,
) -> None:
    library = FakeLibrary()
    adapter = duplo_adapter(tmp_path, library)
    await adapter.connect()
    library._remote_message_protocol.transport = _ClosingTransport()
    try:
        with pytest.raises(TvUnreachable):
            await adapter.send_text("oi")
    finally:
        await adapter.disconnect()
    assert library._remote_message_protocol.messages == []


async def test_a_broken_listener_does_not_silence_the_others(tmp_path: Path) -> None:
    library = FakeLibrary()
    adapter = duplo_adapter(tmp_path, library)
    seen: list[bool] = []

    def broken(value: bool) -> None:
        raise RuntimeError("ouvinte quebrado")

    adapter.on_power(broken)
    adapter.on_power(seen.append)
    await adapter.connect()
    library._power[0](True)
    assert seen == [True]
    await adapter.disconnect()


async def test_volume_without_a_valid_scale_is_not_reported(tmp_path: Path) -> None:
    library = FakeLibrary()
    adapter = duplo_adapter(tmp_path, library)
    seen: list[int | None] = []
    adapter.on_volume(seen.append)
    await adapter.connect()
    library._volume[0]({"level": 3, "max": 0, "muted": False})
    library._volume[0]({"level": 3, "max": 10, "muted": False})
    assert seen == [30]
    await adapter.disconnect()


async def test_the_log_says_once_how_the_android_tv_tells_its_volume(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setattr(remote_module, "VOLUME_PUSH_WAIT_SECONDS", 0.01, raising=False)
    library = FakeLibrary()
    adapter = duplo_adapter(tmp_path, library)

    def lines() -> list[str]:
        return [r.getMessage() for r in caplog.records if "volume" in r.getMessage()]

    with caplog.at_level("INFO", logger=remote_module.__name__):
        for _ in range(2):  # reabrir a conexão sem novidade não repete a linha
            await adapter.connect()
            await asyncio.sleep(0.05)
        assert len(lines()) == 1
        assert "não informado pelo canal remoto" in lines()[0]
        library._volume[0]({"level": 3, "max": 10, "muted": False})
        library._volume[0]({"level": 4, "max": 10, "muted": False})
        assert len(lines()) == 2
        assert "informado pela própria TV" in lines()[1]
        library._volume[0]({"level": 0, "max": 0, "muted": False})
        assert len(lines()) == 3
        assert "não mostrado" in lines()[2]
    await adapter.disconnect()


async def test_successful_connection_notifies_identity_learning_without_sending_commands(
    tmp_path: Path,
) -> None:
    write_certificate(tmp_path, "UniOver")
    library = FakeLibrary()
    learned = 0

    async def on_connected() -> None:
        nonlocal learned
        learned += 1

    adapter = AndroidTvRemoteV2(
        "10.0.0.4",
        "UniOver",
        tmp_path,
        client_factory=lambda *_args: library,
        on_connected=on_connected,
    )
    await adapter.connect()
    await adapter.disconnect()
    await adapter.connect()
    await adapter.disconnect()
    assert learned == 2
    assert library.sent == []
    assert library.texts == []


async def test_forgetting_the_client_makes_the_next_connection_read_the_certificate_again(
    tmp_path: Path,
) -> None:
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)
        await adapter.connect()
        first = adapter._client
        await adapter.disconnect()
        # O mesmo cliente (e o contexto TLS dele) serve a próxima conexão...
        await adapter.connect()
        assert adapter._client is first
        await adapter.disconnect()
        # ...até um pareamento novo pedir o esquecimento.
        adapter.forget_client()
        assert adapter._client is None
        await adapter.connect()
        try:
            assert adapter._client is not None and adapter._client is not first
        finally:
            await adapter.disconnect()
