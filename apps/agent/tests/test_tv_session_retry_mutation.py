"""Retry delay and offline bookkeeping of the TV session, pinned to exact values."""

import logging

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTvRemote
from uniover_agent.core import TvSessionManager


def build(
    rng: float = 0.5, jitter: float = 0.5, steps: tuple[float, ...] = (10.0, 20.0, 40.0)
) -> tuple[TvSessionManager, FakeClock]:
    clock = FakeClock()
    manager = TvSessionManager(
        clock,
        FakeTvRemote(),
        retry_steps=steps,
        jitter=jitter,
        rng=lambda: rng,
        offline_summary_seconds=100.0,
    )
    return manager, clock


@pytest.mark.parametrize(
    ("rng", "expected"),
    [(0.0, 5.0), (0.5, 10.0), (1.0, 15.0), (0.25, 7.5)],
)
def test_the_first_retry_delay_is_the_step_spread_by_the_jitter(
    rng: float, expected: float
) -> None:
    manager, _ = build(rng=rng)
    manager._offline_backoff.note_unreachable("x")
    assert manager._opening.next_attempt_at == pytest.approx(expected)


def test_the_delay_follows_the_steps_and_stays_on_the_last_one() -> None:
    manager, clock = build()
    seen = []
    for _ in range(5):
        before = clock.monotonic()
        manager._offline_backoff.note_unreachable("x")
        seen.append(manager._opening.next_attempt_at - before)
    assert seen == [10.0, 20.0, 40.0, 40.0, 40.0]


def test_the_delay_is_never_negative() -> None:
    manager, _ = build(rng=0.0, jitter=2.0)
    manager._offline_backoff.note_unreachable("x")
    assert manager._opening.next_attempt_at == 0.0


def test_a_sub_second_delay_is_kept() -> None:
    manager, _ = build(steps=(0.2,), jitter=0.0)
    manager._offline_backoff.note_unreachable("x")
    assert manager._opening.next_attempt_at == pytest.approx(0.2)


def test_the_offline_start_and_summary_are_tracked_by_the_summary_interval(
    caplog: pytest.LogCaptureFixture,
) -> None:
    manager, clock = build()
    clock.advance(30.0)
    with caplog.at_level(logging.INFO):
        manager._offline_backoff.note_unreachable("boom")
        assert manager._opening.offline_since == 30.0
        assert manager._opening.last_summary == 30.0
        assert manager._opening.count == 1
        assert [r.levelno for r in caplog.records] == [logging.WARNING]
        assert "boom" in caplog.records[0].getMessage()

        clock.advance(99.0)
        manager._offline_backoff.note_unreachable("boom")
        assert manager._opening.last_summary == 30.0
        assert len(caplog.records) == 1

        clock.advance(1.0)
        manager._offline_backoff.note_unreachable("boom")
    assert manager._opening.offline_since == 30.0
    assert manager._opening.last_summary == 130.0
    assert manager._opening.count == 3
    summary = caplog.records[-1]
    assert summary.levelno == logging.INFO
    assert summary.args == (100 / 60, 3)
