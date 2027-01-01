"""Adaptador do Remote v2: estado do campo de texto, com o gancho e o que ele registra no log."""

import types
from collections.abc import Callable
from pathlib import Path

import pytest
from androidtvremote2.remotemessage_pb2 import RemoteMessage

from uniover_agent.adapters.tv_remote_v2 import _install_text_field_hook
from uniover_agent.ports import TextFieldStatus

from .support_tv import FakeTvServer
from .support_tv_remote import eventually, make_adapter, remote_message_protocol

# --- estado do campo de texto (gancho no tratador de mensagens da biblioteca) -------------------


async def test_the_text_field_state_the_tv_pushes_reaches_the_caller(tmp_path: Path) -> None:
    fields: list[TextFieldStatus] = []
    apps: list[str] = []
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)
        adapter.on_text_field(fields.append)
        adapter.on_app(apps.append)
        await adapter.connect()
        try:
            await eventually(lambda: bool(apps))
            # Só o app em foco chegou até aqui: não é campo de texto, e o tratador da biblioteca
            # continua recebendo as mensagens (o app foi lido).
            assert fields == []
            server.push_text_field(
                "Matrix", counter=7, label="Buscar", start=6, end=6, app_counter=12
            )
            await eventually(lambda: bool(fields))
        finally:
            await adapter.disconnect()
    assert fields == [TextFieldStatus("Matrix", 6, 6, "Buscar", 7, 12)]


async def test_the_keyboard_request_also_carries_the_text_field_state(tmp_path: Path) -> None:
    fields: list[TextFieldStatus] = []
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)
        adapter.on_text_field(fields.append)
        await adapter.connect()
        try:
            server.push_text_field("", counter=3, label="Pesquisar", show_request=True)
            await eventually(lambda: bool(fields))
        finally:
            await adapter.disconnect()
    assert fields == [TextFieldStatus("", 0, 0, "Pesquisar", 3)]


async def test_text_echo_logs_only_metadata_with_the_trace_on(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port, text_trace=True)
        await adapter.connect()
        try:
            with caplog.at_level("INFO"):
                server.push_text_field(
                    "segredo de teste", counter=4, start=16, end=16, app_counter=9
                )
                await eventually(lambda: "tv ime eco" in caplog.text)
        finally:
            await adapter.disconnect()
    assert "tv ime eco app=9 campo=4 tam=16 cursor=16-16" in caplog.text
    assert "segredo de teste" not in caplog.text


async def test_text_echo_never_logs_its_value_even_with_the_full_trace_on(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port, text_trace=True)
        await adapter.connect()
        try:
            with caplog.at_level("DEBUG"):
                server.push_text_field("teste acompanhado", counter=4, app_counter=9)
                await eventually(lambda: "tv ime eco" in caplog.text)
        finally:
            await adapter.disconnect()
    assert "teste acompanhado" not in caplog.text
    assert "valor=" not in caplog.text


async def test_the_real_library_still_exposes_the_private_ime_api_the_adapter_uses(
    tmp_path: Path,
) -> None:
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)
        await adapter.connect()
        try:
            protocol = remote_message_protocol(adapter)
            assert callable(protocol._send_message)
            assert isinstance(protocol.ime_counter, int)
            assert isinstance(protocol.ime_field_counter, int)
        finally:
            await adapter.disconnect()


async def test_a_batch_from_the_tv_is_logged_without_exposing_edit_values(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port, text_trace=True)
        await adapter.connect()
        try:
            with caplog.at_level("INFO"):
                server.push_ime_batch(7, 11)
                await eventually(lambda: "tv ime lote da TV" in caplog.text)
        finally:
            await adapter.disconnect()
    assert "tv ime lote da TV ime=7 campo=11" in caplog.text


async def test_trace_lines_are_debug_unless_the_trace_is_enabled(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    fields: list[TextFieldStatus] = []
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)
        adapter.on_text_field(fields.append)
        await adapter.connect()
        try:
            with caplog.at_level("INFO"):
                server.push_text_field("segredo", counter=4, start=7, end=7, app_counter=9)
                await eventually(lambda: bool(fields))
                server.push_ime_batch(9, 4)
                await adapter.send_text("segredo")
                await eventually(lambda: len(server.ime_batches) == 1)
                await eventually(lambda: (adapter._ime_counter, adapter._field_counter) == (9, 4))
        finally:
            await adapter.disconnect()
    assert "tam=" not in caplog.text
    assert "tv ime" not in caplog.text


