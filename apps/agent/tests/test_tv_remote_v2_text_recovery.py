"""Edição de texto do Remote v2 quando a conexão cai: nada é repetido nem dado por confirmado."""

import asyncio
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, cast

import pytest
from androidtvremote2.base import ProtobufProtocol
from androidtvremote2.remotemessage_pb2 import RemoteMessage

from uniover_agent.adapters.system_clock import SystemClock
from uniover_agent.adapters.tv_remote_v2 import RemoteClient
from uniover_agent.core import TvSessionManager
from uniover_agent.core.tv.handlers import CHANNEL_CLOSED, ValidatedCommand, tv_text_handler
from uniover_agent.core.tv.session import TV_UNREACHABLE, TvSessionError
from uniover_agent.core.tv.text_edit import RESYNC_ABANDONED, TextReconciler
from uniover_agent.ports import TextFieldStatus, TvUnreachable

from .support_tv_remote import FakeLibrary, FakeProtocol, duplo_adapter


@pytest.mark.parametrize(
    "edit",
    [
        pytest.param(("dono", "don", False), id="delete"),
        pytest.param(("", "abc", True), id="typing-key"),
        pytest.param(("", "é", False), id="ime"),
    ],
)
@pytest.mark.parametrize("change", ["cancel_during_reconnect", "cancel_at_send", "focus_at_send"])
async def test_invalid_text_edit_sends_nothing_after_reconnect(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    edit: tuple[str, str, bool],
    change: str,
) -> None:
    initial, target, keys = edit
    library = FakeLibrary()
    adapter = duplo_adapter(tmp_path, library)
    manager = TvSessionManager(SystemClock(), adapter)
    editor = TextReconciler(manager, keys=keys)
    handler = tv_text_handler(manager, reconciler=editor)
    editor.observe_field(TextFieldStatus(initial, len(initial), len(initial), "", 1))
    active = True
    opening, release = asyncio.Event(), asyncio.Event()
    connect = library.async_connect
    require = adapter._require

    async def reconnect() -> None:
        opening.set()
        await release.wait()
        await connect()

    async def finish_reconnect() -> None:
        nonlocal active
        await asyncio.wait_for(opening.wait(), 2)
        if change == "cancel_during_reconnect":
            active = False
        release.set()

    def require_client() -> RemoteClient:
        nonlocal active
        if not opening.is_set():
            # O primeiro envio encontra o canal fechado antes de escrever.
            raise TvUnreachable("canal fechado")
        client = require()
        # Na primeira tentativa no canal novo, o gerenciador já revalidou a sessão.
        if change == "cancel_at_send":
            active = False
        elif change == "focus_at_send":
            editor.observe_field(TextFieldStatus("outro", 5, 5, "", 2))
        return client

    try:
        await manager.wake()
        monkeypatch.setattr(library, "async_connect", reconnect)
        monkeypatch.setattr(adapter, "_require", require_client)
        command = ValidatedCommand("edit", "tv.text.v1", {"text": target}, is_valid=lambda: active)
        async with asyncio.TaskGroup() as tasks:
            tasks.create_task(finish_reconnect())
            result = await handler(command)

        assert adapter.connected
        assert library.sent == []
        assert library._remote_message_protocol.messages == []
        if change == "focus_at_send":
            assert result.code == RESYNC_ABANDONED
            assert editor.last_text == "outro"
        else:
            assert result.code == CHANNEL_CLOSED
            assert editor.last_text == initial
    finally:
        await manager.aclose()


class _BufferedTransport(asyncio.Transport):
    """Aceita o comprimento e o lote sem entregá-los à TV antes de fechar."""

    def __init__(self, protocol: ProtobufProtocol) -> None:
        super().__init__()
        self._protocol = protocol
        self._closing = False
        self.frames: list[bytes] = []

    def is_closing(self) -> bool:
        return self._closing

    def write(self, data: bytes | bytearray | memoryview[Any]) -> None:
        self.frames.append(bytes(data))

    def abort(self) -> None:
        self._closing = True
        self.frames.clear()
        self._protocol.connection_lost(ConnectionResetError())


