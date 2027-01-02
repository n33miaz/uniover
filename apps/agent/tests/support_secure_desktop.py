"""Shared fakes and session builders for the secure desktop core tests."""

from collections.abc import Sequence

from uniover_agent.core.pc.secure_desktop import (
    SECRET_BYTES,
    AuditCounters,
    BrokerSession,
    CaptureRequest,
    InputEvent,
    RateLimiter,
    Ready,
    hello_message,
)

SECRET = bytes(range(SECRET_BYTES))


class Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


class FakeDesktop:
    def __init__(self, name: str | None = "Winlogon") -> None:
        self.name = name
        self.sent: list[InputEvent] = []
        self.grabs: list[CaptureRequest] = []
        self.fail = False

    def current(self) -> str | None:
        return self.name

    def send(self, events: Sequence[InputEvent], *, ready: Ready = None) -> int:
        if self.fail:
            raise OSError("recusado")
        self.sent.extend(events)
        return len(events)

    def grab(self, request: CaptureRequest, *, ready: Ready = None) -> tuple[int, int, bytes]:
        self.grabs.append(request)
        width, height = request.right - request.left, request.bottom - request.top
        return width, height, b"\x01" * (width * height * 3)


def _session(desktop: FakeDesktop, clock: Clock | None = None) -> BrokerSession:
    tick = clock or Clock()
    return BrokerSession(
        secret=SECRET,
        desktop=desktop,
        audit=AuditCounters(),
        events=RateLimiter(100, 100, tick),
        captures=RateLimiter(2, 2, tick),
        states=RateLimiter(100, 100, tick),
    )


SID = "S-1-5-21-1-2-3-1001"


def _ready(desktop: FakeDesktop, clock: Clock | None = None) -> BrokerSession:
    session = _session(desktop, clock)
    assert session.handle(hello_message(SECRET))[0]["ok"] is True
    return session