async def test_trace_lines_reach_debug_when_the_trace_is_disabled(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)
        await adapter.connect()
        try:
            with caplog.at_level("DEBUG"):
                await adapter.send_text("segredo")
                await eventually(lambda: len(server.ime_batches) == 1)
        finally:
            await adapter.disconnect()
    assert "tv ime envio" in caplog.text
    assert "segredo" not in caplog.text


async def test_a_failing_listener_does_not_break_the_librarys_own_handling(tmp_path: Path) -> None:
    apps: list[str] = []
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)

        def explode(field: TextFieldStatus) -> None:
            raise RuntimeError("ouvinte quebrado")

        adapter.on_text_field(explode)
        adapter.on_app(apps.append)
        await adapter.connect()
        try:
            server.push_text_field("a")
            server.push_volume(40)
            await eventually(lambda: apps == ["com.exemplo.video"])
            assert adapter.connected
        finally:
            await adapter.disconnect()


def test_the_hook_reports_when_the_librarys_internals_moved() -> None:
    """Se a biblioteca mudar o nome do tratador, o agente segue sem o estado (e avisa no log)."""
    assert _install_text_field_hook(object(), lambda field: None) is False
    assert _install_text_field_hook(
        types.SimpleNamespace(_remote_message_protocol=None), print
    ) is (False)


def test_the_hook_ignores_garbage_and_still_calls_the_original_handler() -> None:
    handled: list[bytes] = []
    seen: list[TextFieldStatus] = []
    protocol = types.SimpleNamespace(_handle_message=handled.append)
    client = types.SimpleNamespace(_remote_message_protocol=protocol)
    assert _install_text_field_hook(client, seen.append) is True
    protocol._handle_message(b"\xff\xff\xff not protobuf")
    message = RemoteMessage()
    message.remote_ime_key_inject.text_field_status.value = "ok"
    protocol._handle_message(message.SerializeToString())
    assert [field.value for field in seen] == ["ok"]
    assert len(handled) == 2


async def test_the_field_state_arrives_after_the_app_change_the_same_message_carries(
    tmp_path: Path,
) -> None:
    seen: list[str] = []
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)
        adapter.on_app(lambda app: seen.append(f"app:{app}"))
        adapter.on_text_field(lambda field: seen.append(f"campo:{field.value}"))
        await adapter.connect()
        try:
            await eventually(lambda: "app:com.exemplo.video" in seen)
            server.push_text_field("oi", app="com.exemplo.musica")
            await eventually(lambda: "campo:oi" in seen)
        finally:
            await adapter.disconnect()
    # Quem esquece o campo ao trocar de app não apaga o estado que chega junto com a troca.
    assert seen[-2:] == ["app:com.exemplo.musica", "campo:oi"]


def test_a_protocol_that_refuses_the_hook_leaves_the_adapter_connected_without_it() -> None:
    class ReadOnly:
        @property
        def _handle_message(self) -> Callable[[bytes], None]:
            return lambda raw: None

    class Slotted:
        __slots__ = ()

        def _handle_message(self, raw: bytes) -> None: ...

    for protocol in (ReadOnly(), Slotted()):
        client = types.SimpleNamespace(_remote_message_protocol=protocol)
        assert _install_text_field_hook(client, lambda field: None) is False


async def test_a_hook_that_cannot_be_installed_does_not_stop_the_connection(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    from uniover_agent.adapters import tv_remote_v2  # noqa: PLC0415

    monkeypatch.setattr(
        tv_remote_v2, "_install_text_field_hook", lambda client, callback, on_batch=None: False
    )
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)
        with caplog.at_level("WARNING"):
            await adapter.connect()
        try:
            assert adapter.connected
        finally:
            await adapter.disconnect()
    assert "sigo sem ela" in caplog.text
