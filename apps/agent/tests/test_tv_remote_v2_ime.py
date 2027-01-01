"""Envio de texto do Remote v2 pelo IME: lotes, contadores e ecos do campo."""

import asyncio
import unicodedata
from pathlib import Path

import pytest
from androidtvremote2.remotemessage_pb2 import RemoteMessage

from uniover_agent.ports import TextFieldStatus

from .support_tv import FakeTvServer
from .support_tv_remote import (
    FakeLibrary,
    FakeProtocol,
    duplo_adapter,
    eventually,
    make_adapter,
    remote_message_protocol,
)


async def test_text_reaches_the_tv_as_the_inserted_chunks(tmp_path: Path) -> None:
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)
        await adapter.connect()
        try:
            await adapter.send_text("olá")
            await adapter.send_text("olá mundo")
            await eventually(lambda: len(server.texts) == 2)
        finally:
            await adapter.disconnect()
    # Cada envio carrega só o trecho que o reconciliador pediu para inserir.
    assert server.texts == ["olá", "olá mundo"]


@pytest.mark.parametrize(
    ("cursor_mode", "expected_cursor"),
    [("library", 7), ("chunk_end", 8), ("field_end", 13)],
)
async def test_ime_batches_use_the_echo_counters_and_the_configured_cursor(
    tmp_path: Path, cursor_mode: str, expected_cursor: int
) -> None:
    fields: list[TextFieldStatus] = []
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port, text_cursor=cursor_mode, text_counters="echo")
        adapter.on_text_field(fields.append)
        await adapter.connect()
        try:
            server.push_text_field("abcde", counter=17, start=5, end=5, app_counter=29)
            await eventually(lambda: bool(fields))
            protocol = remote_message_protocol(adapter)
            assert (protocol.ime_counter, protocol.ime_field_counter) == (29, 17)
            await adapter.send_text("café 123")
            await adapter.send_text("ação")
            await eventually(lambda: len(server.ime_batches) == 2)
        finally:
            await adapter.disconnect()
    first, second = [message.remote_ime_batch_edit for message in server.ime_batches]
    assert (first.ime_counter, first.field_counter) == (29, 17)
    assert first.edit_info[0].insert == 1
    assert (
        first.edit_info[0].text_field_status.value,
        first.edit_info[0].text_field_status.start,
        first.edit_info[0].text_field_status.end,
    ) == ("café 123", expected_cursor, expected_cursor)
    assert second.edit_info[0].text_field_status.value == "ação"
    assert first.edit_info[0].text_field_status.value.encode("utf-8") == b"caf\xc3\xa9 123"
    assert second.edit_info[0].text_field_status.value.encode("utf-8") == b"a\xc3\xa7\xc3\xa3o"
    assert all(
        unicodedata.is_normalized("NFC", edit.text_field_status.value)
        for batch in (first, second)
        for edit in batch.edit_info
    )


async def test_library_counters_mode_keeps_the_librarys_own_counters_despite_the_echo(
    tmp_path: Path,
) -> None:
    fields: list[TextFieldStatus] = []
    library = FakeLibrary()
    adapter = duplo_adapter(tmp_path, library)
    adapter.on_text_field(fields.append)
    await adapter.connect()
    protocol = library._remote_message_protocol
    protocol.ime_counter = 3
    protocol.ime_field_counter = 5
    try:
        echo = RemoteMessage()
        echo.remote_ime_key_inject.app_info.counter = 29
        echo.remote_ime_key_inject.text_field_status.counter_field = 17
        protocol._handle_message(echo.SerializeToString())
        tv_batch = RemoteMessage()
        tv_batch.remote_ime_batch_edit.ime_counter = 31
        tv_batch.remote_ime_batch_edit.field_counter = 19
        protocol._handle_message(tv_batch.SerializeToString())
        assert len(fields) == 1
        await adapter.send_text("abc")
        assert (protocol.ime_counter, protocol.ime_field_counter) == (3, 5)
    finally:
        await adapter.disconnect()
    batch = protocol.messages[-1].remote_ime_batch_edit
    assert (batch.ime_counter, batch.field_counter) == (3, 5)


async def test_ime_batch_without_an_echo_uses_the_library_counters_and_hides_text_in_the_log(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port, text_trace=True)
        await adapter.connect()
        try:
            protocol = remote_message_protocol(adapter)
            protocol.ime_counter = 3
            protocol.ime_field_counter = 5
            with caplog.at_level("INFO"):
                await adapter.send_text("segredo de teste")
            await eventually(lambda: len(server.ime_batches) == 1)
        finally:
            await adapter.disconnect()
    batch = server.ime_batches[0].remote_ime_batch_edit
    assert (batch.ime_counter, batch.field_counter) == (3, 5)
    assert "cego=sim" in caplog.text
    assert "segredo de teste" not in caplog.text


