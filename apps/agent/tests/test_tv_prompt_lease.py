"""A concessão da tela de espera e a porta única que abre o que pode fazer a TV perguntar."""

import asyncio
from datetime import UTC, datetime, timedelta

import pytest

from uniover_agent.core.domain import Command, ResultStatus
from uniover_agent.core.tv.prompt_lease import (
    PermissionScreenRequired,
    PromptGuard,
    PromptLeases,
    tv_permission_lease_handler,
)


class Ticks:
    def __init__(self) -> None:
        self.now = 100.0

    def __call__(self) -> float:
        return self.now


def test_lease_expires_by_deadline_and_calls_on_end_once() -> None:
    ticks = Ticks()
    leases = PromptLeases(ticks, max_seconds=30)
    ended: list[int] = []
    leases.on_end(lambda: ended.append(1))
    leases.grant("a", 10)
    assert leases.active
    ticks.now += 11
    assert not leases.active
    assert not leases.active
    assert ended == [1]


def test_seconds_above_the_setting_are_capped_and_zero_closes() -> None:
    ticks = Ticks()
    leases = PromptLeases(ticks, max_seconds=30)
    ended: list[int] = []
    leases.on_end(lambda: ended.append(1))
    leases.grant("a", 120)
    ticks.now += 31
    assert not leases.active
    leases.grant("b", 20)
    leases.grant("c", 20)
    leases.grant("b", 0)
    assert leases.active
    leases.grant("c", 0)
    assert not leases.active
    assert ended == [1, 1]


@pytest.mark.asyncio
async def test_timer_ends_the_lease_without_anyone_reading() -> None:
    ticks = Ticks()

    async def sleep(seconds: float) -> None:
        ticks.now += max(seconds, 0.01)
        await asyncio.sleep(0)

    leases = PromptLeases(ticks, max_seconds=30, sleep=sleep)
    ended = asyncio.Event()
    leases.on_end(ended.set)
    runner = asyncio.create_task(leases.run())
    leases.grant("a", 5)
    await asyncio.wait_for(ended.wait(), 2)
    runner.cancel()
    await asyncio.gather(runner, return_exceptions=True)


@pytest.mark.asyncio
async def test_guard_refuses_without_lease_and_never_runs_the_action() -> None:
    ran: list[int] = []

    async def action() -> int:
        ran.append(1)
        return 1

    guard = PromptGuard(PromptLeases(Ticks()))
    with pytest.raises(PermissionScreenRequired):
        await guard.under_lease(action, lambda: None)
    assert ran == []


@pytest.mark.asyncio
async def test_guard_stops_the_pending_connection_when_the_lease_ends() -> None:
    leases = PromptLeases(Ticks())
    leases.grant("a", 10)
    release = asyncio.Event()
    stopped: list[int] = []

    async def action() -> int:
        await release.wait()
        raise ConnectionError

    def stop() -> None:
        stopped.append(1)
        release.set()

    guard = PromptGuard(leases)
    waiting = asyncio.create_task(guard.under_lease(action, stop))
    await asyncio.sleep(0)
    leases.grant("a", 0)
    with pytest.raises(PermissionScreenRequired):
        await asyncio.wait_for(waiting, 2)
    assert stopped == [1]


@pytest.mark.asyncio
async def test_terminal_guard_is_the_declared_exception() -> None:
    async def action() -> int:
        return 7

    assert await PromptGuard.at_terminal().under_lease(action, lambda: None) == 7


def _command(sent_at: datetime, **body: object) -> Command:
    return Command("1", "tv.permission.lease.v1", body, sent_at=sent_at.isoformat())


@pytest.mark.asyncio
async def test_delayed_lease_does_not_count_but_close_always_does() -> None:
    leases = PromptLeases(Ticks())
    handler = tv_permission_lease_handler(leases)
    old = datetime.now(UTC) - timedelta(seconds=60)
    result = await handler(_command(old, leaseId="a", seconds=20))
    assert result.status is ResultStatus.OK
    assert not leases.active
    fresh = datetime.now(UTC)
    await handler(_command(fresh, leaseId="a", seconds=20))
    assert leases.active
    await handler(_command(old, leaseId="a", seconds=0))
    assert not leases.active


def test_uma_renovacao_atrasada_nao_reabre_a_tela_fechada() -> None:
    leases = PromptLeases(lambda: 0.0)
    leases.grant("a", 15)
    leases.grant("a", 0)
    leases.grant("a", 15)
    assert not leases.active
    leases.grant("b", 15)
    assert leases.active
