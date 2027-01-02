"""Handlers de energia: bloquear, desligar, reiniciar, suspender e encerrar a sessão."""

import asyncio

import pytest

from uniover_agent.core import Command, ResultStatus
from uniover_agent.core.pc import pc_power_handler

from .support_pc_handlers import FakePower, build, run


async def test_lock_shutdown_and_cancel() -> None:
    handlers, _, power, _ = build()
    await run(handlers["pc.power.v1"], {"action": "LOCK"})
    await run(handlers["pc.power.v1"], {"action": "SHUTDOWN"})
    await run(handlers["pc.power.v1"], {"action": "CANCEL_SHUTDOWN"})
    assert power.calls == [("lock",), ("shutdown", 45), ("cancel", None)]


async def test_the_countdown_is_identified_by_the_command_that_asked_for_it() -> None:
    power = FakePower()
    handler = pc_power_handler(power, shutdown_delay_seconds=30)
    await handler(Command("cmd-1", "pc.power.v1", {"action": "SHUTDOWN"}))
    await handler(Command("cmd-2", "pc.power.v2", {"action": "RESTART"}))
    assert power.countdowns == ["cmd-1", "cmd-2"]


async def test_the_cancel_carries_the_countdown_the_app_shows() -> None:
    power = FakePower()
    handler = pc_power_handler(power, shutdown_delay_seconds=30)
    body = {"action": "CANCEL_SHUTDOWN", "countdownId": "cmd-1"}
    await handler(Command("cmd-2", "pc.power.v1", body))
    assert power.calls == [("cancel", "cmd-1")]


async def test_a_cancel_of_a_countdown_that_already_ended_says_nothing_was_cancelled() -> None:
    power = FakePower()
    handler = pc_power_handler(power, shutdown_delay_seconds=30)
    result = await handler(
        Command("cmd-3", "pc.power.v1", {"action": "CANCEL_SHUTDOWN", "countdownId": "gone"})
    )
    assert result.status is ResultStatus.REJECTED
    assert result.code == "power_countdown_gone"


async def test_sleep_answers_first_and_suspends_afterwards() -> None:
    power = FakePower()
    handler = pc_power_handler(power, shutdown_delay_seconds=30, sleep_delay_seconds=0.01)
    result = await handler(Command("1", "pc.power.v1", {"action": "SLEEP"}))
    # O resultado já voltou e o PC ainda não adormeceu: a resposta sai antes de a conexão cair.
    assert result.status is ResultStatus.OK
    assert power.calls == []
    await asyncio.wait_for(power.slept.wait(), 2)
    assert power.calls == [("sleep",)]


async def test_restart_uses_the_same_countdown_as_shutdown_and_can_be_cancelled() -> None:
    handlers, _, power, _ = build()
    assert "pc.power.v1" in handlers
    assert "pc.power.v2" in handlers
    status = await run(handlers["pc.power.v2"], {"action": "RESTART"})
    await run(handlers["pc.power.v2"], {"action": "CANCEL_SHUTDOWN"})
    assert status is ResultStatus.OK
    assert power.calls == [("restart", 45), ("cancel", None)]


async def test_monitor_off_is_immediate_and_leaves_the_pc_on() -> None:
    handlers, _, power, _ = build()
    status = await run(handlers["pc.power.v2"], {"action": "MONITOR_OFF"})
    assert status is ResultStatus.OK
    assert power.calls == [("monitor_off",)]


@pytest.mark.parametrize(("action", "call"), [("HIBERNATE", "hibernate"), ("LOGOFF", "log_off")])
async def test_hibernate_and_log_off_answer_first_and_act_afterwards(
    action: str, call: str
) -> None:
    power = FakePower()
    handler = pc_power_handler(power, shutdown_delay_seconds=30, sleep_delay_seconds=0.01)
    result = await handler(Command("1", "pc.power.v2", {"action": action}))
    # O agente cai com a sessão e a conexão cai com o PC: a resposta precisa sair antes.
    assert result.status is ResultStatus.OK
    assert power.calls == []
    await asyncio.wait_for(power.done.wait(), 2)
    assert power.calls == [(call,)]


async def test_hibernate_is_refused_with_its_own_code_when_hibernation_is_off() -> None:
    power = FakePower(hibernation=False)
    handler = pc_power_handler(power, shutdown_delay_seconds=30, sleep_delay_seconds=0)
    result = await handler(Command("1", "pc.power.v2", {"action": "HIBERNATE"}))
    await asyncio.sleep(0.05)
    assert result.status is ResultStatus.REJECTED
    assert result.code == "hibernation_unavailable"
    assert power.calls == []


async def test_a_failing_log_off_is_logged_and_does_not_crash(
    caplog: pytest.LogCaptureFixture,
) -> None:
    class Broken(FakePower):
        def log_off(self) -> None:
            raise OSError("recusou")

    pending: list[asyncio.Future[None]] = []
    handler = pc_power_handler(
        Broken(),
        shutdown_delay_seconds=30,
        sleep_delay_seconds=0,
        spawn=lambda coroutine: pending.append(asyncio.ensure_future(coroutine)),
    )
    await handler(Command("1", "pc.power.v2", {"action": "LOGOFF"}))
    with caplog.at_level("WARNING"):
        await asyncio.gather(*pending)
    assert "não foi possível encerrar a sessão" in caplog.text


async def test_a_failing_suspend_is_logged_and_does_not_crash(
    caplog: pytest.LogCaptureFixture,
) -> None:
    class Broken(FakePower):
        def sleep(self) -> None:
            raise OSError("recusou")

    pending: list[asyncio.Future[None]] = []
    handler = pc_power_handler(
        Broken(),
        shutdown_delay_seconds=30,
        sleep_delay_seconds=0,
        spawn=lambda coroutine: pending.append(asyncio.ensure_future(coroutine)),
    )
    await handler(Command("1", "pc.power.v1", {"action": "SLEEP"}))
    with caplog.at_level("WARNING"):
        await asyncio.gather(*pending)
    assert "não foi possível suspender" in caplog.text
