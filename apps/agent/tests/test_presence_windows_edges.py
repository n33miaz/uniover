"""Edge cases and failures of `presence_windows` that the other tests do not cover.

Nothing here touches the real WTS or kernel32 APIs: both DLLs are fakes (`_FakeKernel`, `_FakeWts`),
so the tests run the same on Windows and on Linux.
"""

import ctypes
import sys
from collections.abc import Callable
from ctypes import wintypes
from typing import Any

import pytest

from uniover_agent.adapters import presence_windows as pw
from uniover_agent.adapters.single_instance import slug_mutex_name

AGENT_ID = "11111111-2222-3333-4444-555555555555"


_Info = tuple[int, int, str, int | None, int | None]


class _Fn:
    """A DLL function: accepts `argtypes`/`restype` and delegates to a replaceable `impl`."""

    def __init__(self, impl: Callable[..., Any]) -> None:
        self.impl = impl
        self.argtypes: Any = None
        self.restype: Any = None

    def __call__(self, *args: Any) -> Any:
        return self.impl(*args)


class _FakeKernel:
    def __init__(self, tick: int = 0, mutexes: dict[str, int] | None = None) -> None:
        self.tick = tick
        self.mutexes = mutexes or {}
        self.opened: list[tuple[int, bool, str]] = []
        self.closed: list[Any] = []
        self.last_error = 0
        self.GetTickCount64 = _Fn(self._get_tick)
        self.OpenMutexW = _Fn(self._open)
        self.CloseHandle = _Fn(self._close)

    def _get_tick(self) -> int:
        return self.tick

    def _open(self, access: int, inherit: bool, name: str) -> int | None:
        self.opened.append((access, inherit, name))
        error = self.mutexes.get(name, 2)
        if error == 0:
            return 1234
        self.last_error = error
        return None

    def _close(self, handle: Any) -> None:
        self.closed.append(handle)


class _FakeWts:
    """Keeps the buffers alive and writes through the `byref` arguments like the real API."""

    def __init__(self) -> None:
        self.sessions: list[tuple[int, int]] = []
        self.infos: dict[int, _Info] = {}
        self.enumerate_ok = True
        self.query_ok: set[int] | None = None
        self.freed: list[Any] = []
        self.keep: list[Any] = []
        self.WTSEnumerateSessionsW = _Fn(self._enumerate)
        self.WTSQuerySessionInformationW = _Fn(self._query)
        self.WTSFreeMemory = _Fn(self.freed.append)

    def _enumerate(self, _server: Any, _r: int, _v: int, listing: Any, count: Any) -> bool:
        if not self.enumerate_ok:
            return False
        array = (pw._WtsSessionInfo * max(len(self.sessions), 1))()
        for i, (session_id, state) in enumerate(self.sessions):
            array[i].SessionId = session_id
            array[i].State = state
        self.keep.append(array)
        listing._obj.contents = array[0]
        count._obj.value = len(self.sessions)
        return True

    def _query(self, _server: Any, session_id: int, kind: int, buffer: Any, size: Any) -> bool:
        assert kind == pw._WTS_SESSION_INFO_EX
        if self.query_ok is not None and session_id not in self.query_ok:
            return False
        state, flags, user, level, forced_size = self.infos[session_id]
        info = pw._WtsInfoEx()
        info.Level = level if level is not None else 1
        info.Data.SessionId = session_id
        info.Data.SessionState = state
        info.Data.SessionFlags = flags
        info.Data.UserName = user
        self.keep.append(info)
        buffer._obj.value = ctypes.addressof(info)
        size._obj.value = forced_size if forced_size is not None else ctypes.sizeof(info)
        return True


def _probe(
    monkeypatch: pytest.MonkeyPatch, kernel: _FakeKernel, wts: _FakeWts, last_error: int = 0
) -> pw.WindowsPcProbe:
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(
        ctypes, "get_last_error", lambda: last_error or kernel.last_error, raising=False
    )
    if not hasattr(ctypes, "WinError"):

        def _win_error(code: int | None = None, descr: str | None = None) -> OSError:
            return OSError(None, descr or "", None, code)

        monkeypatch.setattr(ctypes, "WinError", _win_error, raising=False)
    dlls = {"kernel32": kernel, "wtsapi32": wts}
    monkeypatch.setattr(ctypes, "WinDLL", lambda name, **_: dlls[name], raising=False)
    return pw.WindowsPcProbe(AGENT_ID)


