"""Smoke tests of the Win32 side of the secure desktop bridge, run as a normal user.

Nothing here sends input or needs elevation: they check that the descriptors parse, that the
client refuses a pipe not owned by SYSTEM (squatting), that the server reads the peer facts the
helper relies on, that one framed message crosses a real pipe and that the desktop thread and
the capture work on the user desktop."""

from __future__ import annotations

import ctypes
import subprocess
import sys
import threading
import time
from typing import Any

import pytest

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Win32 only")

# ERROR_ACCESS_DENIED (first instance already exists) and ERROR_PIPE_BUSY.
PIPE_NAME_TAKEN = frozenset({5, 231})

if sys.platform == "win32":
    from uniover_agent.adapters import secure_desktop_windows as win
    from uniover_agent.core.pc.secure_desktop import (
        INTEGRITY_MEDIUM,
        CaptureRequest,
        DesktopTracker,
        UserDesktopError,
        encode_message,
        peer_refusal,
        read_message,
    )


def _own_sid() -> str:
    token = win.HANDLE()
    assert win._advapi32.OpenProcessToken(
        win._kernel32.GetCurrentProcess(), win._TOKEN_QUERY, ctypes.byref(token)
    )
    try:
        return win.token_user_sid(token)
    finally:
        win._kernel32.CloseHandle(token)


def _parses(sddl: str) -> bool:
    descriptor = ctypes.c_void_p()
    ok = win._advapi32.ConvertStringSecurityDescriptorToSecurityDescriptorW(
        sddl, 1, ctypes.byref(descriptor), None
    )
    if ok:
        win._kernel32.LocalFree(descriptor)
    return bool(ok)


def _plain_pipe(name: str) -> int:
    handle = win._kernel32.CreateNamedPipeW(
        name,
        win._PIPE_ACCESS_DUPLEX | win._FIRST_PIPE_INSTANCE,
        win._PIPE_REJECT_REMOTE,
        1,
        64 * 1024,
        64 * 1024,
        0,
        None,
    )
    if handle == win.INVALID_HANDLE or not handle:
        error = ctypes.get_last_error()
        if error not in PIPE_NAME_TAKEN:
            raise OSError(error, f"CreateNamedPipe: {ctypes.FormatError(error)}")
        pytest.skip(f"pipe name in use: {name}")
    return int(handle)


def _raw_client(name: str) -> Any:
    handle = win._kernel32.CreateFileW(
        name, win.PIPE_CLIENT_ACCESS, 0, None, win._OPEN_EXISTING, 0, None
    )
    assert handle not in (None, 0, win.INVALID_HANDLE)
    return win.PipeChannel(int(handle))


def test_descriptors_parse_for_the_current_user() -> None:
    sid = _own_sid()
    assert _parses(win.pipe_sddl(sid))
    assert _parses(win.secret_sddl(sid))


def test_client_refuses_a_pipe_not_owned_by_system() -> None:
    server = _plain_pipe(win.pipe_name(win.own_session()))
    try:
        with pytest.raises(PermissionError):
            win.open_client(win.own_session(), timeout_ms=200)
    finally:
        win._kernel32.CloseHandle(server)


def test_server_reads_peer_facts_and_a_message_crosses_the_pipe() -> None:
    name = rf"\\.\pipe\UniOverDesktopTest-{win.own_session()}-{threading.get_ident()}"
    server = _plain_pipe(name)
    client = _raw_client(name)
    try:
        win.accept(server)
        facts = win.client_facts(server)
        sid = _own_sid()
        assert facts.session == win.own_session()
        assert facts.user_sid == sid
        assert facts.integrity is not None
        assert facts.integrity >= INTEGRITY_MEDIUM
        refusal = peer_refusal(
            client_session=facts.session,
            client_sid=facts.user_sid,
            client_integrity=facts.integrity,
            session=win.own_session(),
            user_sid=sid,
        )
        assert refusal is None
        client.write(encode_message({"op": "state"}, b"abc"))
        header, body = read_message(win.PipeChannel(server).read_exact)
        assert header == {"op": "state"}
        assert body == b"abc"
    finally:
        client.close()
        win._kernel32.CloseHandle(server)


