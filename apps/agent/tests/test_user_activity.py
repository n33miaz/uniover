"""Limites da presença da TV: bordas da janela e da idade do sinal, `ts` inválido e parâmetros."""

from datetime import UTC, datetime, timedelta

import pytest

from uniover_agent.core import Command, CommandResult, ResultStatus, UserActivity
from uniover_agent.core.tv.user_activity import tv_presence_handler

NOW = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)
COMMAND_ID = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8ea1"


def signal(sent_at: str | None) -> Command:
    return Command(COMMAND_ID, "tv.presence.v1", sent_at=sent_at)


def aged(seconds: float) -> Command:
    return signal((NOW - timedelta(seconds=seconds)).isoformat())


@pytest.mark.parametrize(
    ("elapsed", "expected"),
    [(0.0, True), (60.0, True), (60.001, False)],
)
def test_the_default_window_includes_its_last_instant(elapsed: float, expected: bool) -> None:
    clock = [0.0]
    activity = UserActivity(lambda: clock[0])
    activity.touch()

    clock[0] = elapsed

    assert activity.recent() is expected


def test_a_new_touch_restarts_a_custom_window() -> None:
    clock = [0.0]
    activity = UserActivity(lambda: clock[0], window_seconds=10.0)
    activity.touch()
    clock[0] = 8.0
    activity.touch()

    clock[0] = 18.0
    assert activity.recent()
    clock[0] = 18.001
    assert not activity.recent()


@pytest.mark.parametrize(
    ("age", "accepted", "reported"),
    [
        (15.0, True, False),
        (15.001, False, False),
        (120.0, False, False),
        (120.001, False, True),
        (-5.0, True, False),
        (-5.001, False, True),
    ],
)
async def test_the_signal_age_limits(age: float, accepted: bool, reported: bool) -> None:
    refused: list[float] = []
    activity = UserActivity(lambda: 0.0)
    handle = tv_presence_handler(activity, now=lambda: NOW, on_refused=refused.append)

    result = await handle(aged(age))

    assert result == CommandResult(COMMAND_ID, ResultStatus.OK)
    assert activity.recent() is accepted
    assert refused == ([age] if reported else [])


@pytest.mark.parametrize(
    "sent_at",
    ["", "not a date", "2000-01-01T00:00:00"],
    ids=["empty", "unparsable", "without_timezone"],
)
async def test_an_unusable_timestamp_counts_as_fresh(sent_at: str) -> None:
    activity = UserActivity(lambda: 0.0)
    handle = tv_presence_handler(activity, now=lambda: NOW)

    await handle(signal(sent_at))

    assert activity.recent()


async def test_a_timestamp_in_another_timezone_is_compared_as_an_instant() -> None:
    activity = UserActivity(lambda: 0.0)
    handle = tv_presence_handler(activity, now=lambda: NOW)

    await handle(signal("2026-01-01T08:59:50-03:00"))

    assert activity.recent()


@pytest.mark.parametrize(
    ("age", "accepted"),
    [(30.0, True), (30.001, False), (-1.0, True), (-1.001, False)],
)
async def test_the_age_limits_are_configurable(age: float, accepted: bool) -> None:
    activity = UserActivity(lambda: 0.0)
    handle = tv_presence_handler(
        activity, now=lambda: NOW, max_age_seconds=30.0, max_skew_seconds=1.0
    )

    await handle(aged(age))

    assert activity.recent() is accepted


async def test_an_ordinary_delivery_delay_is_refused_without_a_warning(
    caplog: pytest.LogCaptureFixture,
) -> None:
    activity = UserActivity(lambda: 0.0)
    handle = tv_presence_handler(activity, now=lambda: NOW)

    with caplog.at_level("WARNING"):
        await handle(aged(60.0))

    assert not activity.recent()
    assert caplog.records == []


async def test_a_refused_signal_does_not_extend_the_window() -> None:
    clock = [0.0]
    activity = UserActivity(lambda: clock[0])
    handle = tv_presence_handler(activity, now=lambda: NOW)
    await handle(aged(0.0))
    clock[0] = 50.0

    await handle(aged(16.0))

    clock[0] = 60.001
    assert not activity.recent()
