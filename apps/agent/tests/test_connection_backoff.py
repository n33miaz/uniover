"""Teto por chamada e limites da espera entre reconexões."""

import pytest

from uniover_agent.core.connection_backoff import Backoff, BackoffPolicy


def middle() -> float:
    return 0.5  # fator 1,0: sem jitter


def test_call_cap_below_policy_cap_limits_delay() -> None:
    backoff = Backoff(BackoffPolicy(), middle)
    assert [backoff.next_delay(5.0) for _ in range(5)] == [1, 2, 4, 5, 5]


def test_call_cap_above_policy_cap_is_ignored() -> None:
    backoff = Backoff(BackoffPolicy(base=20.0, cap=30.0), middle)
    assert [backoff.next_delay(100.0) for _ in range(2)] == [20, 30]


@pytest.mark.parametrize(("sample", "expected"), [(0.0, 4.0), (1.0, 5.0)])
def test_jitter_applies_to_the_call_cap_without_exceeding_it(
    sample: float, expected: float
) -> None:
    backoff = Backoff(BackoffPolicy(base=8.0), lambda: sample)
    assert backoff.next_delay(5.0) == pytest.approx(expected)


def test_capped_calls_still_advance_the_attempt() -> None:
    backoff = Backoff(BackoffPolicy(), middle)
    for _ in range(3):
        backoff.next_delay(1.0)
    assert backoff.next_delay() == 8


def test_exponent_stops_growing_after_thirty_two_attempts() -> None:
    backoff = Backoff(BackoffPolicy(cap=1e18), middle)
    delays = [backoff.next_delay() for _ in range(2000)]
    assert delays[31:34] == [2.0**31, 2.0**32, 2.0**32]
    assert delays[-1] == 2.0**32
