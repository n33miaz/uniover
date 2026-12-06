"""Casos de borda de `ApiReach` que `test_net_status.py` e `test_tray_status.py` não cobrem."""

import pytest

from uniover_agent.adapters import api_reach
from uniover_agent.adapters.api_reach import ApiReach, shared_api_reach
from uniover_agent.core.net_status import (
    NO_INTERNET_MIN_FAILURES,
    NO_INTERNET_MIN_SECONDS,
    UNKNOWN_PRESENCE,
    NetworkPresence,
    OpenFailure,
)

HOME = NetworkPresence(True)
NO_NETWORK = NetworkPresence(False)
VPN = NetworkPresence(True, detour=True)


class Clock:
    def __init__(self) -> None:
        self.now = 0.0
        self.calls = 0

    def __call__(self) -> float:
        self.calls += 1
        return self.now


def test_fresh_instance_has_no_problem() -> None:
    assert ApiReach(Clock()).problem() is None


def test_forget_and_opened_on_a_fresh_instance_are_harmless() -> None:
    clock = Clock()
    reach = ApiReach(clock)

    reach.forget()
    reach.opened()

    assert reach.problem() is None
    assert clock.calls == 0


def test_only_failed_reads_the_clock() -> None:
    clock = Clock()
    reach = ApiReach(clock)

    reach.failed("dns", HOME)
    reach.problem()
    reach.opened()
    reach.forget()

    assert clock.calls == 1


def test_problem_is_stable_between_reads() -> None:
    reach = ApiReach(Clock())
    reach.failed("server", HOME)

    assert reach.problem() == reach.problem() == "api_down"


def test_the_window_is_measured_from_the_first_failure_to_the_last() -> None:
    clock = Clock()
    reach = ApiReach(clock)
    reach.failed("dns", HOME)
    clock.now = 1.0
    reach.failed("dns", HOME)
    clock.now = NO_INTERNET_MIN_SECONDS - 0.001
    reach.failed("dns", HOME)

    assert reach.problem() is None


def test_the_window_boundary_is_inclusive() -> None:
    clock = Clock()
    reach = ApiReach(clock)
    reach.failed("dns", HOME)
    clock.now = 1.0
    reach.failed("dns", HOME)
    clock.now = NO_INTERNET_MIN_SECONDS
    reach.failed("dns", HOME)

    assert reach.problem() == "no_internet"


def test_the_window_does_not_start_at_clock_zero() -> None:
    clock = Clock()
    clock.now = 10_000.0
    reach = ApiReach(clock)
    for _ in range(NO_INTERNET_MIN_FAILURES):
        reach.failed("unreachable", HOME)
        clock.now += NO_INTERNET_MIN_SECONDS / 2

    assert reach.problem() == "no_internet"


def test_many_failures_in_the_same_instant_are_not_enough() -> None:
    reach = ApiReach(Clock())
    for _ in range(NO_INTERNET_MIN_FAILURES * 10):
        reach.failed("dns", HOME)

    assert reach.problem() is None


def test_a_long_gap_with_too_few_failures_is_not_enough() -> None:
    clock = Clock()
    reach = ApiReach(clock)
    reach.failed("dns", HOME)
    clock.now = 3600.0
    reach.failed("dns", HOME)

    assert reach.problem() is None


def test_ambiguous_failures_never_become_no_internet() -> None:
    clock = Clock()
    reach = ApiReach(clock)
    for _ in range(NO_INTERNET_MIN_FAILURES * 3):
        reach.failed("other", HOME)
        clock.now += NO_INTERNET_MIN_SECONDS

    assert reach.problem() is None


def test_alternating_failures_keep_restarting_the_streak() -> None:
    clock = Clock()
    reach = ApiReach(clock)
    kinds: tuple[OpenFailure, ...] = ("dns", "unreachable")
    for index in range(NO_INTERNET_MIN_FAILURES * 4):
        reach.failed(kinds[index % 2], HOME)
        clock.now += NO_INTERNET_MIN_SECONDS

    assert reach.problem() is None


def test_the_streak_restarts_from_the_switch_not_from_the_first_failure() -> None:
    clock = Clock()
    reach = ApiReach(clock)
    reach.failed("other", HOME)
    clock.now = 100.0
    for _ in range(NO_INTERNET_MIN_FAILURES):
        reach.failed("dns", HOME)
        clock.now += 1.0

    assert reach.problem() is None


def test_forget_in_the_middle_restarts_the_window() -> None:
    clock = Clock()
    reach = ApiReach(clock)
    reach.failed("dns", HOME)
    clock.now = 50.0
    reach.failed("dns", HOME)
    reach.forget()
    clock.now = 100.0
    reach.failed("dns", HOME)
    clock.now = 160.0
    reach.failed("dns", HOME)

    assert reach.problem() is None


def test_the_same_failure_after_a_reset_counts_from_one() -> None:
    clock = Clock()
    reach = ApiReach(clock)
    for _ in range(NO_INTERNET_MIN_FAILURES):
        reach.failed("dns", HOME)
        clock.now += NO_INTERNET_MIN_SECONDS
    assert reach.problem() == "no_internet"

    reach.opened()
    reach.failed("dns", HOME)

    assert reach.problem() is None


def test_problem_is_recomputed_on_every_failure() -> None:
    reach = ApiReach(Clock())
    reach.failed("dns", NO_NETWORK)
    assert reach.problem() == "no_network"

    reach.failed("dns", HOME)

    assert reach.problem() is None


def test_presence_may_change_inside_a_streak() -> None:
    clock = Clock()
    reach = ApiReach(clock)
    reach.failed("dns", NO_NETWORK)
    clock.now = NO_INTERNET_MIN_SECONDS / 2
    reach.failed("dns", UNKNOWN_PRESENCE)
    clock.now = NO_INTERNET_MIN_SECONDS
    reach.failed("dns", HOME)

    assert reach.problem() == "no_internet"


@pytest.mark.parametrize("presence", [UNKNOWN_PRESENCE, VPN])
def test_unknown_presence_or_detour_blocks_no_internet(presence: NetworkPresence) -> None:
    clock = Clock()
    reach = ApiReach(clock)
    for _ in range(NO_INTERNET_MIN_FAILURES):
        reach.failed("dns", presence)
        clock.now += NO_INTERNET_MIN_SECONDS

    assert reach.problem() is None


@pytest.mark.parametrize("presence", [HOME, NO_NETWORK, UNKNOWN_PRESENCE, VPN])
def test_server_failure_is_api_down_whatever_the_presence(presence: NetworkPresence) -> None:
    reach = ApiReach(Clock())

    reach.failed("server", presence)

    assert reach.problem() == "api_down"


def test_a_failing_clock_leaves_the_previous_state_untouched() -> None:
    ticks = iter([0.0])

    def clock() -> float:
        try:
            return next(ticks)
        except StopIteration:
            raise OSError("relógio indisponível") from None

    reach = ApiReach(clock)
    reach.failed("server", HOME)

    with pytest.raises(OSError, match="relógio"):
        reach.failed("dns", NO_NETWORK)

    assert reach.problem() == "api_down"
    reach.forget()  # o travamento foi solto: o objeto continua utilizável
    assert reach.problem() is None


def test_instances_do_not_share_state() -> None:
    first, second = ApiReach(Clock()), ApiReach(Clock())

    first.failed("server", HOME)

    assert first.problem() == "api_down"
    assert second.problem() is None


def test_shared_instance_is_a_single_process_wide_object() -> None:
    assert shared_api_reach() is shared_api_reach()
    assert shared_api_reach() is api_reach._shared
    assert isinstance(shared_api_reach(), ApiReach)