def _info(
    state: int = 0,
    flags: int = 1,
    user: str = "alice",
    level: int | None = 1,
    size: int | None = None,
) -> _Info:
    return (state, flags, user, level, size)


# ---- pure helpers -----------------------------------------------------------------------------


@pytest.mark.parametrize("session_id", [0, 1, 2**31, 4294967295])
def test_session_object_name_has_no_local_prefix_for_any_session_id(session_id: int) -> None:
    name = pw.session_object_name(session_id, AGENT_ID)
    assert name.startswith(f"Session\\{session_id}\\")
    assert "Local\\" not in name
    assert name.endswith(slug_mutex_name(AGENT_ID).removeprefix("Local\\"))


@pytest.mark.parametrize("error", [1, 4, 6, 32, 87, 1450, -1, 2**32])
def test_classify_open_treats_any_other_error_as_unknown(error: int) -> None:
    assert pw.classify_open(error, None) is None
    assert pw.classify_open(error, 5) is None


@pytest.mark.parametrize("control", [0, 1, 2, 3, 87, None])
def test_classify_open_access_denied_is_existence_unless_control_is_denied(
    control: int | None,
) -> None:
    assert pw.classify_open(5, control) is True


def test_classify_open_ignores_the_control_when_the_open_succeeded_or_was_not_found() -> None:
    assert pw.classify_open(None, 5) is True
    assert pw.classify_open(2, 5) is False
    assert pw.classify_open(3, 5) is False


@pytest.mark.parametrize("flags", [2, 3, 2**31 - 1, -(2**31), 256])
def test_lock_state_unknown_flag_values(flags: int) -> None:
    assert pw.lock_state(flags) is None


# ---- construction -----------------------------------------------------------------------------


