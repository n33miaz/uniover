"""O tempo ligado do PC no `hello`: vai quando lido e dentro do contrato; nunca barra a conexão."""

import asyncio
from collections.abc import Callable
from typing import Any

import pytest

from uniover_agent.adapters.absence_diary import windows_uptime_seconds
from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.core import EnvelopeFactory, EnvelopeGate
from uniover_agent.core.connection import UPTIME_SECONDS_MAX, ConnectionSupervisor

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


async def test_reconnect_hello_carries_uptime_read_at_that_moment() -> None:
    """Each reconnect hello reads uptime at send time; monotonic clock drives backoff."""
    clock = FakeClock()
    transport = FakeTransport([[], []])  # two connections: initial + reconnect
    uptime_values = [100, 200]  # different uptime at each hello
    call_count = 0

    def uptime_provider() -> int:
        nonlocal call_count
        value = uptime_values[call_count]
        call_count += 1
        return value

    supervisor = ConnectionSupervisor(
        transport,
        _process,
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
        clock,
        lambda: 0.5,
        agent_version="0.1.0",
        capabilities=["transport.keepalive.v1"],
        uptime_seconds=uptime_provider,
    )

    task = asyncio.create_task(supervisor.run())

    # First connection: hello sent
    for _ in range(200):
        if len(transport.sent) >= 1:
            break
        await asyncio.sleep(0)
    assert len(transport.sent) == 1
    hello1 = transport.sent[0]
    assert hello1["type"] == "agent.hello.v1"
    assert hello1["body"]["uptimeSeconds"] == 100

    # Simulate connection drop by closing transport
    transport._connected = False
    transport._current = []

    # Advance clock past backoff (base=1s, cap=30s, jitter=0.2 -> max ~1.2s)
    clock.advance(2.0)

    # Second connection: hello sent with new uptime
    for _ in range(200):
        if len(transport.sent) >= 2:
            break
        await asyncio.sleep(0)

    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task

    assert len(transport.sent) == 2
    hello2 = transport.sent[1]
    assert hello2["type"] == "agent.hello.v1"
    assert hello2["body"]["uptimeSeconds"] == 200
    assert call_count == 2  # uptime read exactly twice (once per hello)
