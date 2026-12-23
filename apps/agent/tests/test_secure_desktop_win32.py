"""Ponte do desktop seguro, Win32: o pipe do ajudante (descritor, flags, quem está do outro lado) e
o lançamento do ajudante (token, job, ambiente, linha de comando, privilégios).

As partes puras (SDDL, flags, linha de comando, ambiente) rodam em qualquer sistema. As que chamam
o Win32 (de verdade ou falso, que precisa do `ctypes` do Windows) rodam só no Windows, como usuário
comum: nada aqui pede elevação nem envia entrada. Cada teste usa um prefixo de pipe próprio: não
esbarra num ajudante instalado nem em outro teste."""

from __future__ import annotations

import contextlib
import ctypes
import logging
import os
import re
import subprocess
import sys
import threading
import uuid
from collections.abc import Iterator
from ctypes import wintypes
from pathlib import Path
from typing import Any, cast

import pytest

from uniover_agent.adapters import secure_desktop_windows as win
from uniover_agent.composition import secure_desktop
from uniover_agent.composition.system import EXIT_FAILURE
from uniover_agent.core.pc.prelogon import SessionReading, SessionState, signed_in
from uniover_agent.core.pc.secure_desktop import (
    INTEGRITY_MEDIUM,
    NO_SESSION,
    AuditCounters,
    BrokerSession,
    DesktopPort,
    HelperSupervisor,
    Launch,
    PeerFacts,
    RateLimiter,
    Stop,
    admit_peer,
    encode_message,
    hello_message,
    read_message,
)

windows_only = pytest.mark.skipif(sys.platform != "win32", reason="Win32 only")

SID = "S-1-5-21-1004336348-1177238915-682003330-1001"
FILE_APPEND_DATA = 0x4  # = FILE_CREATE_PIPE_INSTANCE
FILE_WRITE_ATTRIBUTES = 0x100
DELETE = 0x00010000
WRITE_DAC = 0x00040000
WRITE_OWNER = 0x00080000
GENERIC_ALL = 0x10000000
ERROR_ACCESS_DENIED = 5
GENERIC_READ = 0x80000000
GENERIC_WRITE = 0x40000000
FILE_WRITE_DATA = 0x2
CLIENT_ACCESS = GENERIC_READ | FILE_WRITE_DATA
OPEN_EXISTING = 3


# --- partes puras ----------------------------------------------------------------------------


def _aces(sddl: str) -> list[str]:
    dacl = sddl.split("D:P", 1)[1].split("S:", 1)[0]
    return re.findall(r"\(([^)]*)\)", dacl)


def test_pipe_name_is_per_session() -> None:
    assert win.pipe_name(3) == r"\\.\pipe\UniOverDesktop-3"


def test_pipe_dacl_grants_only_system_and_the_session_user() -> None:
    sddl = win.pipe_sddl(SID)
    assert sddl.startswith("O:SYG:SYD:P(")  # dono SYSTEM, DACL protegido (nada herdado)
    assert _aces(sddl) == ["A;;GA;;;SY", f"A;;0x{win.PIPE_CLIENT_RIGHTS:08X};;;{SID}"]
    assert sddl.endswith("S:(ML;;NWNR;;;ME)")  # rótulo médio: integridade baixa não abre


def test_session_user_can_neither_add_instances_nor_change_the_pipe() -> None:
    forbidden = FILE_APPEND_DATA | FILE_WRITE_ATTRIBUTES | DELETE | WRITE_DAC | WRITE_OWNER
    assert win.PIPE_CLIENT_RIGHTS & (forbidden | GENERIC_ALL) == 0
    assert win.PIPE_CLIENT_RIGHTS & 0x3 == 0x3  # ler e escrever dados


@pytest.mark.parametrize(
    "text",
    [
        "",
        "WD",
        "S-1-5",
        "s-1-5-21-1",
        "S-1-5--21",
        "S-1-5-21-1)(A;;GA;;;WD)",
        "S-1-5-21-1\n",
        "S-1-5-21-\uff11",  # dígito de largura total
        "S-1-5-21-\u0967",  # dígito devanágari
        "S-1-5" + "-1" * 16,
    ],
)
def test_pipe_sddl_refuses_what_is_not_a_sid(text: str) -> None:
    with pytest.raises(ValueError, match="SID"):
        win.pipe_sddl(text)


def test_pipe_sddl_accepts_real_sids() -> None:
    assert SID in win.pipe_sddl(SID)
    assert "S-1-12-1-1-2-3-4" in win.pipe_sddl("S-1-12-1-1-2-3-4")  # conta do Entra ID


def test_first_instance_flag_and_remote_clients_refused() -> None:
    assert win.pipe_modes(first=True) == (
        win.PIPE_ACCESS_DUPLEX | win.FIRST_PIPE_INSTANCE,
        win.PIPE_REJECT_REMOTE_CLIENTS,
    )
    assert win.pipe_modes(first=False) == (win.PIPE_ACCESS_DUPLEX, win.PIPE_REJECT_REMOTE_CLIENTS)
    assert win.FIRST_PIPE_INSTANCE == 0x00080000
    assert win.PIPE_REJECT_REMOTE_CLIENTS == 0x8


# --- pipe de verdade (Windows) ----------------------------------------------------------------


@pytest.fixture
def prefix(monkeypatch: pytest.MonkeyPatch) -> str:
    value = rf"\\.\pipe\UniOverDesktopTest-{os.getpid()}-{uuid.uuid4().hex[:8]}-"
    monkeypatch.setattr(win, "PIPE_PREFIX", value)
    return value


