"""Secure desktop core: helper supervisor."""

from uniover_agent.core.pc.secure_desktop import (
    NO_SESSION,
    HelperSupervisor,
    Launch,
    Stop,
    SupervisorTimings,
    Wait,
)

from .support_secure_desktop import SID

# --- supervisor -------------------------------------------------------------------------------


def test_supervisor_launches_in_console_session_with_user() -> None:
    supervisor = HelperSupervisor()
    assert supervisor.decide(1, SID, False, 0.0) == Launch(1, SID)
    assert supervisor.decide(NO_SESSION, SID, False, 0.0) == Wait()
    assert supervisor.decide(1, None, False, 0.0) == Wait()


def test_supervisor_restarts_on_session_switch() -> None:
    supervisor = HelperSupervisor()
    supervisor.launched(Launch(1, SID), 0.0)
    assert supervisor.decide(1, SID, True, 1.0) == Wait()
    assert isinstance(supervisor.decide(2, "S-1-5-21-9", True, 2.0), Stop)
    supervisor.stopped(2.0, crashed=False)
    assert supervisor.decide(2, "S-1-5-21-9", False, 2.0) == Launch(2, "S-1-5-21-9")


def test_supervisor_stops_when_user_logs_off() -> None:
    supervisor = HelperSupervisor()
    supervisor.launched(Launch(1, SID), 0.0)
    assert isinstance(supervisor.decide(1, None, True, 1.0), Stop)


def test_supervisor_backs_off_after_quick_crashes_and_resets_after_healthy_run() -> None:
    timings = SupervisorTimings(backoff_first=2, backoff_max=8, healthy_after=60)
    supervisor = HelperSupervisor(timings)
    waits = []
    now = 0.0
    for _ in range(4):
        supervisor.launched(Launch(1, SID), now)
        assert isinstance(supervisor.decide(1, SID, False, now + 1), Stop)
        supervisor.stopped(now + 1, crashed=True)
        waits.append(supervisor.backoff)
        assert supervisor.decide(1, SID, False, now + 1) == Wait()
        now = supervisor.next_try
    assert waits == [2, 4, 8, 8]
    supervisor.launched(Launch(1, SID), now)
    supervisor.stopped(now + 100, crashed=True)
    assert supervisor.backoff == 0
    assert supervisor.decide(1, SID, False, now + 100) == Launch(1, SID)


def test_supervisor_failed_launch_waits() -> None:
    supervisor = HelperSupervisor(SupervisorTimings(backoff_first=5))
    supervisor.launch_failed(0.0)
    assert supervisor.decide(1, SID, False, 1.0) == Wait()
    assert supervisor.decide(1, SID, False, 5.0) == Launch(1, SID)


def test_supervisor_restarts_helper_that_exited() -> None:
    supervisor = HelperSupervisor()
    supervisor.launched(Launch(1, SID), 0.0)
    assert supervisor.decide(1, SID, False, 1.0) == Stop("ajudante saiu")