def test_desktop_thread_sees_the_user_desktop_and_captures() -> None:
    tracker = DesktopTracker(win.Win32DesktopApi())
    worker = win.DesktopWorker(tracker, lambda _events: 0, win.grab_rgb)
    try:
        current = worker.current()
        if current is None:
            pytest.skip("no interactive input desktop (service session)")
        assert current == "Default"
        with pytest.raises(UserDesktopError):
            worker.grab(CaptureRequest(0, 0, 4, 3))
        width, height, data = win.grab_rgb(CaptureRequest(0, 0, 4, 3))
        assert (width, height) == (4, 3)
        assert len(data) == 4 * 3 * 3
    finally:
        worker.close()


def test_drop_privileges_removes_held_ones_and_skips_missing() -> None:
    # In a child process: a removed privilege never comes back for that process.
    code = (
        "from uniover_agent.adapters import secure_desktop_windows as w;"
        "print(w.drop_privileges(['SeTimeZonePrivilege', 'SeTcbPrivilege', 'SeNoSuchPrivilege']));"
        "print(w.drop_privileges(['SeTimeZonePrivilege']))"
    )
    done = subprocess.run(  # noqa: S603 - fixed code, current interpreter
        [sys.executable, "-c", code], capture_output=True, text=True, timeout=60, check=True
    )
    first, second = done.stdout.strip().splitlines()
    assert first == "['SeTimeZonePrivilege']"
    assert second == "[]"


class _SecureLookingTracker(DesktopTracker if sys.platform == "win32" else object):  # type: ignore[misc]
    """Reports a secure desktop name while the thread really follows the user one."""

    def follow(self) -> str | None:
        return "Winlogon" if super().follow() is not None else None


def test_client_and_helper_talk_over_the_real_pipe(monkeypatch: pytest.MonkeyPatch) -> None:
    from uniover_agent.adapters.secure_desktop_client import BrokerClient  # noqa: PLC0415
    from uniover_agent.composition.secure_desktop import _serve  # noqa: PLC0415
    from uniover_agent.core.pc.secure_desktop import (  # noqa: PLC0415
        SECRET_BYTES,
        AuditCounters,
        BrokerSession,
        RateLimiter,
    )

    sid = _own_sid()
    session = win.own_session()
    real_sddl = win.pipe_sddl
    # A normal user cannot make SYSTEM the owner: own the pipe and accept our SID as "SYSTEM".
    monkeypatch.setattr(
        win, "pipe_sddl", lambda user: real_sddl(user).replace("O:SYG:SY", f"O:{sid}G:{sid}")
    )
    monkeypatch.setattr(win, "SYSTEM_SID", sid)
    tracker = _SecureLookingTracker(win.Win32DesktopApi())
    worker = win.DesktopWorker(tracker, lambda _events: 0, win.grab_rgb)
    if worker.current() is None:
        worker.close()
        pytest.skip("no interactive input desktop (service session)")
    try:
        server = win.create_pipe(session, sid, first=True)
    except OSError as exc:
        worker.close()
        if exc.errno not in PIPE_NAME_TAKEN:
            raise
        pytest.skip("secure desktop pipe already exists in this session")
    secret = b"\x11" * SECRET_BYTES
    clock = time.monotonic
    broker = BrokerSession(
        secret,
        worker,
        AuditCounters(),
        RateLimiter(100.0, 100.0, clock),
        RateLimiter(10.0, 10.0, clock),
    )
    slots = threading.BoundedSemaphore(1)
    slots.acquire()

    def serve() -> None:
        win.accept(server)
        _serve(win.PipeChannel(server), broker, threading.Lock(), slots)

    thread = threading.Thread(target=serve, daemon=True)
    thread.start()
    client = BrokerClient(lambda: (win.open_client(session, 500), secret))
    try:
        assert (client.desktop() or "").lower() == "winlogon"
        shot = client.capture((0, 0, 4, 3))
        assert shot is not None
        assert shot[:2] == (4, 3)
        assert len(shot[2]) == 4 * 3 * 3
        assert broker.audit.captures == 1
    finally:
        if client._channel is not None:
            client._channel.close()
        thread.join(timeout=5)
        worker.close()
