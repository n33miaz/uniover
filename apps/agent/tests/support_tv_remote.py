"""Apoio dos testes do Remote v2: adaptador contra a TV falsa e o duplo da biblioteca."""

import asyncio
from collections.abc import Callable
from pathlib import Path
from typing import Any, Protocol, cast

from androidtvremote2 import AndroidTVRemote, VolumeInfo
from androidtvremote2.remotemessage_pb2 import RemoteMessage

from uniover_agent.adapters.tv_remote_v2 import AndroidTvRemoteV2, RemoteClient

from .support_tv import write_certificate


class _RemoteMessageProtocol(Protocol):
    ime_counter: int
    ime_field_counter: int

    def _send_message(self, message: RemoteMessage, should_debug_log: bool = True) -> None: ...


class _ClientWithRemoteMessageProtocol(Protocol):
    _remote_message_protocol: _RemoteMessageProtocol


def remote_message_protocol(adapter: AndroidTvRemoteV2) -> _RemoteMessageProtocol:
    client = adapter._client
    assert client is not None
    # A biblioteca expõe este protocolo privado, fora do contrato público `RemoteClient`.
    return cast(_ClientWithRemoteMessageProtocol, client)._remote_message_protocol


def real_factory(port: int) -> Callable[[str, str, str, str], RemoteClient]:
    def build(name: str, certfile: str, keyfile: str, host: str) -> RemoteClient:
        return AndroidTVRemote(name, certfile, keyfile, "127.0.0.1", api_port=port)

    return build


def make_adapter(tmp_path: Path, port: int, **kwargs: Any) -> AndroidTvRemoteV2:
    cert_dir = tmp_path / "cert"
    write_certificate(cert_dir, "UniOver")
    return AndroidTvRemoteV2(
        "127.0.0.1", "UniOver", cert_dir, client_factory=real_factory(port), **kwargs
    )


async def eventually(condition: Callable[[], bool], seconds: float = 3.0) -> None:
    for _ in range(int(seconds / 0.01)):
        if condition():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("a condição não ficou verdadeira a tempo")


class FakeLibrary:
    """Duplo de `AndroidTVRemote` para os caminhos que a TV falsa não reproduz."""

    def __init__(self, connect_error: Exception | None = None) -> None:
        self.connect_error = connect_error
        self.send_error: Exception | None = None
        self.disconnects = 0
        self.sent: list[tuple[int | str, int | str]] = []
        self.texts: list[str] = []
        self._volume: list[Callable[[VolumeInfo], None]] = []
        self._app: list[Callable[[str], None]] = []
        self._power: list[Callable[[bool], None]] = []
        self._remote_message_protocol = FakeProtocol(self)

    def add_is_on_updated_callback(self, callback: Callable[[bool], None]) -> None:
        self._power.append(callback)

    def add_current_app_updated_callback(self, callback: Callable[[str], None]) -> None:
        self._app.append(callback)

    def add_volume_info_updated_callback(self, callback: Callable[[VolumeInfo], None]) -> None:
        self._volume.append(callback)

    async def async_connect(self) -> None:
        if self.connect_error is not None:
            raise self.connect_error

    def disconnect(self) -> None:
        self.disconnects += 1

    def send_key_command(self, key_code: int | str, direction: int | str = "SHORT") -> None:
        if self.send_error is not None:
            raise self.send_error
        self.sent.append((key_code, direction))

    def send_launch_app_command(self, app_link_or_app_id: str) -> None:
        if self.send_error is not None:
            raise self.send_error

    def send_text(self, text: str) -> None:
        if self.send_error is not None:
            raise self.send_error
        self.texts.append(text)


class FakeProtocol:
    """Parte privada da biblioteca que o adaptador acessa para montar o lote IME."""

    def __init__(self, library: FakeLibrary) -> None:
        self._library = library
        self.ime_counter = 0
        self.ime_field_counter = 0
        self.idle_resets = 0
        self.messages: list[RemoteMessage] = []
        self.transport: _ClosingTransport | None = None
        self._handle_message: Callable[[bytes], None] = lambda raw: None

    def _send_message(self, message: RemoteMessage, should_debug_log: bool = True) -> None:
        del should_debug_log
        if self._library.send_error is not None:
            raise self._library.send_error
        copied = RemoteMessage()
        copied.CopyFrom(message)
        self.messages.append(copied)

    def _reset_idle_disconnect_task(self) -> None:
        self.idle_resets += 1


class _ClosingTransport:
    def is_closing(self) -> bool:
        return True


def duplo_adapter(tmp_path: Path, library: FakeLibrary) -> AndroidTvRemoteV2:
    write_certificate(tmp_path, "UniOver")
    return AndroidTvRemoteV2("10.0.0.4", "UniOver", tmp_path, client_factory=lambda *_args: library)
