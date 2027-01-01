"""Secure desktop core: helper session failure paths and captures returned by Windows."""

from collections.abc import Sequence

import pytest

from uniover_agent.core.pc.secure_desktop import (
    ERROR_FAILED,
    ERROR_NO_DESKTOP,
    ERROR_OTHER_DESKTOP,
    ERROR_PROTOCOL,
    ERROR_RATE,
    ERROR_USER_DESKTOP,
    MAX_CAPTURE_SIDE,
    CaptureRequest,
    InputEvent,
    OtherDesktopError,
    Ready,
    UserDesktopError,
    capture_message,
    input_message,
)

from .support_secure_desktop import Clock, FakeDesktop, _ready, _session

# --- o ajudante: caminhos de falha ------------------------------------------------------------


class RacingDesktop(FakeDesktop):
    """O desktop de entrada muda entre a checagem e a ação (por padrão, volta ao do usuário)."""

    def __init__(self, name: str, error: type[Exception] = UserDesktopError) -> None:
        super().__init__(name)
        self.error = error

    def send(self, events: Sequence[InputEvent], *, ready: Ready = None) -> int:
        raise self.error

    def grab(self, request: CaptureRequest, *, ready: Ready = None) -> tuple[int, int, bytes]:
        raise self.error


class BrokenGrab(FakeDesktop):
    def __init__(self, pixels: bytes | None) -> None:
        super().__init__("Winlogon")
        self.pixels = pixels

    def grab(self, request: CaptureRequest, *, ready: Ready = None) -> tuple[int, int, bytes]:
        if self.pixels is None:
            raise OSError("BitBlt")
        return 2, 2, self.pixels


def test_inaccessible_input_desktop_keeps_connection() -> None:
    session = _ready(FakeDesktop(None))
    reply, body, keep = session.handle({"op": "state"})
    assert (reply, body, keep) == ({"ok": False, "error": ERROR_NO_DESKTOP}, b"", True)
    assert session.audit.rejected == {ERROR_NO_DESKTOP: 1}


def test_desktop_switch_during_action_is_user_desktop() -> None:
    session = _ready(RacingDesktop("Winlogon"))
    key = [InputEvent("keyboard", 0, vk=0x41)]
    assert session.handle(input_message(key))[0] == {"ok": False, "error": ERROR_USER_DESKTOP}
    assert session.handle(capture_message((0, 0, 2, 2)))[0]["error"] == ERROR_USER_DESKTOP
    assert session.audit.input_batches == session.audit.captures == 0
    assert session.audit.rejected == {ERROR_USER_DESKTOP: 2}


def test_desktop_switch_during_action_to_another_desktop_is_refused() -> None:
    session = _ready(RacingDesktop("Winlogon", OtherDesktopError))
    key = [InputEvent("keyboard", 0, vk=0x41)]
    refused = ({"ok": False, "error": ERROR_OTHER_DESKTOP}, b"", True)
    assert session.handle(input_message(key)) == refused
    assert session.handle(capture_message((0, 0, 2, 2))) == refused
    assert session.audit.input_batches == session.audit.input_events == 0
    assert session.audit.captures == 0
    assert session.audit.rejected == {ERROR_OTHER_DESKTOP: 2}


@pytest.mark.parametrize("pixels", [None, b"\x00" * 11])
def test_capture_failure_or_wrong_size_sends_no_body(pixels: bytes | None) -> None:
    session = _ready(BrokenGrab(pixels))
    reply, body, keep = session.handle(capture_message((0, 0, 2, 2)))
    assert (reply, body, keep) == ({"ok": False, "error": ERROR_FAILED}, b"", True)
    assert session.audit.captures == 0


def test_input_rate_limit_counts_events_not_batches() -> None:
    clock = Clock()
    desktop = FakeDesktop("Winlogon")
    session = _ready(desktop, clock)
    batch = [InputEvent("keyboard", 0, vk=0x41)] * 60
    assert session.handle(input_message(batch))[0]["ok"] is True
    assert session.handle(input_message(batch))[0] == {"ok": False, "error": ERROR_RATE}
    assert len(desktop.sent) == 60
    clock.now = 1.0
    assert session.handle(input_message(batch))[0]["ok"] is True


def test_garbage_before_hello_closes_without_auth() -> None:
    session = _session(FakeDesktop())
    reply, _body, keep = session.handle({"op": "nope"})
    assert (reply, keep) == ({"ok": False, "error": ERROR_PROTOCOL}, False)
    assert session.authenticated is False


# --- o ajudante: a captura devolvida pelo Windows ---------------------------------------------


class HugeBytes(bytes):
    """Finge um buffer maior que `MAX_BODY_BYTES` sem alocá-lo."""

    def __len__(self) -> int:
        return MAX_CAPTURE_SIDE * 2026 * 3


class OddGrab(FakeDesktop):
    def __init__(self, width: int, height: int, pixels: bytes) -> None:
        super().__init__("Winlogon")
        self.result = (width, height, pixels)

    def grab(self, request: CaptureRequest, *, ready: Ready = None) -> tuple[int, int, bytes]:
        return self.result


@pytest.mark.parametrize(
    ("width", "height", "pixels"),
    [
        (0, 0, b""),
        (0, 10, b""),
        (10, 0, b""),
        (-2, -2, b"\x00" * 12),
        (MAX_CAPTURE_SIDE + 1, 1, b"\x00" * (3 * (MAX_CAPTURE_SIDE + 1))),
        (1, MAX_CAPTURE_SIDE + 1, b"\x00" * (3 * (MAX_CAPTURE_SIDE + 1))),
        (MAX_CAPTURE_SIDE, 2026, HugeBytes()),
    ],
    ids=["empty", "zero-width", "zero-height", "negative", "wide", "tall", "over-body-limit"],
)
def test_capture_out_of_bounds_sends_no_body(width: int, height: int, pixels: bytes) -> None:
    assert len(pixels) == width * height * 3
    session = _ready(OddGrab(width, height, pixels))
    reply, body, keep = session.handle(capture_message((0, 0, 2, 2)))
    assert (reply, body, keep) == ({"ok": False, "error": ERROR_FAILED}, b"", True)
    assert session.audit.rejected == {ERROR_FAILED: 1}
    assert session.audit.captures == 0


def test_capture_at_the_size_limits_is_sent() -> None:
    session = _ready(OddGrab(MAX_CAPTURE_SIDE, 1, b"\x00" * (3 * MAX_CAPTURE_SIDE)))
    assert session.handle(capture_message((0, 0, 2, 2)))[0] == {
        "ok": True,
        "w": MAX_CAPTURE_SIDE,
        "h": 1,
    }
