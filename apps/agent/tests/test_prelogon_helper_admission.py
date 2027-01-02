"""Who may talk to the helper on the sign-in screen and its pipe (ADR 0046, required test 8)."""

import contextlib
import ctypes
import os
import threading
from types import SimpleNamespace
from typing import Any

import pytest

from tests.support_prelogon_helper import (
    NETWORK_COMPONENT,
    SESSION,
    USER_SID,
    windows_only,
)
from uniover_agent.adapters import secure_desktop_windows as win
from uniover_agent.core.pc.prelogon import (
    PRELOGON_SID,
    service_sid,
)
from uniover_agent.core.pc.secure_desktop import (
    INTEGRITY_HIGH,
    LOCAL_SERVICE_SID,
    AuditCounters,
    PeerFacts,
    admit_peer,
    service_refusal,
)


@windows_only
def test_the_channel_knows_when_the_other_side_hung_up() -> None:
    import msvcrt  # noqa: PLC0415

    reader, writer = os.pipe()
    try:
        channel = win.PipeChannel(msvcrt.get_osfhandle(reader))
        assert channel.connected()
        os.close(writer)
        assert not channel.connected()
    finally:
        os.close(reader)


@windows_only
def test_the_other_side_is_never_looked_up_on_a_busy_or_closed_handle(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    looked: list[int] = []
    closed: list[int] = []
    reading, release = threading.Event(), threading.Event()

    def read_file(*_: Any) -> bool:
        reading.set()
        release.wait(5)
        return False

    def peek(handle: int, *_: Any) -> bool:
        looked.append(handle)
        return True

    kernel = SimpleNamespace(ReadFile=read_file, PeekNamedPipe=peek, CloseHandle=closed.append)
    monkeypatch.setattr(win, "_kernel32", kernel)
    channel = win.PipeChannel(7)
    assert channel.connected()

    def read() -> None:
        with contextlib.suppress(EOFError):
            channel.read_exact(1)

    reader = threading.Thread(target=read, daemon=True)
    reader.start()
    assert reading.wait(5)
    assert not channel.connected()
    release.set()
    reader.join(5)
    assert channel.connected()
    channel.close()
    channel.close()
    assert not channel.connected()
    assert (looked, closed) == ([7, 7], [7])


# --- who may talk to the helper (8) -----------------------------------------------------------


@pytest.mark.parametrize(
    ("facts", "reason"),
    [
        (NETWORK_COMPONENT, None),
        # The presence service runs as LocalService too, without this service's own identity.
        (PeerFacts(7, 0, LOCAL_SERVICE_SID, INTEGRITY_HIGH), "outro serviço"),
        (PeerFacts(7, 1, LOCAL_SERVICE_SID, INTEGRITY_HIGH, service=True), "outra sessão"),
        (PeerFacts(7, 0, USER_SID, INTEGRITY_HIGH, service=True), "outra conta"),
        (PeerFacts(7, 0, win.SYSTEM_SID, INTEGRITY_HIGH, service=True), "outra conta"),
        (PeerFacts(7, 0, None, None), "outra conta"),
        (PeerFacts(7, 0, LOCAL_SERVICE_SID, 0x2000, service=True), "integridade baixa"),
    ],
)
def test_only_the_network_component_is_admitted(facts: PeerFacts, reason: str | None) -> None:
    class Channel:
        closed = False

        def close(self) -> None:
            self.closed = True

        def read_exact(self, _size: int) -> bytes:
            raise AssertionError("refused before its request is read")

    channel, audit = Channel(), AuditCounters()
    answer = admit_peer(
        channel,
        facts,
        session=SESSION,
        user_sid=PRELOGON_SID,
        slots=threading.BoundedSemaphore(1),
        audit=audit,
        shared=threading.Lock(),
        refusal=service_refusal,
    )
    assert answer == reason
    assert channel.closed is (reason is not None)
    assert (audit.connections, audit.refused) == ((1, 0) if reason is None else (0, 1))


def test_the_service_identity_is_the_one_windows_derives_from_the_name() -> None:
    known = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"
    assert service_sid("TrustedInstaller") == service_sid("trustedinstaller") == known
    assert service_sid("UniOverPresence") != PRELOGON_SID


def test_the_pipe_belongs_to_the_service_identity_and_has_its_own_name() -> None:
    sddl = win.pipe_sddl(PRELOGON_SID)
    assert f";;;{PRELOGON_SID})" in sddl
    assert sddl.count("(A;") == 2  # SYSTEM and the network component
    assert LOCAL_SERVICE_SID not in sddl.replace(PRELOGON_SID, "")
    assert win.prelogon_pipe_name(3) != win.pipe_name(3)


@windows_only
def test_a_process_without_the_service_identity_is_read_as_such() -> None:
    token = win.HANDLE()
    own = win._kernel32.GetCurrentProcess()
    assert win._advapi32.OpenProcessToken(own, win._TOKEN_QUERY, ctypes.byref(token))
    try:
        assert win.token_has_group(token, "S-1-1-0")  # Everyone
        assert not win.token_has_group(token, PRELOGON_SID)
    finally:
        win._kernel32.CloseHandle(token)
    with win._security_attributes(win.pipe_sddl(PRELOGON_SID)) as attributes:
        assert attributes.lpSecurityDescriptor


@windows_only
def test_the_monitors_are_read_with_the_main_one_marked() -> None:
    rows = win.monitor_rows()
    assert [row[0] for row in rows] == list(range(1, len(rows) + 1))
    assert [row[1:3] for row in rows if row[5]] == [(0, 0)]
    assert all(width > 0 and height > 0 for _, _, _, width, height, _ in rows)


@windows_only
def test_the_time_since_boot_moves_forward() -> None:
    first = win.uptime_seconds()
    assert 0 < first <= win.uptime_seconds()