async def test_ime_batch_disables_the_library_debug_log(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    sent_with_debug: list[bool] = []
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)
        await adapter.connect()
        try:
            protocol = remote_message_protocol(adapter)
            original = protocol._send_message

            def record(message: RemoteMessage, should_debug_log: bool = True) -> None:
                sent_with_debug.append(should_debug_log)
                original(message, should_debug_log)

            monkeypatch.setattr(protocol, "_send_message", record)
            await adapter.send_text("texto privado")
            await eventually(lambda: len(server.ime_batches) == 1)
        finally:
            await adapter.disconnect()
    assert sent_with_debug == [False]


async def test_ime_batch_refreshes_the_library_idle_timer(tmp_path: Path) -> None:
    library = FakeLibrary()
    adapter = duplo_adapter(tmp_path, library)
    await adapter.connect()
    try:
        await adapter.send_text("teste")
    finally:
        await adapter.disconnect()
    assert library._remote_message_protocol.idle_resets == 1


async def test_reconnecting_clears_protocol_counters_before_the_first_blind_batch(
    tmp_path: Path,
) -> None:
    library = FakeLibrary()
    adapter = duplo_adapter(tmp_path, library)
    await adapter.connect()
    protocol = library._remote_message_protocol
    protocol.ime_counter = 17
    protocol.ime_field_counter = 23
    await adapter.disconnect()
    await adapter.connect()
    try:
        await adapter.send_text("novo")
    finally:
        await adapter.disconnect()
    batch = protocol.messages[-1].remote_ime_batch_edit
    assert (batch.ime_counter, batch.field_counter) == (0, 0)


async def test_a_new_echo_between_batches_supplies_the_second_batches_counters(
    tmp_path: Path,
) -> None:
    fields: list[TextFieldStatus] = []
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port, text_counters="echo")
        adapter.on_text_field(fields.append)
        await adapter.connect()
        try:
            server.push_text_field("a", counter=2, start=1, end=1, app_counter=3)
            await eventually(lambda: len(fields) == 1)
            await adapter.send_text("b")
            await eventually(lambda: len(server.ime_batches) == 1)
            server.push_text_field("ab", counter=7, start=2, end=2, app_counter=11)
            await eventually(lambda: len(fields) == 2)
            await adapter.send_text("c")
            await eventually(lambda: len(server.ime_batches) == 2)
        finally:
            await adapter.disconnect()
    batches = [message.remote_ime_batch_edit for message in server.ime_batches]
    assert [(batch.ime_counter, batch.field_counter) for batch in batches] == [(3, 2), (11, 7)]


async def test_ime_batch_from_the_tv_is_inherited_by_a_field_echo_without_app_info(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    fields: list[TextFieldStatus] = []
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port, text_trace=True, text_counters="echo")
        adapter.on_text_field(fields.append)
        await adapter.connect()
        try:
            server.push_text_field("a", counter=2, start=1, end=1, app_counter=3)
            await eventually(lambda: len(fields) == 1)
            server.push_ime_batch(11, 7)
            await eventually(lambda: (adapter._ime_counter, adapter._field_counter) == (11, 7))
            with caplog.at_level("INFO"):
                server.push_text_field("ab", counter=7, start=2, end=2)
                await eventually(lambda: len(fields) == 2)
                await adapter.send_text("c")
            await eventually(lambda: len(server.ime_batches) == 1)
        finally:
            await adapter.disconnect()
    batch = server.ime_batches[0].remote_ime_batch_edit
    assert (batch.ime_counter, batch.field_counter) == (11, 7)
    assert "ime_origem=herdado" in caplog.text


async def test_empty_text_is_a_programming_error_and_nothing_is_sent(tmp_path: Path) -> None:
    async with FakeTvServer(tmp_path) as server:
        adapter = make_adapter(tmp_path, server.port)
        await adapter.connect()
        try:
            with pytest.raises(ValueError, match="texto vazio"):
                await adapter.send_text("")
            await asyncio.sleep(0.1)
        finally:
            await adapter.disconnect()
    assert server.texts == []


async def test_a_late_echo_from_an_old_connection_does_not_touch_the_new_connection(
    tmp_path: Path,
) -> None:
    library = FakeLibrary()
    fields: list[TextFieldStatus] = []
    adapter = duplo_adapter(tmp_path, library)
    adapter.on_text_field(fields.append)
    await adapter.connect()
    old_protocol = library._remote_message_protocol
    old_handle = old_protocol._handle_message
    library._remote_message_protocol = FakeProtocol(library)
    await adapter.connect()
    new_protocol = library._remote_message_protocol
    try:
        echo = RemoteMessage()
        echo.remote_ime_key_inject.app_info.counter = 41
        echo.remote_ime_key_inject.text_field_status.counter_field = 42
        echo.remote_ime_key_inject.text_field_status.value = "velho"
        old_handle(echo.SerializeToString())
        batch = RemoteMessage()
        batch.remote_ime_batch_edit.ime_counter = 43
        batch.remote_ime_batch_edit.field_counter = 44
        old_handle(batch.SerializeToString())
        assert (new_protocol.ime_counter, new_protocol.ime_field_counter) == (0, 0)
        assert (adapter._ime_counter, adapter._field_counter) == (None, None)
        assert fields == []
    finally:
        await adapter.disconnect()
