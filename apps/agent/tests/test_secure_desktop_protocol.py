"""Secure desktop protocol and Win32 behavior tests."""

from collections.abc import Sequence
from typing import Any

import pytest

from tests.secure_desktop_test_helpers import SID, FakeDesktop, _session
from uniover_agent.adapters import secure_desktop_windows as win
from uniover_agent.composition.secure_desktop import _serve
from uniover_agent.core.pc.secure_desktop import (
    CaptureRequest,
    InputEvent,
    peer_refusal,
)


def test_pipe_and_secret_acls_name_only_system_and_the_user() -> None:
    sddl = win.pipe_sddl(SID)
    assert sddl.startswith("O:SYG:SYD:P(A;;GA;;;SY)")
    assert f";;;{SID})" in sddl
    assert "(ML;;NWNR;;;ME)" in sddl
    # Sem FILE_APPEND_DATA (criar instância) nem gravar atributos para o usuário.
    assert win.PIPE_CLIENT_RIGHTS & 0x4 == 0
    assert win.PIPE_CLIENT_RIGHTS & 0x100 == 0
    assert win.secret_sddl(SID) == f"O:SYG:SYD:P(A;;FA;;;SY)(A;;FR;;;{SID})"
    with pytest.raises(ValueError, match="SID"):
        win.pipe_sddl("S-1-5-21-1;(A;;GA;;;WD)")


def test_helper_command_is_isolated_and_quoted() -> None:
    command = win.helper_command(r"C:\Program Files\UniOver\desktop\python\pythonw.exe", 3, SID)
    assert command.startswith('"C:\\Program Files\\UniOver\\desktop\\python\\pythonw.exe" -I -m')
    assert command.endswith(f"desktop-helper --session 3 --user-sid {SID}")
    assert win.pipe_name(3) == r"\\.\pipe\UniOverDesktop-3"


@pytest.mark.parametrize(
    ("facts", "reason"),
    [
        ((1, SID, 0x2000), None),
        ((1, SID, 0x3000), None),
        ((2, SID, 0x2000), "outra sessão"),
        ((1, "S-1-5-21-9", 0x2000), "outro usuário"),
        ((1, None, 0x2000), "outro usuário"),
        ((1, SID, 0x1000), "integridade baixa"),
        ((1, SID, None), "integridade baixa"),
    ],
)
def test_peer_refusal(facts: tuple[int, str | None, int | None], reason: str | None) -> None:
    session, sid, integrity = facts
    assert (
        peer_refusal(
            client_session=session,
            client_sid=sid,
            client_integrity=integrity,
            session=1,
            user_sid=SID,
        )
        == reason
    )


def test_serve_closes_on_garbage_and_releases_slot() -> None:
    import threading  # noqa: PLC0415

    class Garbage:
        closed = False

        def read_exact(self, size: int) -> bytes:
            return b"\xff" * size

        def write(self, data: bytes) -> None:
            raise AssertionError

        def close(self) -> None:
            self.closed = True

    slots = threading.BoundedSemaphore(1)
    slots.acquire()
    channel = Garbage()
    session = _session(FakeDesktop())
    _serve(channel, session, threading.Lock(), slots)
    assert channel.closed
    assert slots.acquire(blocking=False)
    assert session.audit.rejected == {"protocol": 1}


def test_serve_refuses_a_request_body_before_reading_it() -> None:
    import threading  # noqa: PLC0415

    from uniover_agent.core.pc.secure_desktop import HEADER  # noqa: PLC0415

    class Announcing:
        def __init__(self) -> None:
            self.reads: list[int] = []
            self.chunks = [HEADER.pack(2, 1024), b"{}"]

        def read_exact(self, size: int) -> bytes:
            self.reads.append(size)
            if not self.chunks:
                raise EOFError
            return self.chunks.pop(0)

        def write(self, data: bytes) -> None:
            raise AssertionError

        def close(self) -> None:
            return None

    slots = threading.BoundedSemaphore(1)
    slots.acquire()
    channel = Announcing()
    session = _session(FakeDesktop())
    _serve(channel, session, threading.Lock(), slots)
    assert channel.reads == [HEADER.size]
    assert session.audit.rejected == {"protocol": 1}


@pytest.mark.parametrize("operation", ["send", "grab"])
@pytest.mark.parametrize(
    ("seen", "error"),
    [("Default", "user_desktop"), ("ScreenSaver", "other_desktop"), (None, "failed")],
)
def test_desktop_worker_acts_only_on_a_secure_desktop(
    operation: str, seen: str | None, error: str
) -> None:
    # The broker saw Winlogon; the input desktop may switch before the queued job runs.
    class Tracker:
        def follow(self) -> str | None:
            return seen

        def release(self) -> None:
            return None

    touched: list[str] = []

    def send(_events: Sequence[InputEvent]) -> int:
        touched.append("send")
        return 1

    def grab(_request: CaptureRequest) -> tuple[int, int, bytes]:
        touched.append("grab")
        return 1, 1, b"\0\0\0"

    worker = win.DesktopWorker(
        Tracker(),  # type: ignore[arg-type]
        send,
        grab,
        capture_tracker=Tracker(),  # type: ignore[arg-type]
    )
    session = _session(FakeDesktop())
    session.authenticated = True
    session.desktop.send = worker.send  # type: ignore[method-assign]
    session.desktop.grab = worker.grab  # type: ignore[method-assign]
    header: dict[str, Any] = (
        {"op": "input", "events": [["keyboard", 0, 0, 0, 0, 0x41, 0]]}
        if operation == "send"
        else {"op": "capture", "bbox": [0, 0, 1, 1]}
    )
    try:
        reply, _body, keep = session.handle(header)
    finally:
        worker.close()
    assert touched == []
    assert keep
    assert reply == {"ok": False, "error": error}
    assert session.audit.input_batches == session.audit.captures == 0
    assert session.audit.rejected == {error: 1}


def test_desktop_worker_follows_the_allow_list_it_was_given() -> None:
    class Tracker:
        def follow(self) -> str:
            return "Screen-saver"

        def release(self) -> None:
            return None

    worker = win.DesktopWorker(
        Tracker(),  # type: ignore[arg-type]
        len,
        lambda _request: (1, 1, b"\0\0\0"),
        capture_tracker=Tracker(),  # type: ignore[arg-type]
        secure_desktops=frozenset({"screen-saver"}),
    )
    try:
        assert worker.send([InputEvent("keyboard", 0, vk=65)]) == 1
        assert worker.grab(CaptureRequest(0, 0, 1, 1)) == (1, 1, b"\0\0\0")
    finally:
        worker.close()