def test_constructor_refuses_a_non_windows_platform(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    with pytest.raises(OSError, match="Windows"):
        pw.WindowsPcProbe(AGENT_ID)


def test_constructor_declares_signatures_on_both_dlls(monkeypatch: pytest.MonkeyPatch) -> None:
    class _Attr:
        argtypes: Any = None
        restype: Any = None

    class _Dll:
        def __init__(self) -> None:
            self.attrs: dict[str, _Attr] = {}

        def __getattr__(self, name: str) -> _Attr:
            return self.attrs.setdefault(name, _Attr())

    kernel, wts = _Dll(), _Dll()
    monkeypatch.setattr(sys, "platform", "win32")
    dlls = {"kernel32": kernel, "wtsapi32": wts}
    seen: list[tuple[str, bool]] = []

    def _win_dll(name: str, **kwargs: Any) -> Any:
        seen.append((name, kwargs.get("use_last_error", False)))
        return dlls[name]

    monkeypatch.setattr(ctypes, "WinDLL", _win_dll, raising=False)
    pw.WindowsPcProbe(AGENT_ID)
    assert seen == [("kernel32", True), ("wtsapi32", True)]
    assert kernel.attrs["GetTickCount64"].restype is ctypes.c_uint64
    assert kernel.attrs["OpenMutexW"].argtypes == (wintypes.DWORD, wintypes.BOOL, wintypes.LPCWSTR)
    assert kernel.attrs["OpenMutexW"].restype is wintypes.HANDLE
    assert wts.attrs["WTSEnumerateSessionsW"].restype is wintypes.BOOL
    assert wts.attrs["WTSQuerySessionInformationW"].restype is wintypes.BOOL
    assert wts.attrs["WTSFreeMemory"].restype is None


# ---- uptime -----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("ticks", "seconds"),
    [
        (0, 0),
        (999, 0),
        (1000, 1),
        (1999, 1),
        (2**32 + 5000, (2**32 + 5000) // 1000),
        (2**63, 2**63 // 1000),
    ],
)
def test_uptime_truncates_milliseconds_and_survives_the_32_bit_wrap(
    monkeypatch: pytest.MonkeyPatch, ticks: int, seconds: int
) -> None:
    probe = _probe(monkeypatch, _FakeKernel(tick=ticks), _FakeWts())
    assert probe.uptime_seconds() == seconds


# ---- user_sessions ----------------------------------------------------------------------------


def test_enumeration_failure_raises_with_the_last_error(monkeypatch: pytest.MonkeyPatch) -> None:
    wts = _FakeWts()
    wts.enumerate_ok = False
    probe = _probe(monkeypatch, _FakeKernel(), wts, last_error=1722)
    with pytest.raises(OSError) as raised:
        probe.user_sessions()
    assert getattr(raised.value, "winerror", None) in {1722, None}
    assert wts.freed == []


def test_no_sessions_returns_an_empty_list_and_frees_the_listing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    wts = _FakeWts()
    probe = _probe(monkeypatch, _FakeKernel(), wts)
    assert probe.user_sessions() == []
    assert len(wts.freed) == 1


def test_session_zero_is_skipped_without_being_queried(monkeypatch: pytest.MonkeyPatch) -> None:
    wts = _FakeWts()
    wts.sessions = [(0, 0), (2, 0)]
    wts.infos = {2: _info()}
    queried: list[int] = []
    original = wts._query

    def _spy(server: Any, session_id: int, *rest: Any) -> bool:
        queried.append(session_id)
        return original(server, session_id, *rest)

    wts.WTSQuerySessionInformationW.impl = _spy
    sessions = _probe(monkeypatch, _FakeKernel(), wts).user_sessions()
    assert [s.session_id for s in sessions] == [2]
    assert queried == [2]


def test_sessions_report_active_disconnected_and_lock_state(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    wts = _FakeWts()
    wts.sessions = [(1, 0), (2, 4), (3, 0)]
    wts.infos = {1: _info(0, 0), 2: _info(4, 1), 3: _info(0, 99)}
    sessions = _probe(monkeypatch, _FakeKernel(), wts).user_sessions()
    assert [(s.session_id, s.active, s.locked) for s in sessions] == [
        (1, True, True),
        (2, False, False),
        (3, True, None),
    ]


@pytest.mark.parametrize("state", [1, 2, 3, 5, 6, 7, 8, 9, -1])
def test_sessions_in_other_wts_states_are_ignored(
    monkeypatch: pytest.MonkeyPatch, state: int
) -> None:
    wts = _FakeWts()
    wts.sessions = [(1, state)]
    wts.infos = {1: _info(state)}
    assert _probe(monkeypatch, _FakeKernel(), wts).user_sessions() == []


def test_a_session_without_a_user_name_is_ignored(monkeypatch: pytest.MonkeyPatch) -> None:
    wts = _FakeWts()
    wts.sessions = [(1, 0), (2, 0)]
    wts.infos = {1: _info(user=""), 2: _info(user="bob")}
    sessions = _probe(monkeypatch, _FakeKernel(), wts).user_sessions()
    assert [s.session_id for s in sessions] == [2]


def test_a_failed_query_skips_only_that_session(monkeypatch: pytest.MonkeyPatch) -> None:
    wts = _FakeWts()
    wts.sessions = [(1, 0), (2, 0)]
    wts.infos = {1: _info(), 2: _info()}
    wts.query_ok = {2}
    sessions = _probe(monkeypatch, _FakeKernel(), wts).user_sessions()
    assert [s.session_id for s in sessions] == [2]


def test_a_short_buffer_is_refused_and_still_freed(monkeypatch: pytest.MonkeyPatch) -> None:
    wts = _FakeWts()
    wts.sessions = [(1, 0)]
    wts.infos = {1: _info(size=ctypes.sizeof(pw._WtsInfoEx) - 1)}
    assert _probe(monkeypatch, _FakeKernel(), wts).user_sessions() == []
    # one free for the listing and one for the refused buffer
    assert len(wts.freed) == 2


def test_a_zero_size_buffer_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    wts = _FakeWts()
    wts.sessions = [(1, 0)]
    wts.infos = {1: _info(size=0)}
    assert _probe(monkeypatch, _FakeKernel(), wts).user_sessions() == []


@pytest.mark.parametrize("level", [0, 2, 3, 4294967295])
def test_an_unexpected_info_level_is_refused_and_freed(
    monkeypatch: pytest.MonkeyPatch, level: int
) -> None:
    wts = _FakeWts()
    wts.sessions = [(1, 0)]
    wts.infos = {1: _info(level=level)}
    assert _probe(monkeypatch, _FakeKernel(), wts).user_sessions() == []
    assert len(wts.freed) == 2


def test_a_bigger_than_needed_buffer_is_accepted(monkeypatch: pytest.MonkeyPatch) -> None:
    wts = _FakeWts()
    wts.sessions = [(1, 0)]
    wts.infos = {1: _info(size=ctypes.sizeof(pw._WtsInfoEx) + 512)}
    assert len(_probe(monkeypatch, _FakeKernel(), wts).user_sessions()) == 1


def test_the_info_is_copied_before_the_buffer_is_freed(monkeypatch: pytest.MonkeyPatch) -> None:
    wts = _FakeWts()
    wts.sessions = [(7, 0)]
    wts.infos = {7: _info(user="carol")}
    probe = _probe(monkeypatch, _FakeKernel(), wts)
    info = probe._info(7)
    assert info is not None
    assert info.UserName == "carol"
    assert info.SessionId == 7
    assert len(wts.freed) == 1


def test_info_returns_none_without_freeing_when_the_query_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    wts = _FakeWts()
    wts.infos = {9: _info()}
    wts.query_ok = set()
    assert _probe(monkeypatch, _FakeKernel(), wts)._info(9) is None
    assert wts.freed == []


# ---- agent_running ----------------------------------------------------------------------------


def _name(session_id: int) -> str:
    return pw.session_object_name(session_id, AGENT_ID)


def test_agent_running_true_when_the_mutex_opens_and_the_handle_is_closed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kernel = _FakeKernel(mutexes={_name(3): 0})
    assert _probe(monkeypatch, kernel, _FakeWts()).agent_running(3) is True
    assert kernel.closed == [1234]
    assert kernel.opened == [(pw._SYNCHRONIZE, False, _name(3))]


@pytest.mark.parametrize("error", [2, 3])
def test_agent_running_false_when_the_mutex_is_missing_without_a_control_probe(
    monkeypatch: pytest.MonkeyPatch, error: int
) -> None:
    kernel = _FakeKernel(mutexes={_name(3): error})
    assert _probe(monkeypatch, kernel, _FakeWts()).agent_running(3) is False
    assert len(kernel.opened) == 1
    assert kernel.closed == []


def test_agent_running_true_on_access_denied_when_the_control_name_is_not_found(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kernel = _FakeKernel(mutexes={_name(3): 5})
    assert _probe(monkeypatch, kernel, _FakeWts()).agent_running(3) is True
    assert len(kernel.opened) == 2
    control = kernel.opened[1][2]
    assert control.startswith("Session\\3\\UniOver-Probe-")
    assert len(control.rsplit("-", 1)[1]) == 16


def test_agent_running_unknown_when_even_the_control_name_is_denied(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kernel = _FakeKernel(mutexes={_name(3): 5})

    original = kernel._open

    def _deny_all(access: int, inherit: bool, name: str) -> int | None:
        original(access, inherit, name)
        kernel.last_error = 5
        return None

    kernel.OpenMutexW.impl = _deny_all
    assert _probe(monkeypatch, kernel, _FakeWts()).agent_running(3) is None
    assert len(kernel.opened) == 2


def test_agent_running_control_name_is_random_per_call(monkeypatch: pytest.MonkeyPatch) -> None:
    kernel = _FakeKernel(mutexes={_name(3): 5})
    probe = _probe(monkeypatch, kernel, _FakeWts())
    probe.agent_running(3)
    probe.agent_running(3)
    controls = [name for _, _, name in kernel.opened if "UniOver-Probe-" in name]
    assert len(controls) == 2
    assert controls[0] != controls[1]


@pytest.mark.parametrize("error", [1, 6, 87, 1450])
def test_agent_running_unknown_on_unexpected_errors(
    monkeypatch: pytest.MonkeyPatch, error: int
) -> None:
    kernel = _FakeKernel(mutexes={_name(3): error})
    assert _probe(monkeypatch, kernel, _FakeWts()).agent_running(3) is None
    assert len(kernel.opened) == 1


def test_open_error_reports_none_on_success_and_the_last_error_on_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kernel = _FakeKernel(mutexes={"ok": 0, "bad": 1314})
    probe = _probe(monkeypatch, kernel, _FakeWts())
    assert probe._open_error("ok") is None
    assert probe._open_error("bad") == 1314


def test_open_error_never_leaks_a_handle_on_failure(monkeypatch: pytest.MonkeyPatch) -> None:
    kernel = _FakeKernel(mutexes={"bad": 2})
    _probe(monkeypatch, kernel, _FakeWts())._open_error("bad")
    assert kernel.closed == []
