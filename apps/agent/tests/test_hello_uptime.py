"""O tempo ligado do PC no `hello`: vai quando lido e dentro do contrato; nunca barra a conexão."""

import asyncio
from collections.abc import Callable
from typing import Any

import pytest

from uniover_agent.adapters.absence_diary import windows_uptime_seconds
from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.core import EnvelopeFactory, EnvelopeGate
from uniover_agent.core.connection import UPTIME_SECONDS_MAX, ConnectionSupervisor

from .support_connection import WaitingClock, settle

AGENT_ID = "pc-casa"


async def _process(raw: str | bytes) -> None:
    return None


async def first_hello(uptime_seconds: Callable[[], Any] | None) -> dict[str, Any]:
    clock = FakeClock()
    transport = FakeTransport([[]] * 3)
    supervisor = ConnectionSupervisor(
        transport,
        _process,
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
        clock,
        lambda: 0.5,
        agent_version="0.1.0",
        capabilities=["transport.keepalive.v1"],
        uptime_seconds=uptime_seconds,
    )
    task = asyncio.create_task(supervisor.run())
    for _ in range(200):
        if transport.sent:
            break
        await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    hello: dict[str, Any] = transport.sent[0]
    assert hello["type"] == "agent.hello.v1"
    return hello


async def test_the_hello_carries_the_uptime_read_at_that_moment() -> None:
    hello = await first_hello(lambda: 5400)
    assert hello["body"]["uptimeSeconds"] == 5400


async def test_a_just_booted_pc_still_reports_zero() -> None:
    hello = await first_hello(lambda: 0)
    assert hello["body"]["uptimeSeconds"] == 0


async def test_without_a_reader_the_hello_is_the_same_as_before() -> None:
    hello = await first_hello(None)
    assert "uptimeSeconds" not in hello["body"]


async def test_an_api_that_does_not_accept_the_field_gets_none() -> None:
    hello = await first_hello(lambda: None)
    assert "uptimeSeconds" not in hello["body"]


async def test_a_failing_read_never_blocks_the_hello() -> None:
    def broken() -> int:
        raise OSError("sem acesso")

    hello = await first_hello(broken)
    assert "uptimeSeconds" not in hello["body"]
    assert hello["body"]["agentVersion"] == "0.1.0"


@pytest.mark.parametrize("bad", [-1, UPTIME_SECONDS_MAX + 1, True, 12.5, "5400"])
async def test_a_value_outside_the_contract_is_left_out(bad: object) -> None:
    hello = await first_hello(lambda: bad)
    assert "uptimeSeconds" not in hello["body"]


def test_the_windows_reading_is_a_non_negative_number_or_nothing() -> None:
    seconds = windows_uptime_seconds()
    assert seconds is None or seconds >= 0


async def test_the_hello_after_a_reconnect_reads_the_uptime_again() -> None:
    clock = WaitingClock()
    transport = FakeTransport([[], []])  # cada sessão vazia cai logo depois do hello
    readings = iter([100, 200])
    supervisor = ConnectionSupervisor(
        transport,
        _process,
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
        clock,
        lambda: 0.5,
        agent_version="0.1.0",
        capabilities=[],
        uptime_seconds=lambda: next(readings),
    )

    task = asyncio.create_task(supervisor.run())
    try:
        assert await settle(lambda: len(clock.sleeps) == 1)
        assert [hello["body"]["uptimeSeconds"] for hello in transport.sent] == [100]

        # Solta só a espera em curso; a próxima volta a bloquear, sem terceira conexão.
        clock.release.set()
        clock.release.clear()
        assert await settle(lambda: len(clock.sleeps) == 2)
        assert [hello["type"] for hello in transport.sent] == ["agent.hello.v1"] * 2
        assert [hello["body"]["uptimeSeconds"] for hello in transport.sent] == [100, 200]
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