def _own_session() -> int:
    session = ctypes.c_ulong(0)
    assert ctypes.windll.kernel32.ProcessIdToSessionId(os.getpid(), ctypes.byref(session))
    return int(session.value)


def _own_sid() -> str:
    token = win.HANDLE()
    current = win.HANDLE(-1)  # pseudo-handle do próprio processo
    assert win._advapi32.OpenProcessToken(current, win._TOKEN_QUERY, ctypes.byref(token))
    try:
        return win.token_user_sid(token)
    finally:
        win._kernel32.CloseHandle(token)


def _own_pipe(monkeypatch: pytest.MonkeyPatch) -> str:
    """Um usuário comum não pode dar o pipe ao SYSTEM: o teste é o dono no lugar dele."""
    sid = _own_sid()
    real = win.pipe_sddl
    monkeypatch.setattr(
        win, "pipe_sddl", lambda user: real(user).replace("O:SYG:SY", f"O:{sid}G:{sid}")
    )
    return sid


def _open(name: str, access: int = CLIENT_ACCESS) -> tuple[int | None, int]:
    """Abre como o agente do usuário abre (o mínimo de direitos); (handle ou None, erro)."""
    create = ctypes.WinDLL("kernel32", use_last_error=True).CreateFileW
    create.argtypes = (
        wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD,
        wintypes.DWORD, wintypes.HANDLE,
    )  # fmt: skip
    create.restype = wintypes.HANDLE
    handle = create(name, access, 0, None, OPEN_EXISTING, 0, None)
    error = ctypes.get_last_error()
    if handle in (None, 0, win.INVALID_HANDLE):
        return None, error
    return int(handle), 0


@contextlib.contextmanager
def _served(monkeypatch: pytest.MonkeyPatch) -> Iterator[tuple[int, int, str, Any]]:
    """O pipe protegido com um cliente local conectado: (servidor, sessão, SID, cliente)."""
    sid = _own_pipe(monkeypatch)
    session = _own_session()
    server = win.create_pipe(session, sid, first=True)
    handle, error = _open(win.pipe_name(session))
    assert handle is not None, error
    client = win.PipeChannel(handle)
    try:
        win.accept(server)
        yield server, session, sid, client
    finally:
        client.close()
        win._kernel32.CloseHandle(server)


class CountingEnd:
    def __init__(self, inner: Any) -> None:
        self.inner = inner
        self.reads = 0
        self.closed = False

    def read_exact(self, size: int) -> bytes:
        self.reads += 1
        return bytes(self.inner.read_exact(size))

    def close(self) -> None:
        self.closed = True


@windows_only
def test_pipe_descriptor_parses_for_the_current_user() -> None:
    with win._security_attributes(win.pipe_sddl(_own_sid())) as attributes:
        assert attributes.lpSecurityDescriptor


@windows_only
@pytest.mark.usefixtures("prefix")
def test_first_instance_flag_refuses_a_second_creator(monkeypatch: pytest.MonkeyPatch) -> None:
    sid = _own_pipe(monkeypatch)
    session = _own_session()
    # Um impostor criou o nome antes, com a segurança padrão (que deixa juntar instâncias).
    squatter = win._kernel32.CreateNamedPipeW(
        win.pipe_name(session), win.PIPE_ACCESS_DUPLEX, 0, 255, 4096, 4096, 0, None
    )
    assert squatter not in (None, 0, win.INVALID_HANDLE)
    try:
        with pytest.raises(OSError) as squatted:
            win.create_pipe(session, sid, first=True)
        assert squatted.value.errno == ERROR_ACCESS_DENIED
        joined = win.create_pipe(session, sid, first=False)  # sem a flag, juntaria ao impostor
        win._kernel32.CloseHandle(joined)
    finally:
        win._kernel32.CloseHandle(squatter)
    server = win.create_pipe(session, sid, first=True)
    try:
        with pytest.raises(OSError) as first:
            win.create_pipe(session, sid, first=True)
        assert first.value.errno == ERROR_ACCESS_DENIED
        # Sem `FILE_CREATE_PIPE_INSTANCE` no DACL, nem o usuário da sessão junta uma instância.
        with pytest.raises(OSError) as more:
            win.create_pipe(session, sid, first=False)
        assert more.value.errno == ERROR_ACCESS_DENIED
    finally:
        win._kernel32.CloseHandle(server)


@windows_only
@pytest.mark.usefixtures("prefix")
def test_the_session_user_gets_only_read_and_write_data(monkeypatch: pytest.MonkeyPatch) -> None:
    sid = _own_pipe(monkeypatch)
    session = _own_session()
    server = win.create_pipe(session, sid, first=True)
    try:
        # GENERIC_WRITE traz FILE_APPEND_DATA e FILE_WRITE_ATTRIBUTES, que o DACL não dá.
        assert _open(win.pipe_name(session), GENERIC_READ | GENERIC_WRITE) == (
            None,
            ERROR_ACCESS_DENIED,
        )
        handle, error = _open(win.pipe_name(session))
        assert handle is not None, error
        win._kernel32.CloseHandle(handle)
    finally:
        win._kernel32.CloseHandle(server)


