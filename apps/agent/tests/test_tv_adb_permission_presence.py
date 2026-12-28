"""Presença da TV: sinal atrasado, relógio do PC, diagnóstico e carimbo ausente.

Nenhum teste roda o `adb` nem toca a TV: só o manipulador do sinal de presença.
"""

from datetime import UTC, datetime, timedelta

import pytest

from uniover_agent.core import Command, UserActivity, tv_presence_handler


async def test_a_stale_presence_signal_is_ignored() -> None:
    now = datetime(2026, 11, 6, 12, 0, 0, tzinfo=UTC)
    clock = [0.0]
    activity = UserActivity(lambda: clock[0])
    presence = tv_presence_handler(activity, now=lambda: now)

    def command(sent: datetime) -> Command:
        return Command(
            "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8ea1",
            "tv.presence.v1",
            {},
            None,
            sent.isoformat().replace("+00:00", "Z"),
        )

    await presence(command(now - timedelta(seconds=40)))  # o gateway segurou a entrega
    assert not activity.recent()
    await presence(command(now - timedelta(seconds=5)))
    assert activity.recent()


def presence_command(sent: datetime) -> Command:
    return Command(
        "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8ea1",
        "tv.presence.v1",
        {},
        None,
        sent.isoformat().replace("+00:00", "Z"),
    )


async def test_a_pc_clock_a_little_behind_still_counts_but_a_very_late_one_does_not(
    caplog: pytest.LogCaptureFixture,
) -> None:
    now = datetime(2026, 11, 6, 12, 0, 0, tzinfo=UTC)
    activity = UserActivity(lambda: 0.0)
    presence = tv_presence_handler(activity, now=lambda: now)
    await presence(presence_command(now + timedelta(seconds=3)))  # idade -3 s
    assert activity.recent()
    fresh = UserActivity(lambda: 0.0)
    presence = tv_presence_handler(fresh, now=lambda: now)
    with caplog.at_level("WARNING"):
        await presence(presence_command(now + timedelta(seconds=40)))  # relógio 40 s atrás
        await presence(presence_command(now + timedelta(seconds=45)))
        await presence(presence_command(now - timedelta(seconds=40)))
    assert not fresh.recent()
    warnings = [r for r in caplog.records if "presença" in r.getMessage()]
    assert len(warnings) == 1  # avisa uma vez só


async def test_a_refused_presence_signal_is_reported_to_the_diagnostics_hook() -> None:
    now = datetime(2026, 11, 6, 12, 0, 0, tzinfo=UTC)
    refused: list[float] = []
    activity = UserActivity(lambda: 0.0)
    presence = tv_presence_handler(activity, now=lambda: now, on_refused=refused.append)
    await presence(presence_command(now - timedelta(seconds=2)))  # aceito: sem aviso
    await presence(presence_command(now - timedelta(seconds=40)))  # atraso normal de entrega
    await presence(presence_command(now - timedelta(seconds=119)))  # ainda atraso
    assert refused == []
    await presence(
        presence_command(now - timedelta(seconds=300))
    )  # absurdo: relógio do PC adiantado
    await presence(presence_command(now + timedelta(seconds=30)))  # relógio do PC atrasado
    assert [round(age) for age in refused] == [300, -30]  # cada ocorrência; o registrador limita


async def test_a_presence_signal_without_a_usable_timestamp_still_counts() -> None:
    clock = [0.0]
    activity = UserActivity(lambda: clock[0])
    presence = tv_presence_handler(activity)
    await presence(
        Command("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8ea1", "tv.presence.v1", {}, None, None)
    )
    assert activity.recent()
