"""Ponte do desktop seguro, Win32: o lançamento do ajudante (partes puras e Win32 falso)."""

from __future__ import annotations

import ctypes
from typing import Any

import pytest

from tests.test_secure_desktop_win32 import ERROR_ACCESS_DENIED, SID, windows_only
from uniover_agent.adapters import secure_desktop_windows as win
from uniover_agent.core.pc.secure_desktop import NO_SESSION

# --- lançamento do ajudante: partes puras ----------------------------------------------------

CREATE_BREAKAWAY_FROM_JOB = 0x01000000
CREATE_NEW_CONSOLE = 0x10
JOB_BREAKAWAY_OK = 0x800
JOB_SILENT_BREAKAWAY_OK = 0x1000


def test_helper_is_born_suspended_on_the_secure_desktop_without_a_window() -> None:
    assert win.HELPER_DESKTOP == "winsta0\\winlogon"
    assert win.HELPER_CREATION_FLAGS == 0x4 | 0x08000000 | 0x400
    assert not win.HELPER_CREATION_FLAGS & (CREATE_BREAKAWAY_FROM_JOB | CREATE_NEW_CONSOLE)


def test_the_job_kills_on_close_and_lets_nothing_break_away() -> None:
    assert win.JOB_LIMIT_FLAGS == 0x2000
    assert not win.JOB_LIMIT_FLAGS & (JOB_BREAKAWAY_OK | JOB_SILENT_BREAKAWAY_OK)


def test_the_helper_keeps_only_the_traverse_privilege() -> None:
    assert win.HELPER_PRIVILEGES == ("SeChangeNotifyPrivilege",)


def test_helper_command_carries_only_python_session_and_sid() -> None:
    assert win.helper_command(r"C:\Py\pythonw.exe", 2, SID) == (
        r'"C:\Py\pythonw.exe" -I -m uniover_agent.main desktop-helper '
        f"--session 2 --user-sid {SID}"
    )


@pytest.mark.parametrize(
    ("python", "session", "sid"),
    [
        (r"C:\Py\pythonw.exe", 1, f"{SID} --secret x"),
        (r"C:\Py\pythonw.exe", 1, "S-1-5-21-1)(A;;GA;;;WD)"),
        ('C:\\Py" --x "\\pythonw.exe', 1, SID),
        (r"C:\Py\pythonw.exe", -1, SID),
        (r"C:\Py\pythonw.exe", NO_SESSION, SID),
    ],
)
def test_helper_command_refuses_what_could_add_arguments(
    python: str, session: int, sid: str
) -> None:
    with pytest.raises(ValueError, match="inválid"):
        win.helper_command(python, session, sid)


def test_helper_python_prefers_the_windowless_interpreter(tmp_path: Any) -> None:
    console = tmp_path / "python.exe"
    console.write_bytes(b"")
    assert win.helper_python(str(console)) == str(console)
    (tmp_path / "pythonw.exe").write_bytes(b"")
    assert win.helper_python(str(console)) == str(tmp_path / "pythonw.exe")


def test_helper_environment_passes_only_the_allowlist_sorted() -> None:
    source = {
        "windir": r"C:\Windows",
        "SYSTEMROOT": r"C:\Windows",
        "UNIOVER_TOKEN": "secret",
        "PATH": r"C:\evil",
        "PYTHONPATH": r"C:\evil",
        "USERPROFILE": r"C:\Users\x",
        "ProgramData": r"C:\ProgramData",
    }
    block = win.helper_environment(source)
    assert block == "ProgramData=C:\\ProgramData\0SYSTEMROOT=C:\\Windows\0windir=C:\\Windows\0\0"
    assert "secret" not in block
    assert "evil" not in block
    assert win.helper_environment({}) == "\0"
    assert win.helper_environment({"TEMP": "x"}, keep=()) == "\0"


def test_helper_environment_refuses_a_broken_variable() -> None:
    with pytest.raises(ValueError, match="ambiente"):
        win.helper_environment({"TEMP": "C:\\T\0PATH=C:\\evil"})


# --- lançamento do ajudante: Win32 falso, cada caminho de falha --------------------------------


