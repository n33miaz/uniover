"""Bordas do vigia: o corte do descanso por comando, a escada de descansos e a reabertura que falha.

Relógio falso e controle falso, como em `test_tv_watchdog.py`: nada fala com a rede nem com o ADB.
"""

import pytest

from uniover_agent.core import SessionState
from uniover_agent.ports import AdbUnavailable, TvUnreachable

from .test_tv_watchdog import Rig, state_of


@pytest.mark.parametrize(("since_last_attempt", "tries_again"), [(59.0, False), (60.0, True)])
async def test_a_command_cuts_a_long_rest_only_after_the_first_step(
    since_last_attempt: float, tries_again: bool
) -> None:
    rig = Rig(budget_seconds=31, cooldowns=(60.0, 600.0))
    attempted_at: list[float] = []

    async def note_attempt() -> None:
        attempted_at.append(rig.clock.monotonic())

    rig.restart_hook = note_attempt
    await rig.watchdog.handle()
    rig.clock.advance(60)
    await rig.watchdog.handle()  # segunda falha seguida: descanso de 600 s
    assert rig.restarts == 6

    rig.clock.advance(attempted_at[-1] + since_last_attempt - rig.clock.monotonic())
    rig.watchdog.request_after_command()
    await rig.watchdog.handle()

    assert rig.restarts == (9 if tries_again else 6)


async def test_a_successful_repair_brings_the_rest_back_to_the_first_step() -> None:
    rig = Rig(budget_seconds=31)
    await rig.watchdog.handle()  # falha: 60 s
    rig.clock.advance(60)
    rig.ports = [False, True]
    await rig.watchdog.handle()  # religa
    assert state_of(rig.manager) is SessionState.HOT
    rig.clock.advance(3600)
    assert await rig.manager.hibernate_if_idle()

    rig.ports = [False]
    await rig.watchdog.handle()  # nova falha: volta a 60 s, não sobe para 120 s
    restarts = rig.restarts
    rig.clock.advance(60)
    await rig.watchdog.handle()

    assert rig.restarts == restarts + 3


async def test_a_missing_adb_stops_at_once_and_a_command_cannot_cut_the_hour() -> None:
    rig = Rig()
    rig.restart_script = [AdbUnavailable("sem adb no PC")]
    await rig.watchdog.handle()
    assert rig.restarts == 1
    assert rig.clock.sleeps == []
    assert await rig.sent_kinds() == ["repair_started", "adb_unreachable"]
    assert rig.transport.sent[-1]["body"]["severity"] == "warn"

    rig.clock.advance(3599)
    rig.watchdog.request_after_command()
    await rig.watchdog.handle()
    assert rig.restarts == 1

    rig.clock.advance(1)
    await rig.watchdog.handle()
    assert rig.restarts == 2


async def test_a_session_that_cannot_reopen_does_not_undo_the_repair() -> None:
    rig = Rig()
    rig.ports = [False, True]
    rig.remote.connect_errors = [TvUnreachable("ainda subindo")] * 20

    await rig.watchdog.handle()  # a falha da reabertura não sai do vigia

    assert len(rig.remote.connect_errors) < 20  # a reabertura foi mesmo tentada
    assert state_of(rig.manager) not in (SessionState.HOT, SessionState.REPAIRING)
    assert await rig.sent_kinds() == ["repair_started", "repaired"]
    assert rig.remote.keys == []
    # Reparo bem-sucedido não deixa descanso: o próximo aviso confere as portas de novo.
    checks = rig.checks
    await rig.watchdog.handle()
    assert rig.checks == checks + 1