class _BufferedProtocol(ProtobufProtocol):
    """Monta e enfileira os lotes com a implementação que o adaptador usa em produção."""

    def __init__(self) -> None:
        super().__init__(asyncio.get_running_loop().create_future())
        self.ime_counter = 0
        self.ime_field_counter = 0
        self.buffer = _BufferedTransport(self)
        self.connection_made(self.buffer)

    def report(self, value: str, *, counter: int = 1, sequence: int = 1) -> None:
        message = RemoteMessage()
        message.remote_ime_key_inject.app_info.counter = sequence
        field = message.remote_ime_key_inject.text_field_status
        field.counter_field, field.value = counter, value
        self._handle_message(message.SerializeToString())

    def sent_text(self) -> list[str]:
        return [
            RemoteMessage.FromString(frame)
            .remote_ime_batch_edit.edit_info[0]
            .text_field_status.value
            for frame in self.buffer.frames[1::2]
        ]


class _BufferedLibrary(FakeLibrary):
    async def async_connect(self) -> None:
        self.protocol = _BufferedProtocol()
        # Só o adaptador lê o campo privado. As outras funções do duplo seguem iguais.
        self._remote_message_protocol = cast(FakeProtocol, self.protocol)


@asynccontextmanager
async def _buffered_ime(
    tmp_path: Path, *, report_initial: bool = True
) -> AsyncIterator[tuple[TextReconciler, TvSessionManager, _BufferedLibrary]]:
    library = _BufferedLibrary()
    adapter = duplo_adapter(tmp_path, library)
    manager = TvSessionManager(SystemClock(), adapter)
    editor = TextReconciler(manager, remote_connected=lambda: adapter.connected)
    manager.on_session_opening(editor.forget_session)
    adapter.on_available(lambda available: None if available else editor.forget_session())
    adapter.on_text_field(editor.observe_field)
    await manager.wake()
    if report_initial:
        library.protocol.report("")
    try:
        yield editor, manager, library
    finally:
        await manager.aclose()


@pytest.mark.parametrize("first_echo", [False, True])
async def test_losing_buffered_ime_does_not_claim_or_repeat_unconfirmed_text(
    tmp_path: Path, first_echo: bool
) -> None:
    async with _buffered_ime(tmp_path) as (editor, _manager, library):
        before = library.protocol
        await editor.set_text("é")
        await editor.set_text("éá")
        assert before.sent_text() == ["é", "á"]
        if first_echo:
            before.report("é", sequence=2)
        before.buffer.abort()
        before.report("éá", sequence=30)  # o protocolo antigo ainda tem seu callback
        # Aqui o Future da biblioteca já resolveu, mas o vigia ainda não rodou.
        with pytest.raises(TvSessionError) as caught:
            await editor.set_text("éá")
        assert caught.value.may_have_sent
        assert library.protocol is not before
        assert library.protocol.sent_text() == []
        # Relato de antes da queda entregue depois da reconexão, com contador menor que o último:
        # quem o produziu foi a conexão antiga, então não confirma o texto.
        before.report("éá", sequence=1)
        with pytest.raises(TvSessionError):
            await editor.set_text("éá")
        assert library.protocol.sent_text() == []
        library.protocol.report("dono", sequence=3)
        with pytest.raises(TvSessionError):
            await editor.set_text("éá")
        assert library.protocol.sent_text() == []
        library.protocol.report("é" if first_echo else "", sequence=4)
        await editor.set_text("éá")
        assert library.protocol.sent_text() == (["á"] if first_echo else ["éá"])


async def test_a_reset_ime_counter_after_a_reconnect_still_confirms_the_same_field(
    tmp_path: Path,
) -> None:
    async with _buffered_ime(tmp_path) as (editor, manager, library):
        before = library.protocol
        await editor.set_text("éá")
        before.report("é", sequence=30)  # sequência alta, da sessão que vai cair
        before.buffer.abort()
        await manager.wake()
        assert library.protocol is not before
        # Mesmo contador de campo, contador de IME reiniciado e menor que o salvo.
        library.protocol.report("éá", sequence=2)
        await editor.set_text("éá")
        assert library.protocol.sent_text() == []


