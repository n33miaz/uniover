"""A espera da TV offline testada direto, sem a sessão: limites, volta e zeragem."""

import logging
from dataclasses import replace

import pytest

from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.core.tv.session_backoff import OfflineBackoff
from uniover_agent.core.tv.session_defaults import COMMAND_RETRY_FLOOR_SECONDS
from uniover_agent.core.tv.session_types import TV_UNREACHABLE, OpeningFailures, TvSessionError

LOGGER = "uniover_agent.core.tv.session"
STEPS = (10.0, 20.0, 40.0)


def build(
    *,
    steps: tuple[float, ...] = STEPS,
    jitter: float = 0.0,
    draws: tuple[float, ...] = (),
) -> tuple[OfflineBackoff, OpeningFailures, FakeClock]:
    clock, opening = FakeClock(), OpeningFailures()
    values = iter(draws)
    backoff = OfflineBackoff(
        clock,
        opening,
        retry_steps=steps,
        jitter=jitter,
        rng=lambda: next(values, 0.5),
        offline_summary_seconds=100.0,
    )
    return backoff, opening, clock


@pytest.mark.parametrize("interactive", [False, True])
def test_a_tv_that_is_not_offline_never_cools_down(interactive: bool) -> None:
    backoff, opening, clock = build()
    opening.next_attempt_at = 60.0
    opening.last_attempt_at = clock.monotonic()

    backoff.raise_if_cooling_down(interactive=interactive)


@pytest.mark.parametrize("interactive", [False, True])
def test_an_offline_tv_without_a_recorded_attempt_waits_for_the_next_one(
    interactive: bool,
) -> None:
    backoff, _, clock = build()
    backoff.note_unreachable("x")
    clock.advance(9.0)

    with pytest.raises(TvSessionError) as caught:
        backoff.raise_if_cooling_down(interactive=interactive)

    assert caught.value.code == TV_UNREACHABLE
    assert caught.value.may_have_sent is False
    clock.advance(1.0)
    backoff.raise_if_cooling_down(interactive=interactive)


def test_only_an_interactive_command_uses_the_retry_floor() -> None:
    backoff, opening, clock = build(steps=(60.0,))
    opening.last_attempt_at = clock.monotonic()
    backoff.note_unreachable("x")
    clock.advance(COMMAND_RETRY_FLOOR_SECONDS)

    backoff.raise_if_cooling_down(interactive=True)
    with pytest.raises(TvSessionError):
        backoff.raise_if_cooling_down(interactive=False)


def test_checking_the_cooldown_changes_nothing() -> None:
    backoff, opening, _ = build()
    backoff.note_unreachable("x")
    before = replace(opening)

    with pytest.raises(TvSessionError):
        backoff.raise_if_cooling_down(interactive=False)

    assert opening == before


def test_each_failure_draws_its_own_jitter() -> None:
    backoff, opening, _ = build(jitter=0.5, draws=(0.0, 1.0))

    backoff.note_unreachable("x")
    assert opening.next_attempt_at == 5.0
    backoff.note_unreachable("x")
    assert opening.next_attempt_at == 30.0


def test_a_single_step_is_repeated() -> None:
    backoff, opening, clock = build(steps=(7.0,))

    for _ in range(3):
        backoff.note_unreachable("x")
        assert opening.next_attempt_at == clock.monotonic() + 7.0
        clock.advance(7.0)


def test_each_summary_starts_a_new_interval(caplog: pytest.LogCaptureFixture) -> None:
    backoff, _, clock = build()
    with caplog.at_level(logging.INFO, logger=LOGGER):
        backoff.note_unreachable("x")
        for seconds in (150.0, 99.0, 1.0):
            clock.advance(seconds)
            backoff.note_unreachable("x")

    summaries = [r.args for r in caplog.records if r.levelno == logging.INFO]
    assert summaries == [(150.0 / 60, 2), (250.0 / 60, 4)]


def test_coming_back_online_reports_the_outage_and_clears_it(
    caplog: pytest.LogCaptureFixture,
) -> None:
    backoff, opening, clock = build()
    clock.advance(5.0)
    backoff.note_unreachable("x")
    backoff.note_unreachable("x")
    clock.advance(42.0)
    caplog.clear()

    with caplog.at_level(logging.INFO, logger=LOGGER):
        backoff.note_online()

    assert [(r.name, r.levelno, r.args) for r in caplog.records] == [
        (LOGGER, logging.INFO, (42.0, 2))
    ]
    assert opening == OpeningFailures()
    backoff.raise_if_cooling_down(interactive=False)


def test_an_online_tv_reports_nothing(caplog: pytest.LogCaptureFixture) -> None:
    backoff, opening, _ = build()

    with caplog.at_level(logging.DEBUG, logger=LOGGER):
        backoff.note_online()

    assert caplog.records == []
    assert opening == OpeningFailures()


def test_reset_is_silent_and_keeps_what_is_not_about_being_offline(
    caplog: pytest.LogCaptureFixture,
) -> None:
    backoff, opening, _ = build()
    opening.certificate_refusals = 2
    opening.last_certificate_refusal_at = 3.0
    opening.last_attempt_at = 4.0
    backoff.note_unreachable("x")
    caplog.clear()

    with caplog.at_level(logging.DEBUG, logger=LOGGER):
        backoff.reset()

    assert caplog.records == []
    assert opening == OpeningFailures(
        certificate_refusals=2, last_certificate_refusal_at=3.0, last_attempt_at=4.0
    )


def test_an_outage_after_a_reset_starts_from_the_first_step(
    caplog: pytest.LogCaptureFixture,
) -> None:
    backoff, opening, clock = build()
    for _ in range(3):
        backoff.note_unreachable("x")
    backoff.reset()
    caplog.clear()
    clock.advance(500.0)

    with caplog.at_level(logging.INFO, logger=LOGGER):
        backoff.note_unreachable("again")

    assert (opening.count, opening.offline_since) == (1, 500.0)
    assert opening.next_attempt_at == 500.0 + STEPS[0]
    assert [(r.name, r.levelno, r.args) for r in caplog.records] == [
        (LOGGER, logging.WARNING, ("again",))
    ]
