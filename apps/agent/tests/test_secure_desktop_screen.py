"""Secure desktop screen and capture behavior tests."""

from typing import Any

import pytest

from tests.secure_desktop_test_helpers import (
    SECRET,
    FakeDesktop,
    FlakyDesktop,
    LoopChannel,
    UnreadableDesktop,
    _client,
    _session,
)
from uniover_agent.adapters import secure_desktop_client as bridge
from uniover_agent.adapters.pc_screen_probes import STATE_LOCKED, STATE_OK, secure_state
from uniover_agent.core.pc.secure_desktop import (
    AuditCounters,
    BrokerSession,
    RateLimiter,
)


def test_screen_state_ok_on_secure_desktop_with_helper() -> None:
    assert secure_state(lambda: _client(FakeDesktop("Winlogon"))) == STATE_OK
    assert secure_state(lambda: None) == STATE_LOCKED


def test_screen_state_ok_when_the_helper_already_sees_the_user_desktop() -> None:
    # Unlocked between the agent's probe and the helper's answer: the local grab takes over.
    assert secure_state(lambda: _client(FakeDesktop("Default"))) == STATE_OK


def test_screen_state_survives_a_short_desktop_query_failure() -> None:
    client = _client(UnreadableDesktop(2))
    states = [secure_state(lambda: client) for _ in range(3)]
    assert states == [STATE_OK, STATE_OK, STATE_OK]


def test_screen_state_locks_when_the_desktop_stays_unreadable() -> None:
    now = [0.0]
    client = bridge.BrokerClient(
        lambda: (LoopChannel(_session(UnreadableDesktop(100))), SECRET),
        state_cache_seconds=0,
        monotonic=lambda: now[0],
    )
    states = []
    for _ in range(12):
        states.append(secure_state(lambda: client))
        now[0] += 0.25
    assert states[-1] == STATE_LOCKED


def test_client_capture_reports_an_unreadable_desktop_as_busy() -> None:
    client = _client(UnreadableDesktop(1))
    with pytest.raises(bridge.BrokerBusyError):
        client.capture((0, 0, 4, 2))


def test_capture_secure_encodes_helper_frame() -> None:
    from uniover_agent.adapters.pc_screen_capture import (  # noqa: PLC0415
        DesktopLockedError,
        _capture_secure,
    )
    from uniover_agent.adapters.pc_screen_worker import FrameRequest  # noqa: PLC0415

    request = FrameRequest(width=64, fps=5, marker=0, reset=True, area=(0, 0, 8, 4))
    shot = _capture_secure(request, None, lambda: _client(FakeDesktop("Winlogon")))
    assert (shot.width, shot.height) == (8, 4)
    assert shot.jpeg
    with pytest.raises(DesktopLockedError):
        _capture_secure(request, None, lambda: None)


def test_capture_secure_retries_a_transient_rejection_instead_of_locking() -> None:
    from uniover_agent.adapters.pc_screen_capture import _capture_secure  # noqa: PLC0415
    from uniover_agent.adapters.pc_screen_worker import FrameRequest  # noqa: PLC0415

    request = FrameRequest(width=64, fps=5, marker=0, reset=True, area=(0, 0, 8, 4))
    client = _client(FlakyDesktop(1))
    pauses: list[float] = []
    shot = _capture_secure(request, None, lambda: client, pauses.append)
    assert (shot.width, shot.height) == (8, 4)
    assert len(pauses) == 1


def test_capture_secure_locks_when_rejections_outlast_the_patience() -> None:
    from uniover_agent.adapters.pc_screen_capture import (  # noqa: PLC0415
        DesktopLockedError,
        _capture_secure,
    )
    from uniover_agent.adapters.pc_screen_worker import FrameRequest  # noqa: PLC0415

    request = FrameRequest(width=64, fps=5, marker=0, reset=True, area=(0, 0, 8, 4))
    client = _client(FlakyDesktop(1000))
    now = [0.0]

    def pause(seconds: float) -> None:
        now[0] += seconds

    with pytest.raises(DesktopLockedError):
        _capture_secure(request, None, lambda: client, pause, clock=lambda: now[0], patience=1.0)
    assert 1.0 <= now[0] < 1.1


