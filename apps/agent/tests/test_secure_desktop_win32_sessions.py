"""Ponte do desktop seguro, Win32: a leitura das sessões do computador (quem está conectado)."""

from __future__ import annotations

import ctypes
from typing import Any

import pytest

from tests.test_secure_desktop_win32 import ERROR_ACCESS_DENIED, _own_session, windows_only
from uniover_agent.adapters import secure_desktop_windows as win
from uniover_agent.core.pc.prelogon import SessionReading, SessionState, signed_in


class FakeSessions:
    """`wtsapi32` with a session list of its own; `names` maps a session to its user, or to `None`
    when Windows refuses to read it."""

    def __init__(self, states: dict[int, int], names: dict[int, str | None]) -> None:
        self.names = names
        self.asked: list[int] = []
        self.freed = 0
        self._rows = (win._SessionInfo * max(len(states), 1))()
        for row, (session, state) in zip(self._rows, states.items(), strict=False):
            row.SessionId, row.State = session, state
        self._count = len(states)
        self._texts: list[Any] = []

    def WTSEnumerateSessionsW(  # noqa: N802 - nome do Win32
        self, _server: Any, _reserved: int, _version: int, out: Any, count: Any
    ) -> int:
        if not self._count:
            ctypes.set_last_error(ERROR_ACCESS_DENIED)
            return 0
        out._obj.contents = self._rows[0]
        count._obj.value = self._count
        return 1

    def WTSQuerySessionInformationW(  # noqa: N802 - nome do Win32
        self, _server: Any, session: int, kind: int, out: Any, size: Any
    ) -> int:
        assert kind == 5  # WTSUserName
        self.asked.append(session)
        name = self.names[session]
        if name is None:
            ctypes.set_last_error(ERROR_ACCESS_DENIED)
            return 0
        text = ctypes.create_unicode_buffer(name)
        self._texts.append(text)
        out._obj.value = ctypes.addressof(text)
        size._obj.value = ctypes.sizeof(text)
        return 1

    def WTSFreeMemory(self, _memory: Any) -> None:  # noqa: N802 - nome do Win32
        self.freed += 1


@windows_only
def test_every_session_is_read_but_the_services_one(monkeypatch: pytest.MonkeyPatch) -> None:
    api = FakeSessions({0: 4, 1: 1, 2: 4, 65536: 6}, {1: "", 2: "ana", 65536: ""})
    monkeypatch.setattr(win, "_wtsapi32", api)
    assert win.read_sessions() == [
        SessionReading(SessionState.CONNECTED, False),
        SessionReading(SessionState.DISCONNECTED, True),
        SessionReading(SessionState.LISTENING, False),
    ]
    assert api.asked == [1, 2, 65536]
    assert api.freed == 4  # três nomes e a lista


@windows_only
def test_a_failed_reading_of_one_session_is_not_nobody(monkeypatch: pytest.MonkeyPatch) -> None:
    api = FakeSessions({0: 4, 1: 1, 2: 1}, {1: "", 2: None})
    monkeypatch.setattr(win, "_wtsapi32", api)
    readings = win.read_sessions()
    assert readings == [
        SessionReading(SessionState.CONNECTED, False),
        SessionReading(SessionState.CONNECTED, None),
    ]
    assert signed_in(readings) is None
    assert api.freed == 2  # um nome e a lista


@windows_only
def test_a_failed_session_list_is_not_an_empty_one(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(win, "_wtsapi32", FakeSessions({}, {}))
    assert win.read_sessions() is None


@windows_only
def test_the_real_session_of_this_test_counts_as_signed_in() -> None:
    if _own_session() == 0:
        pytest.skip("a sessão dos serviços não conta")
    assert signed_in(win.read_sessions()) is True


@windows_only
def test_active_console_session_is_the_console_one() -> None:
    assert win.active_console_session() == ctypes.windll.kernel32.WTSGetActiveConsoleSessionId()
