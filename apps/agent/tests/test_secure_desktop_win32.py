"""Pipe da ponte do desktop seguro, lado do ajudante: descritor, flags e quem está do outro lado.

As partes puras (SDDL, flags) rodam em qualquer sistema. As que usam um pipe de verdade rodam só no
Windows, como usuário comum: nada aqui pede elevação nem envia entrada. Cada teste usa um prefixo de
pipe próprio: não esbarra num ajudante instalado nem em outro teste."""

from __future__ import annotations

import contextlib
import ctypes
import logging
import os
import re
import sys
import threading
import uuid
from collections.abc import Iterator
from ctypes import wintypes
from typing import Any

import pytest

from uniover_agent.adapters import secure_desktop_windows as win
from uniover_agent.core.pc.secure_desktop import (
    INTEGRITY_MEDIUM,
    NO_SESSION,
    AuditCounters,
    PeerFacts,
    admit_peer,
    encode_message,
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