@windows_only
@pytest.mark.usefixtures("prefix")
def test_a_remote_client_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    sid = _own_pipe(monkeypatch)
    session = _own_session()
    name = win.pipe_name(session)
    remote = name.replace("\\\\.\\", "\\\\localhost\\", 1)
    # Controle: o mesmo pipe sem a flag de recusa aceita o caminho remoto (se houver SMB local).
    control = win._kernel32.CreateNamedPipeW(
        name + "-control", win.PIPE_ACCESS_DUPLEX, 0, 1, 4096, 4096, 0, None
    )
    assert control not in (None, 0, win.INVALID_HANDLE)
    try:
        reached, error = _open(remote + "-control")
        if reached is None:
            pytest.skip(f"no local SMB server to route the remote path (error {error})")
        win._kernel32.CloseHandle(reached)
    finally:
        win._kernel32.CloseHandle(control)
    server = win.create_pipe(session, sid, first=True)
    try:
        assert _open(remote) == (None, ERROR_ACCESS_DENIED)
    finally:
        win._kernel32.CloseHandle(server)


@windows_only
@pytest.mark.usefixtures("prefix")
def test_server_reads_the_peer_and_admits_the_session_user(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    with _served(monkeypatch) as (server, session, sid, client):
        facts = win.client_facts(server)
        assert facts.pid == os.getpid()
        assert facts.session == session
        assert facts.user_sid == sid
        assert facts.integrity is not None
        assert facts.integrity >= INTEGRITY_MEDIUM
        end = CountingEnd(win.PipeChannel(server))
        audit = AuditCounters()
        reason = admit_peer(
            end, facts, session=session, user_sid=sid, slots=threading.BoundedSemaphore(1),
            audit=audit, shared=threading.Lock(),
        )  # fmt: skip
        assert reason is None
        assert (end.reads, audit.connections) == (0, 1)
        client.write(encode_message({"op": "state"}, b"abc"))
        assert read_message(end.read_exact, max_body=3) == ({"op": "state"}, b"abc")
        win.PipeChannel(server).write(encode_message({"ok": True}))
        assert read_message(client.read_exact, max_body=0) == ({"ok": True}, b"")


@windows_only
@pytest.mark.usefixtures("prefix")
@pytest.mark.parametrize(
    ("other_session", "other_user", "reason"),
    [(False, True, "outro usuário"), (True, False, "outra sessão")],
)
def test_server_refuses_a_real_peer_before_reading(
    monkeypatch: pytest.MonkeyPatch, other_session: bool, other_user: bool, reason: str
) -> None:
    with _served(monkeypatch) as (server, session, sid, client):
        client.write(encode_message({"op": "state"}))
        end = CountingEnd(win.PipeChannel(server))
        audit = AuditCounters()
        refusal = admit_peer(
            end, win.client_facts(server), session=session + other_session,
            user_sid=SID if other_user else sid, slots=threading.BoundedSemaphore(1),
            audit=audit, shared=threading.Lock(),
        )  # fmt: skip
        assert refusal == reason
        assert (end.reads, end.closed, audit.refused) == (0, True, 1)


@windows_only
@pytest.mark.usefixtures("prefix")
def test_an_unreadable_peer_is_logged_and_refused(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    sid = _own_pipe(monkeypatch)
    session = _own_session()
    server = win.create_pipe(session, sid, first=True)  # ninguém conectou: nada a ler
    try:
        with caplog.at_level(logging.WARNING, logger=win.__name__):
            facts = win.client_facts(server)
        assert facts == PeerFacts(0, NO_SESSION, None, None)
        assert "pid do cliente ilegível (erro " in caplog.text
        end = CountingEnd(win.PipeChannel(server))
        reason = admit_peer(
            end, facts, session=session, user_sid=sid, slots=threading.BoundedSemaphore(1),
            audit=AuditCounters(), shared=threading.Lock(),
        )  # fmt: skip
        assert (reason, end.reads, end.closed) == ("outra sessão", 0, True)
    finally:
        win._kernel32.CloseHandle(server)


def _raising(error: OSError) -> Any:
    def call(*_: Any) -> None:
        raise error

    return call


class HandleSpy:
    """Envolve as funções reais: anota cada handle aberto e fechado; `fail` faz uma delas falhar."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, fail: str | None = None) -> None:
        self.opened: list[int] = []
        self.closed: list[int] = []
        kernel32, advapi32 = win._kernel32, win._advapi32
        open_process, open_token, close = (
            kernel32.OpenProcess, advapi32.OpenProcessToken, kernel32.CloseHandle,
        )  # fmt: skip

        def failing(*_: Any) -> int:
            ctypes.set_last_error(ERROR_ACCESS_DENIED)
            return 0

        def spy_process(*args: Any) -> Any:
            handle = open_process(*args)
            self.opened += [handle] if handle else []
            return handle

        def spy_token(process: Any, access: int, out: Any) -> int:
            ok = int(open_token(process, access, out))
            self.opened += [out._obj.value] if ok else []
            return ok

        def spy_close(handle: Any) -> int:
            self.closed.append(getattr(handle, "value", handle))
            return int(close(handle))

        monkeypatch.setattr(kernel32, "OpenProcess", spy_process)
        monkeypatch.setattr(advapi32, "OpenProcessToken", spy_token)
        monkeypatch.setattr(kernel32, "CloseHandle", spy_close)
        if fail is not None:
            monkeypatch.setattr(advapi32 if fail == "OpenProcessToken" else kernel32, fail, failing)

    def all_closed(self) -> bool:
        return all(handle in self.closed for handle in self.opened)


@windows_only
@pytest.mark.usefixtures("prefix")
@pytest.mark.parametrize(
    ("fail", "log", "expected"),
    [
        ("GetNamedPipeClientSessionId", "sessão do cliente ilegível (erro 5)", "session"),
        ("OpenProcess", "processo do cliente inacessível (erro 5)", "pid+session"),
        ("OpenProcessToken", "token do cliente inacessível (erro 5)", "pid+session"),
        ("token_integrity", "token do cliente ilegível (erro 87)", "pid+session"),
        (None, "", "all"),
    ],
)
def test_every_unreadable_peer_fact_is_logged_refused_and_closes_its_handles(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    fail: str | None,
    log: str,
    expected: str,
) -> None:
    with _served(monkeypatch) as (server, session, sid, client):
        client.write(encode_message({"op": "state"}))
        if fail == "token_integrity":
            monkeypatch.setattr(
                win, "token_integrity", _raising(OSError(87, "GetTokenInformation"))
            )
            fail = None
        spy = HandleSpy(monkeypatch, fail)
        with caplog.at_level(logging.WARNING, logger=win.__name__):
            facts = win.client_facts(server)
        assert spy.all_closed()
        assert log in caplog.text
        full = PeerFacts(os.getpid(), session, sid, facts.integrity)
        assert (
            facts
            == {
                "session": PeerFacts(os.getpid(), NO_SESSION, None, None),
                "pid+session": PeerFacts(os.getpid(), session, None, None),
                "all": full,
            }[expected]
        )
        end = CountingEnd(win.PipeChannel(server))
        reason = admit_peer(
            end, facts, session=session, user_sid=sid, slots=threading.BoundedSemaphore(1),
            audit=AuditCounters(), shared=threading.Lock(),
        )  # fmt: skip
        assert (reason is None, end.reads) == (expected == "all", 0)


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


# --- lançamento do ajudante: Win32 de verdade, como usuário comum ------------------------------


def _own_token(access: int) -> Any:
    token = win.HANDLE()
    assert win._advapi32.OpenProcessToken(win.HANDLE(-1), access, ctypes.byref(token))
    return token


def _privilege_luids(token: Any) -> list[tuple[int, int, int]]:
    return [(e.Luid.LowPart, e.Luid.HighPart, e.Attributes) for e in win._privileges(token)[1]]


def _handle_count() -> int:
    count = wintypes.DWORD(0)
    get = ctypes.WinDLL("kernel32", use_last_error=True).GetProcessHandleCount
    get.argtypes = (wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD))
    assert get(wintypes.HANDLE(-1), ctypes.byref(count))
    return int(count.value)


@windows_only
def test_strip_privileges_leaves_only_traverse_on_a_real_token() -> None:
    own = _own_token(win._TOKEN_DUPLICATE | win._TOKEN_QUERY)
    copy = win.HANDLE()
    try:
        assert win._advapi32.DuplicateTokenEx(
            own, win._MAXIMUM_ALLOWED, None, 1, 1, ctypes.byref(copy)
        )
        assert len(_privilege_luids(copy)) > 1
        win.strip_privileges(copy)
        (low, high, attributes), *rest = _privilege_luids(copy)
        assert (low, high, rest) == (*win._luid("SeChangeNotifyPrivilege"), [])
        assert attributes & win._SE_PRIVILEGE_ENABLED
    finally:
        win._kernel32.CloseHandle(copy)
        win._kernel32.CloseHandle(own)


@windows_only
@pytest.mark.parametrize(("ok", "error", "errno"), [(1, 1300, 1300), (1, 0, 0), (0, 5, 5)])
def test_strip_privileges_fails_closed_when_a_privilege_stays(
    monkeypatch: pytest.MonkeyPatch, ok: int, error: int, errno: int
) -> None:
    def adjust(*_: Any) -> int:  # o Windows "aceita" e não tira nada
        ctypes.set_last_error(error)
        return ok

    token = _own_token(win._TOKEN_QUERY | win._TOKEN_ADJUST_PRIVILEGES)
    try:
        monkeypatch.setattr(win._advapi32, "AdjustTokenPrivileges", adjust)
        with pytest.raises(OSError) as raised:
            win.strip_privileges(token)
        assert raised.value.errno == errno
    finally:
        win._kernel32.CloseHandle(token)


@windows_only
def test_drop_privileges_empties_the_real_process_token() -> None:
    # Num processo filho: o privilégio removido não volta mais para aquele processo.
    code = (
        "from uniover_agent.adapters import secure_desktop_windows as w;"
        "w.drop_privileges(); w.drop_privileges(); t = w.HANDLE();"
        "assert w._advapi32.OpenProcessToken(w.HANDLE(-1), 8, w.ctypes.byref(t));"
        "print(len(w._privileges(t)[1]))"
    )
    done = subprocess.run(  # noqa: S603 - código fixo, o mesmo interpretador
        [sys.executable, "-c", code], capture_output=True, text=True, timeout=60, check=True
    )
    assert done.stdout.strip() == "1"


@windows_only
def test_drop_privileges_closes_its_token_when_stripping_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    spy = HandleSpy(monkeypatch)
    monkeypatch.setattr(win, "strip_privileges", _raising(OSError(5, "x")))
    with pytest.raises(OSError):
        win.drop_privileges()
    assert spy.opened
    assert spy.all_closed()


@windows_only
def test_without_the_service_rights_launch_fails_closed_and_leaks_nothing() -> None:
    # Usuário comum (ou admin) não tem SeTcbPrivilege: trocar a sessão do token falha.
    command = r'"C:\Windows\System32\cmd.exe" /c exit 0'
    before = _handle_count()
    for _ in range(20):
        with pytest.raises(OSError, match="TokenSessionId"):
            win.launch_helper(win.active_console_session(), command)
    assert _handle_count() - before < 5  # um vazamento seriam 20 tokens


@windows_only
def test_session_user_is_unknown_without_the_service_rights(
    caplog: pytest.LogCaptureFixture,
) -> None:
    before = _handle_count()
    with caplog.at_level(logging.WARNING, logger=win.__name__):
        assert win.session_user_sid(_own_session()) is None
    assert "usuário da sessão" in caplog.text
    assert _handle_count() - before < 2


class _FakeWts:
    def __init__(self, token: int) -> None:
        self.token = token

    def WTSQueryUserToken(self, _session: int, out: Any) -> int:  # noqa: N802 - nome do Win32
        out._obj.value = self.token
        return 1


@windows_only
@pytest.mark.parametrize("readable", [True, False])
def test_session_user_is_read_from_the_session_token_and_the_token_closed(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, readable: bool
) -> None:
    token = _own_token(win._TOKEN_QUERY)
    spy = HandleSpy(monkeypatch)
    monkeypatch.setattr(win, "_wtsapi32", _FakeWts(int(token.value or 0)))
    if not readable:
        monkeypatch.setattr(win, "token_user_sid", _raising(OSError(87, "x")))
    with caplog.at_level(logging.WARNING, logger=win.__name__):
        user = win.session_user_sid(1)
    assert user == (_own_sid() if readable else None)
    assert token.value in spy.closed
    assert readable or "token do usuário da sessão 1 ilegível (erro 87)" in caplog.text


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


@windows_only
def test_stopped_helper_is_not_alive_and_stop_closes_handles_once() -> None:
    python = getattr(sys, "_base_executable", sys.executable)
    child = subprocess.Popen(  # noqa: S603 - código fixo, o mesmo Python
        [python, "-c", "import time; time.sleep(60)"]
    )
    job = win._kill_on_close_job()
    process = win._kernel32.OpenProcess(0x00100000 | 0x1000 | 0x0100 | 0x0001, False, child.pid)
    helper = win.HelperProcess(int(process), child.pid, job)
    try:
        assert win._kernel32.AssignProcessToJobObject(job, process)
        assert helper.alive()
        helper.stop()
        child.wait(timeout=10)
        assert helper.process == 0
        assert helper.job == 0
        assert not helper.alive()
        helper.stop()  # idempotente: não fecha de novo um valor de handle já reciclado
    finally:
        if child.poll() is None:
            child.kill()
            child.wait(timeout=10)


_CHILD = """
import subprocess, sys
sys.stdin.readline()
try:
    escaped = subprocess.Popen([sys.executable, "-c", "pass"], creationflags=0x01000000)
except OSError as exc:
    print("denied", exc.winerror, flush=True)
else:
    escaped.kill()
    print("escaped", flush=True)
sys.stdin.readline()
"""


@windows_only
def test_the_real_job_traps_the_helper_and_kills_it_on_close() -> None:
    python = getattr(sys, "_base_executable", sys.executable)  # sem o lançador do venv
    child = subprocess.Popen(  # noqa: S603 - código fixo, o mesmo Python
        [python, "-c", _CHILD], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True
    )
    job = win._kill_on_close_job()
    # SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_QUOTA | PROCESS_TERMINATE
    process = win._kernel32.OpenProcess(0x00100000 | 0x1000 | 0x0100 | 0x0001, False, child.pid)
    helper = win.HelperProcess(int(process), child.pid, job)
    try:
        assert win._kernel32.AssignProcessToJobObject(job, process)
        assert child.stdin is not None
        assert child.stdout is not None
        child.stdin.write("\n")
        child.stdin.flush()
        assert child.stdout.readline().strip() == f"denied {ERROR_ACCESS_DENIED}"
        assert helper.alive()
        helper.stop()  # fecha o job: o Windows mata o filho, que nunca leu a segunda linha
        assert child.wait(timeout=10) is not None
    finally:
        if child.poll() is None:
            helper.stop()
            child.kill()
            child.wait(timeout=10)


# --- segredo, thread do desktop e cliente -------------------------------------------------------


def test_secret_sddl_lets_only_the_session_user_read() -> None:
    assert win.secret_sddl(SID) == f"O:SYG:SYD:P(A;;FA;;;SY)(A;;FR;;;{SID})"
    with pytest.raises(ValueError, match="SID"):
        win.secret_sddl("S-1-5-21-1)(A;;FA;;;WD")


def test_the_client_opens_the_pipe_for_identification_only() -> None:
    # SQOS_PRESENT | IDENTIFICATION: quem criou o nome antes não age como o usuário.
    assert win.PIPE_CLIENT_FLAGS == 0x00100000 | 0x00010000


@windows_only
@pytest.mark.usefixtures("prefix")
def test_open_client_asks_for_identification_only(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[int] = []

    def fake_create(*args: Any) -> Any:
        seen.append(int(args[5]))
        ctypes.set_last_error(2)  # ERROR_FILE_NOT_FOUND: nada do outro lado
        return win.INVALID_HANDLE

    monkeypatch.setattr(win._kernel32, "CreateFileW", fake_create)
    with pytest.raises(OSError):
        win.open_client(_own_session(), timeout_ms=10)
    assert seen == [win.PIPE_CLIENT_FLAGS]


@windows_only
def test_secret_descriptor_parses_for_the_current_user() -> None:
    with win._security_attributes(win.secret_sddl(_own_sid())) as attributes:
        assert attributes.lpSecurityDescriptor


@windows_only
@pytest.mark.usefixtures("prefix")
def test_client_refuses_a_pipe_not_owned_by_system(monkeypatch: pytest.MonkeyPatch) -> None:
    sid = _own_pipe(monkeypatch)  # o teste é o dono, não o SYSTEM
    session = _own_session()
    server = win.create_pipe(session, sid, first=True)
    try:
        with pytest.raises(PermissionError):
            win.open_client(session, timeout_ms=200)
    finally:
        win._kernel32.CloseHandle(server)


def _synthetic_screen(width: int, height: int) -> int:
    """A memory context that stands for the screen: black, with a few known pixels."""
    gdi = ctypes.WinDLL("gdi32")
    gdi.SetPixelV.argtypes = (wintypes.HDC, ctypes.c_int, ctypes.c_int, wintypes.COLORREF)
    display = win._gdi32.CreateDCW("DISPLAY", None, None, None)
    screen = win._gdi32.CreateCompatibleDC(display)
    bitmap = win._gdi32.CreateCompatibleBitmap(display, width, height)
    win._gdi32.DeleteDC(display)
    # `copy_screen` deletes the context; the small bitmap goes with the test process.
    assert win._gdi32.SelectObject(screen, bitmap)
    assert win._gdi32.PatBlt(screen, 0, 0, width, height, win._BLACKNESS)
    for x, y, color in ((1, 1, 0x0000FF), (2, 1, 0x00FF00), (1, 2, 0xFF0000)):  # 0x00BBGGRR
        assert gdi.SetPixelV(screen, x, y, color)
    return int(screen)


@windows_only
def test_grab_copies_the_requested_area_as_rgb(monkeypatch: pytest.MonkeyPatch) -> None:
    from uniover_agent.core.pc.secure_desktop import CaptureRequest  # noqa: PLC0415

    monkeypatch.setattr(win, "_open_screen", lambda: _synthetic_screen(4, 3))
    monkeypatch.setattr(win, "_screen_bounds", lambda: (0, 0, 4, 3))
    red, green, blue, black = b"\xff\0\0", b"\0\xff\0", b"\0\0\xff", b"\0\0\0"
    assert win.grab_rgb(CaptureRequest(1, 1, 4, 3)) == (
        3,
        2,
        red + green + black + blue + black * 2,
    )
    # An area that starts before the screen comes black there instead of failing.
    assert win.grab_rgb(CaptureRequest(-1, 1, 2, 2)) == (3, 1, black * 2 + red)


@windows_only
def test_grab_reads_only_inside_the_virtual_screen(monkeypatch: pytest.MonkeyPatch) -> None:
    from uniover_agent.core.pc.secure_desktop import CaptureRequest  # noqa: PLC0415

    # The source surface is larger than the screen: what lies past the screen must stay black.
    monkeypatch.setattr(win, "_open_screen", lambda: _synthetic_screen(4, 3))
    monkeypatch.setattr(win, "_screen_bounds", lambda: (0, 0, 2, 2))
    red, black = b"\xff\0\0", b"\0\0\0"
    assert win.grab_rgb(CaptureRequest(0, 0, 3, 3)) == (3, 3, black * 4 + red + black * 4)
    # Wholly off the screen: no copy at all, all black.
    copies: list[object] = []

    def copy(*args: object) -> int:
        copies.append(args)
        return 1

    monkeypatch.setattr(win._gdi32, "BitBlt", copy)
    assert win.grab_rgb(CaptureRequest(2, 2, 4, 3)) == (2, 1, black * 2)
    assert copies == []


@windows_only
@pytest.mark.parametrize(
    "step", ["CreateCompatibleBitmap", "CreateCompatibleDC", "SelectObject", "BitBlt", "GetDIBits"]
)
def test_failed_grab_raises_and_frees_what_it_opened(
    monkeypatch: pytest.MonkeyPatch, step: str
) -> None:
    from uniover_agent.core.pc.secure_desktop import CaptureRequest  # noqa: PLC0415

    screen = _synthetic_screen(4, 3)
    opened: list[int] = [screen]
    freed: list[int] = []

    def record(name: str, into: list[int], *, result: bool) -> None:
        real = getattr(win._gdi32, name)

        def call(*args: Any) -> Any:
            value = real(*args)
            into.append(value if result else args[0])
            assert value
            return value

        monkeypatch.setattr(win._gdi32, name, call)

    record("CreateCompatibleBitmap", opened, result=True)
    record("CreateCompatibleDC", opened, result=True)
    record("DeleteDC", freed, result=False)
    record("DeleteObject", freed, result=False)
    monkeypatch.setattr(win, "_open_screen", lambda: screen)
    monkeypatch.setattr(win, "_screen_bounds", lambda: (0, 0, 4, 3))
    monkeypatch.setattr(win._gdi32, step, lambda *_args: 0)
    with pytest.raises(OSError, match=step):
        win.grab_rgb(CaptureRequest(0, 0, 4, 3))
    assert sorted(freed) == sorted(opened)


@windows_only
def test_input_does_not_wait_for_the_native_screen_copy(monkeypatch: pytest.MonkeyPatch) -> None:
    import time  # noqa: PLC0415

    from PIL import Image, ImageGrab  # noqa: PLC0415

    from uniover_agent.core.pc.secure_desktop import CaptureRequest, InputEvent  # noqa: PLC0415

    class Tracker:
        def follow(self) -> str:
            return "Winlogon"

        def release(self) -> None:
            return None

    copying = threading.Event()
    started: list[float] = []
    sent: list[float] = []
    hold_ms = 400

    def slow_copy(library: Any) -> None:
        # A native call made the way `library` makes its own: it keeps or releases the GIL alike.
        started.append(time.perf_counter())
        copying.set()
        library._FuncPtr(("Sleep", win._kernel32))(hold_ms)

    real_copy = win._gdi32.BitBlt

    def copy(*args: Any) -> Any:
        slow_copy(win._gdi32)
        return real_copy(*args)

    def pillow_grab(**_kwargs: Any) -> Image.Image:
        slow_copy(ctypes.PyDLL("gdi32"))  # Pillow holds the GIL through BitBlt and GetDIBits
        return Image.new("RGB", (4, 3))

    def send(_events: object) -> int:
        sent.append(time.perf_counter())
        return 1

    monkeypatch.setattr(win, "_open_screen", lambda: _synthetic_screen(4, 3))
    monkeypatch.setattr(win, "_screen_bounds", lambda: (0, 0, 4, 3))
    monkeypatch.setattr(win._gdi32, "BitBlt", copy)
    monkeypatch.setattr(ImageGrab, "grab", pillow_grab)
    worker = win.DesktopWorker(
        Tracker(),  # type: ignore[arg-type]
        send,
        win.grab_rgb,
        capture_tracker=Tracker(),  # type: ignore[arg-type]
    )
    grabbed: list[object] = []

    def run_grab() -> None:
        try:
            grabbed.append(worker.grab(CaptureRequest(0, 0, 4, 3)))
        except Exception as exc:  # checked below, on the test thread
            grabbed.append(exc)

    grabber = threading.Thread(target=run_grab)
    grabber.start()
    try:
        assert copying.wait(5)
        worker.send([InputEvent("keyboard", 0, vk=65)])
        assert (sent[0] - started[0]) * 1000 < hold_ms / 2
    finally:
        grabber.join(5)
        worker.close()
    # The grab must finish, and finish well: a failed copy must not pass as a fast input.
    assert not grabber.is_alive()
    assert len(grabbed) == 1
    assert not isinstance(grabbed[0], Exception), grabbed[0]
    assert grabbed[0][:2] == (4, 3)  # type: ignore[index]


@windows_only
def test_desktop_thread_sees_the_user_desktop_and_refuses_to_act_there() -> None:
    from uniover_agent.core.pc.secure_desktop import (  # noqa: PLC0415
        CaptureRequest,
        DesktopTracker,
        UserDesktopError,
    )

    worker = win.DesktopWorker(DesktopTracker(win.Win32DesktopApi()), lambda _e: 0, win.grab_rgb)
    try:
        current = worker.current()
        if current is None:
            pytest.skip("no interactive input desktop (service session)")
        assert current.lower() == "default"
        with pytest.raises(UserDesktopError):
            worker.grab(CaptureRequest(0, 0, 4, 3))
        with pytest.raises(UserDesktopError):
            worker.send([])
        width, height, data = win.grab_rgb(CaptureRequest(0, 0, 4, 3))
        assert (width, height) == (4, 3)
        assert len(data) == 4 * 3 * 3
    finally:
        worker.close()


@windows_only
@pytest.mark.usefixtures("prefix")
def test_client_and_helper_talk_over_the_real_pipe(monkeypatch: pytest.MonkeyPatch) -> None:
    import time  # noqa: PLC0415

    from uniover_agent.adapters.secure_desktop_client import BrokerClient  # noqa: PLC0415
    from uniover_agent.composition.secure_desktop import _serve  # noqa: PLC0415
    from uniover_agent.core.pc.secure_desktop import (  # noqa: PLC0415
        SECRET_BYTES,
        BrokerSession,
        DesktopTracker,
        RateLimiter,
    )

    class SecureLooking(DesktopTracker):
        """Diz que o desktop é o seguro enquanto a thread segue o do usuário."""

        def follow(self) -> str | None:
            return "Winlogon" if super().follow() is not None else None

    sid = _own_pipe(monkeypatch)
    monkeypatch.setattr(win, "SYSTEM_SID", sid)  # o teste é o dono do pipe no lugar do SYSTEM
    session = _own_session()
    worker = win.DesktopWorker(SecureLooking(win.Win32DesktopApi()), lambda _e: 0, win.grab_rgb)
    if worker.current() is None:
        worker.close()
        pytest.skip("no interactive input desktop (service session)")
    # One pipe instance per connection: state and capture use separate ones. Only SYSTEM may add
    # instances, so here the test, which stands in for it, gets that right too.
    owned = win.pipe_sddl
    monkeypatch.setattr(
        win, "pipe_sddl", lambda user: owned(user).replace("D:P", f"D:P(A;;GA;;;{sid})", 1)
    )
    servers = [win.create_pipe(session, sid, first=first) for first in (True, False)]
    secret = b"\x11" * SECRET_BYTES
    clock = time.monotonic
    audit = AuditCounters()
    shared = threading.Lock()
    slots = threading.BoundedSemaphore(2)

    def serve(server: int) -> None:
        win.accept(server)
        slots.acquire()
        broker = BrokerSession(
            secret,
            worker,
            audit,
            RateLimiter(100.0, 100.0, clock),
            RateLimiter(10.0, 10.0, clock),
            RateLimiter(10.0, 10.0, clock),
            lock=shared,
        )
        _serve(win.PipeChannel(server), broker, shared, slots)

    threads = [threading.Thread(target=serve, args=(end,), daemon=True) for end in servers]
    for thread in threads:
        thread.start()
    client = BrokerClient(lambda: (win.open_client(session, 500), secret))
    try:
        assert (client.desktop() or "").lower() == "winlogon"
        shot = client.capture((0, 0, 4, 3))
        assert shot is not None
        assert shot[:2] == (4, 3)
        assert len(shot[2]) == 4 * 3 * 3
        assert audit.captures == 1
    finally:
        client.close()
        for thread in threads:
            thread.join(timeout=5)
        worker.close()


# --- segredo num arquivo que outro programa mantém aberto --------------------------------------


@pytest.fixture
def secrets_folder(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    """Um usuário comum não pode dar o arquivo ao SYSTEM: o teste é o dono no lugar dele."""
    sid = _own_sid()
    monkeypatch.setattr(win, "secret_sddl", lambda _user: f"O:{sid}G:{sid}D:P(A;;FA;;;{sid})")
    return tmp_path / "desktop"


@windows_only
def test_a_secret_file_in_use_does_not_stop_the_next_one(secrets_folder: Path) -> None:
    first = win.write_secret(7, SID, secrets_folder)
    assert win.read_secret(7, secrets_folder) == first
    with (secrets_folder / "session-7.key").open("rb"):
        second = win.write_secret(7, SID, secrets_folder)
        assert second != first
        assert win.read_secret(7, secrets_folder) == second
        with win.secret_files(7, secrets_folder)[-1][1].open("rb"):
            third = win.write_secret(7, SID, secrets_folder)
            assert win.read_secret(7, secrets_folder) == third
            assert third not in {first, second}
    # Livres outra vez: só sobra o nome de sempre, o único que uma versão anterior lê.
    last = win.write_secret(7, SID, secrets_folder)
    assert [path.name for path in secrets_folder.iterdir()] == ["session-7.key"]
    assert win.read_secret(7, secrets_folder) == last


@windows_only
def test_the_secret_of_another_session_is_left_alone(secrets_folder: Path) -> None:
    other = win.write_secret(71, SID, secrets_folder)
    win.write_secret(7, SID, secrets_folder)
    assert win.read_secret(71, secrets_folder) == other


# --- conexões sem pedido e nome já em uso -----------------------------------------------------


@windows_only
@pytest.mark.usefixtures("prefix")
@pytest.mark.parametrize("greets", [False, True], ids=["before-hello", "after-hello"])
def test_a_quiet_connection_gives_its_slot_back(
    monkeypatch: pytest.MonkeyPatch, greets: bool
) -> None:
    monkeypatch.setattr(secure_desktop, "HELLO_SECONDS", 60.0 if greets else 0.2, raising=False)
    monkeypatch.setattr(secure_desktop, "IDLE_SECONDS", 0.2 if greets else 60.0, raising=False)
    monkeypatch.setattr(secure_desktop, "WATCH_SECONDS", 0.05, raising=False)
    secret = b"\x11" * 32
    limiter = RateLimiter(10.0, 10.0, lambda: 0.0)
    broker = BrokerSession(
        secret, cast(DesktopPort, None), AuditCounters(), limiter, limiter, limiter
    )
    shared, slots = threading.Lock(), threading.BoundedSemaphore(1)
    slots.acquire()
    sid = _own_pipe(monkeypatch)
    session = _own_session()
    server = win.create_pipe(session, sid, first=True)
    handle, error = _open(win.pipe_name(session))
    assert handle is not None, error
    client = win.PipeChannel(handle)
    win.accept(server)
    serving = threading.Thread(
        target=secure_desktop._serve,
        args=(win.PipeChannel(server), broker, shared, slots),
        daemon=True,
    )
    serving.start()
    try:
        if greets:
            client.write(encode_message(hello_message(secret)))
            assert read_message(client.read_exact)[0]["ok"]
        assert slots.acquire(timeout=5)
    finally:
        client.close()
        serving.join(timeout=5)


@windows_only
@pytest.mark.usefixtures("prefix")
def test_a_pipe_name_already_in_use_is_logged_and_tried_again(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, tmp_path: Path
) -> None:
    sid = _own_pipe(monkeypatch)
    session = _own_session()
    monkeypatch.setattr(secure_desktop, "_logging", lambda _name: None)
    monkeypatch.setattr(win, "drop_privileges", lambda: None)  # o token é o do próprio teste
    monkeypatch.setattr(win, "data_dir", lambda: tmp_path)
    monkeypatch.setattr(win, "write_secret", lambda *_: b"s" * 32)
    monkeypatch.setattr(win, "DesktopWorker", lambda *_a, **_k: None)
    taken = win._kernel32.CreateNamedPipeW(
        win.pipe_name(session), win.PIPE_ACCESS_DUPLEX, 0, 255, 4096, 4096, 0, None
    )
    assert taken not in (None, 0, win.INVALID_HANDLE)
    try:
        with caplog.at_level(logging.ERROR, logger=secure_desktop.__name__):
            assert secure_desktop.run_helper(session, sid) == EXIT_FAILURE
    finally:
        win._kernel32.CloseHandle(taken)
    assert "outro programa já usa o nome do pipe" in caplog.text
    supervisor = HelperSupervisor()
    supervisor.launched(Launch(session, sid), 0.0)
    assert isinstance(supervisor.decide(session, sid, False, 1.0), Stop)
    supervisor.stopped(1.0, crashed=True)
    assert supervisor.decide(session, sid, False, supervisor.next_try) == Launch(session, sid)