class FakeLaunchApi:
    """Faz o papel do kernel32 e do advapi32 em `launch_helper`: entrega handles numerados, anota
    quem fechou e quem foi encerrado, e faz falhar a chamada `fail`."""

    def __init__(self, fail: str | None = None, session: int = 7) -> None:
        self.fail, self.session = fail, session
        self.next = 100
        self.open: set[int] = set()
        self.terminated: list[int] = []
        self.calls: list[str] = []
        self.created: dict[str, Any] = {}

    def _new(self) -> int:
        self.next += 1
        self.open.add(self.next)
        return self.next

    def _ok(self, name: str) -> bool:
        self.calls.append(name)
        if name == self.fail:
            ctypes.set_last_error(ERROR_ACCESS_DENIED)
            return False
        return True

    def GetCurrentProcess(self) -> int:  # noqa: N802 - nome do Win32
        return -1

    def OpenProcessToken(self, _process: Any, access: int, out: Any) -> int:  # noqa: N802
        self.created["token_access"] = access
        if not self._ok("OpenProcessToken"):
            return 0
        out._obj.value = self._new()
        return 1

    def DuplicateTokenEx(self, *args: Any) -> int:  # noqa: N802
        if not self._ok("DuplicateTokenEx"):
            return 0
        args[-1]._obj.value = self._new()
        return 1

    def SetTokenInformation(self, _token: Any, kind: int, value: Any, _size: int) -> int:  # noqa: N802
        self.created["session"] = (kind, value._obj.value)
        return int(self._ok("SetTokenInformation"))

    def CreateJobObjectW(self, *_: Any) -> int | None:  # noqa: N802
        return self._new() if self._ok("CreateJobObjectW") else None

    def SetInformationJobObject(self, _job: Any, _kind: int, limit: Any, _size: int) -> int:  # noqa: N802
        self.created["job_flags"] = limit._obj.BasicLimitInformation.LimitFlags
        return int(self._ok("SetInformationJobObject"))

    def CreateProcessAsUserW(self, *args: Any) -> int:  # noqa: N802
        _token, _app, line, _pa, _ta, inherit, flags, env, _cwd, startup, info = args
        desktop = startup._obj.lpDesktop
        self.created.update(
            line=line.value, inherit=inherit, flags=flags, env=env[:], desktop=desktop
        )
        if not self._ok("CreateProcessAsUserW"):
            return 0
        info._obj.hProcess, info._obj.hThread, info._obj.dwProcessId = (
            self._new(),
            self._new(),
            4242,
        )
        return 1

    def AssignProcessToJobObject(self, *_: Any) -> int:  # noqa: N802
        return int(self._ok("AssignProcessToJobObject"))

    def ProcessIdToSessionId(self, _pid: int, out: Any) -> int:  # noqa: N802
        if not self._ok("ProcessIdToSessionId"):
            return 0
        out._obj.value = self.session
        return 1

    def ResumeThread(self, _thread: Any) -> int:  # noqa: N802
        return 1 if self._ok("ResumeThread") else 0xFFFFFFFF

    def TerminateProcess(self, process: Any, _code: int) -> int:  # noqa: N802
        self.terminated.append(process)
        return 1

    def WaitForSingleObject(self, *_: Any) -> int:  # noqa: N802
        return 0

    def CloseHandle(self, handle: Any) -> int:  # noqa: N802
        self.open.discard(getattr(handle, "value", handle))
        return 1


@pytest.fixture
def fake_launch(monkeypatch: pytest.MonkeyPatch) -> Any:
    def install(fail: str | None = None, session: int = 7) -> FakeLaunchApi:
        api = FakeLaunchApi(fail, session)
        monkeypatch.setattr(win, "_kernel32", api)
        monkeypatch.setattr(win, "_advapi32", api)

        def strip(token: Any, keep: Any = win.HELPER_PRIVILEGES) -> None:
            api.created["stripped"] = (getattr(token, "value", token), keep)
            if not api._ok("strip_privileges"):
                raise OSError(1300, "AdjustTokenPrivileges")

        monkeypatch.setattr(win, "strip_privileges", strip)
        return api

    return install


ENVIRON = {"SystemRoot": r"C:\Windows", "UNIOVER_TOKEN": "secret"}


@windows_only
def test_launch_creates_the_helper_in_the_job_and_session_then_resumes(fake_launch: Any) -> None:
    api = fake_launch()
    helper = win.launch_helper(7, '"py" -I', ENVIRON)
    assert (helper.pid, api.open) == (4242, {helper.process, helper.job})
    assert api.created["token_access"] == 0x0002 | 0x0008  # duplicar e ler, nada mais
    assert api.created["stripped"][1] == win.HELPER_PRIVILEGES
    assert api.created["session"] == (12, 7)
    assert api.created["job_flags"] == win.JOB_LIMIT_FLAGS
    assert api.created["line"] == '"py" -I'
    assert api.created["inherit"] == 0
    assert api.created["flags"] == win.HELPER_CREATION_FLAGS
    assert api.created["desktop"] == win.HELPER_DESKTOP
    assert api.created["env"].rstrip("\0") == "SystemRoot=C:\\Windows"
    order = ["strip_privileges", "SetTokenInformation", "CreateProcessAsUserW"]
    order += ["AssignProcessToJobObject", "ProcessIdToSessionId", "ResumeThread"]
    assert [call for call in api.calls if call in order] == order
    assert not api.terminated
    assert not helper.alive()
    helper.stop()
    assert api.open == set()


@windows_only
@pytest.mark.parametrize(
    "fail",
    [
        "OpenProcessToken",
        "DuplicateTokenEx",
        "strip_privileges",
        "SetTokenInformation",
        "CreateJobObjectW",
        "SetInformationJobObject",
        "CreateProcessAsUserW",
        "AssignProcessToJobObject",
        "ProcessIdToSessionId",
        "other session",
        "ResumeThread",
    ],
)
def test_every_launch_failure_kills_what_was_born_and_closes_every_handle(
    fake_launch: Any, fail: str
) -> None:
    api = fake_launch(fail, session=8 if fail == "other session" else 7)
    with pytest.raises(OSError, match="sessão 8" if fail == "other session" else None):
        win.launch_helper(7, '"py" -I', ENVIRON)
    assert api.open == set()
    born = "CreateProcessAsUserW" in api.calls and fail != "CreateProcessAsUserW"
    assert len(api.terminated) == born
    assert "ResumeThread" not in api.calls or fail == "ResumeThread"