def test_capture_secure_keeps_the_local_failure_as_the_cause() -> None:
    from uniover_agent.adapters.pc_screen_capture import (  # noqa: PLC0415
        DesktopLockedError,
        _capture_secure,
    )
    from uniover_agent.adapters.pc_screen_worker import FrameRequest  # noqa: PLC0415

    request = FrameRequest(width=64, fps=5, marker=0, reset=True, area=(0, 0, 8, 4))
    client = _client(FakeDesktop("Default"))  # the helper keeps pointing at the user desktop
    now = [0.0]

    def pause(seconds: float) -> None:
        now[0] += seconds

    def local(_request: FrameRequest, _crc: int | None) -> Any:
        raise OSError("screen grab failed")

    with pytest.raises(DesktopLockedError) as raised:
        _capture_secure(
            request, None, lambda: client, pause, local, clock=lambda: now[0], patience=0.2
        )
    assert isinstance(raised.value.__cause__, OSError)
    assert str(raised.value.__cause__) == "screen grab failed"


def test_capture_secure_rides_out_a_lock_screen_transition() -> None:
    # Clock to password box: the helper refused several grabs in a row; 3 x 50 ms closed the screen.
    from uniover_agent.adapters.pc_screen_capture import _capture_secure  # noqa: PLC0415
    from uniover_agent.adapters.pc_screen_worker import FrameRequest  # noqa: PLC0415

    request = FrameRequest(width=64, fps=5, marker=0, reset=True, area=(0, 0, 8, 4))
    client = _client(FlakyDesktop(6))
    now = [0.0]

    def pause(seconds: float) -> None:
        now[0] += seconds

    shot = _capture_secure(request, None, lambda: client, pause, clock=lambda: now[0])
    assert (shot.width, shot.height) == (8, 4)


def test_screen_state_survives_a_rate_limited_state_query() -> None:
    clock = lambda: 0.0  # noqa: E731
    session = BrokerSession(
        SECRET,
        FakeDesktop(),
        AuditCounters(),
        RateLimiter(1e6, 1e6, clock),
        RateLimiter(1e6, 1e6, clock),
        RateLimiter(1.0, 0.0, clock),
    )
    client = bridge.BrokerClient(lambda: (LoopChannel(session), SECRET), state_cache_seconds=0)
    assert secure_state(lambda: client) == STATE_OK


def test_client_capture_reports_rate_limit_as_busy() -> None:
    clock = lambda: 0.0  # noqa: E731
    session = BrokerSession(
        SECRET,
        FakeDesktop(),
        AuditCounters(),
        RateLimiter(1e6, 1e6, clock),
        RateLimiter(1.0, 1.0, clock),
        RateLimiter(1e6, 1e6, clock),
    )
    client = bridge.BrokerClient(lambda: (LoopChannel(session), SECRET))
    assert client.capture((0, 0, 4, 2)) is not None
    with pytest.raises(bridge.BrokerBusyError):
        client.capture((0, 0, 4, 2))


def test_capture_secure_uses_local_grab_when_the_pc_was_just_unlocked() -> None:
    from uniover_agent.adapters.pc_screen_capture import _capture_secure  # noqa: PLC0415
    from uniover_agent.adapters.pc_screen_worker import Capture, FrameRequest  # noqa: PLC0415

    request = FrameRequest(width=64, fps=5, marker=0, reset=True, area=(0, 0, 8, 4))
    local = Capture(1, 8, 4, b"jpeg")
    calls: list[Any] = []

    def grab_local(req: Any, crc: int | None) -> Capture:
        calls.append((req, crc))
        return local

    client = _client(FakeDesktop("Default"))
    shot = _capture_secure(request, None, lambda: client, lambda _s: None, grab_local)
    assert shot is local
    assert calls == [(request, None)]