async def test_a_new_connection_repeating_the_last_ime_counter_does_not_confirm(
    tmp_path: Path,
) -> None:
    """Limitação aceita: um contador reiniciado que coincide com o último visto fica em dúvida.

    Na conexão nova o valor igual ao último relato de antes da queda não se distingue da repetição
    dele. Na dúvida não confirma: a TV fica inalcançável para este texto, sem apagar nem repetir.
    """
    async with _buffered_ime(tmp_path) as (editor, manager, library):
        before = library.protocol
        await editor.set_text("éá")
        before.report("é", sequence=5)
        before.buffer.abort()
        await manager.wake()
        library.protocol.report("éá", sequence=5)
        with pytest.raises(TvSessionError) as caught:
            await editor.set_text("éá")
        assert caught.value.code == TV_UNREACHABLE
        assert library.protocol.sent_text() == []
        library.protocol.report("éá", sequence=6)
        await editor.set_text("éá")
        assert library.protocol.sent_text() == []


async def test_full_field_echo_confirms_buffered_ime_before_a_drop(tmp_path: Path) -> None:
    async with _buffered_ime(tmp_path) as (editor, manager, library):
        await editor.set_text("é")
        library.protocol.report("é", sequence=2)
        library.protocol.buffer.abort()
        await manager.wake()
        await editor.set_text("é")
        assert library.protocol.sent_text() == []


@pytest.mark.parametrize("fresh", [False, True])
async def test_field_echo_after_deletes_confirms_the_current_ime_value(
    tmp_path: Path, fresh: bool
) -> None:
    async with _buffered_ime(tmp_path) as (editor, manager, library):
        await editor.set_text("éá")
        await editor.set_text("éáõ")
        assert library.protocol.sent_text() == ["éá", "õ"]
        await editor.set_text("é")
        assert library.sent == [("KEYCODE_DEL", "SHORT")] * 2

        library.protocol.report("é", sequence=2 if fresh else 1)
        library.protocol.buffer.abort()
        await manager.wake()
        library.sent.clear()
        if fresh:
            await editor.set_text("")
            assert library.sent == [("KEYCODE_DEL", "SHORT")]
        else:
            with pytest.raises(TvSessionError):
                await editor.set_text("")
            assert library.sent == []
        assert library.protocol.sent_text() == []


async def test_a_new_field_does_not_keep_uncertainty_from_buffered_ime(tmp_path: Path) -> None:
    async with _buffered_ime(tmp_path) as (editor, manager, library):
        await editor.set_text("anterior")
        before = library.protocol
        before.buffer.abort()
        await manager.wake()
        library.protocol.report("dono", counter=2)
        before.report("anterior", sequence=3)  # eco atrasado da conexão que caiu
        await editor.set_text("dono")
        await editor.set_text("dono!")
        assert library.protocol.sent_text() == ["!"]


async def test_an_empty_unknown_field_does_not_authorize_repeating_buffered_ime(
    tmp_path: Path,
) -> None:
    async with _buffered_ime(tmp_path, report_initial=False) as (editor, manager, library):
        await editor.set_text("anterior")
        library.protocol.report("outra coisa", counter=7)
        library.protocol.buffer.abort()
        await manager.wake()
        library.protocol.report("", counter=7, sequence=2)
        with pytest.raises(TvSessionError):
            await editor.set_text("anterior")
        assert library.protocol.sent_text() == []

        # Conferir o valor completo de um campo desconhecido permite retomar sem reenvio.
        library.protocol.report("anterior", counter=7, sequence=3)
        await editor.set_text("anterior")
        assert library.protocol.sent_text() == []


async def test_buffered_ime_recovery_revalidates_focus_before_dispatch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with _buffered_ime(tmp_path) as (editor, manager, library):
        await editor.set_text("éá")
        library.protocol.buffer.abort()
        await manager.wake()
        library.protocol.report("é", sequence=2)
        send_text = manager.send_text

        async def switch_focus(text: str, *, validate: Callable[[], None] | None = None) -> None:
            library.protocol.report("dono", counter=2, sequence=3)
            await send_text(text, validate=validate)

        monkeypatch.setattr(manager, "send_text", switch_focus)
        with pytest.raises(TvSessionError) as caught:
            await editor.set_text("éá")
        assert caught.value.code == "text_resync_abandoned"
        assert library.protocol.sent_text() == []
