"""A chave da conexão com o ajudante: ilegível na troca, a conexão em uso continua; e, enquanto a
chave está em uso, nenhum outro programa a abre só para si."""

import ctypes
import sys
from pathlib import Path
from typing import Any

import pytest

from tests.secure_desktop_test_helpers import SECRET, FakeDesktop, LoopChannel, _session
from tests.test_secure_desktop_win32 import SID, secrets_folder, windows_only
from uniover_agent.adapters import secure_desktop_client as bridge
from uniover_agent.adapters import secure_desktop_windows as win
from uniover_agent.core.pc.secure_desktop import SECRET_BYTES, InputEvent

__all__ = ["secrets_folder"]

EVENT = InputEvent("keyboard", 0)
SHARING_VIOLATION = 32


class Rig:
    """Um ajudante em memória, o relógio e a chave, que pode ficar ilegível ou errada."""

    def __init__(self) -> None:
        self.now = 0.0
        self.desktop = FakeDesktop()
        self.opened: list[LoopChannel] = []
        self.open_at_most = 0
        self.attempts = 0
        self.readable = True
        self.secret = SECRET
        self.changes = 0
        self.client = bridge.BrokerClient(self.open, monotonic=lambda: self.now)
        self.client.on_session = self._changed

    def _changed(self) -> None:
        self.changes += 1

    def open(self) -> tuple[LoopChannel, bytes]:
        self.attempts += 1
        if not self.readable:
            raise PermissionError
        self.opened.append(LoopChannel(_session(self.desktop)))
        self.open_at_most = max(self.open_at_most, sum(not c.closed for c in self.opened))
        return self.opened[-1], self.secret

    @property
    def closed(self) -> list[bool]:
        return [channel.closed for channel in self.opened]


def test_an_unreadable_key_at_renewal_keeps_the_connection_in_use() -> None:
    rig = Rig()
    assert rig.client.send([EVENT]) == 1
    rig.readable = False
    rig.now += bridge.RENEW_SECONDS
    assert rig.client.send([EVENT]) == 1
    assert rig.client.send([EVENT]) == 1
    assert rig.closed == [False]
    assert rig.attempts == 2
    assert rig.changes == 1  # a mesma conexão: nada mudou para quem acompanha

    rig.readable = True
    rig.now += bridge.RENEW_SECONDS
    assert rig.client.send([EVENT]) == 1
    assert rig.closed == [True, False]
    assert len(rig.desktop.sent) == 4


def test_a_refused_greeting_at_renewal_keeps_the_connection_in_use() -> None:
    rig = Rig()
    assert rig.client.send([EVENT]) == 1
    rig.secret = b"\x01" * SECRET_BYTES
    rig.now += bridge.RENEW_SECONDS
    assert rig.client.send([EVENT]) == 1
    assert rig.closed == [False, True]


def test_a_renewal_holds_one_extra_connection_and_only_for_a_moment() -> None:
    rig = Rig()
    assert rig.client.send([EVENT]) == 1
    rig.now += bridge.RENEW_SECONDS
    assert rig.client.send([EVENT]) == 1
    assert rig.open_at_most == 2
    assert rig.closed == [True, False]


def test_a_failed_renewal_waits_before_the_next_try() -> None:
    rig = Rig()
    link = bridge._Link(rig.open, bridge.RETRY_SECONDS, lambda: rig.now)
    link.greet()
    rig.readable = False
    rig.now += bridge.RENEW_SECONDS
    link.greet()
    link.greet()
    assert rig.attempts == 2
    rig.now += bridge.RETRY_SECONDS
    link.greet()
    assert rig.attempts == 3
    assert rig.closed == [False]


def _open_alone(path: Path) -> int:
    """Abre para leitura sem dividir com ninguém; devolve o erro do Windows, 0 se conseguiu."""
    handle = win._kernel32.CreateFileW(str(path), 0x80000000, 0, None, 3, 0, None)
    if handle == win.INVALID_HANDLE:
        return int(ctypes.get_last_error()) if sys.platform == "win32" else -1
    win._kernel32.CloseHandle(handle)
    return 0


@windows_only
def test_the_key_in_use_cannot_be_opened_exclusively(secrets_folder: Path) -> None:
    value = win.write_secret(7, SID, secrets_folder)
    path = secrets_folder / "session-7.key"
    assert _open_alone(path) == SHARING_VIOLATION
    assert win.read_secret(7, secrets_folder) == value


@windows_only
def test_a_key_without_a_held_read_is_logged_by_session(
    secrets_folder: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    create = win._kernel32.CreateFileW

    def refuse_the_read(*args: Any) -> Any:
        if args[1] == 0x80000000:  # a leitura mantida: um arquivo que não existe dá o erro 2
            return create(f"{args[0]}.missing", *args[1:])
        return create(*args)

    monkeypatch.setattr(win._kernel32, "CreateFileW", refuse_the_read)
    value = win.write_secret(7, SID, secrets_folder)

    assert win.read_secret(7, secrets_folder) == value
    [record] = caplog.records
    assert record.getMessage() == "sessão 7: chave sem leitura mantida (erro 2)"
    assert record.exc_info is None
    assert value.hex() not in caplog.text
    assert repr(value) not in caplog.text


@windows_only
def test_the_held_key_can_still_be_removed_and_replaced(secrets_folder: Path) -> None:
    first = win.write_secret(7, SID, secrets_folder)
    path = secrets_folder / "session-7.key"
    second = win.write_secret(7, SID, secrets_folder)
    assert second != first
    assert [entry.name for entry in secrets_folder.iterdir()] == [path.name]
    assert _open_alone(path) == SHARING_VIOLATION
    path.unlink()  # como o serviço ao parar e a desinstalação
    assert list(secrets_folder.iterdir()) == []
