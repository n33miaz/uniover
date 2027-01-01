import asyncio

import pytest

from uniover_agent.adapters.fakes import (
    FakeClock,
    FakeTransport,
)
from uniover_agent.core.connection import (
    STOP_HANDOVER,
)
from uniover_agent.ports import (
    ConnectionReplaced,
)

from .support_connection import (
    POLICY,
    WaitingClock,
    _supervisor,
    settle,
)

# ---- pedido de parada vindo de fora (a saída ordenada da execução antiga) ----


async def test_a_stop_request_ends_an_open_session_and_closes_the_channel() -> None:
    release = asyncio.Event()

    class Blocking(FakeTransport):
        async def incoming(self):  # type: ignore[no-untyped-def]
            await release.wait()
            yield "nunca"

    transport = Blocking()
    supervisor = _supervisor(transport, FakeClock())
    task = asyncio.create_task(supervisor.run())
    assert await settle(lambda: transport.connected)
    supervisor.request_stop(STOP_HANDOVER)
    await asyncio.wait_for(task, timeout=2)
    assert supervisor.stop_reason == STOP_HANDOVER
    assert transport.connects == 1
    assert transport.closes == 1


async def test_a_stop_request_ends_the_wait_after_a_replacement_without_reconnecting() -> None:
    transport = FakeTransport([[ConnectionReplaced("outra")]])
    clock = WaitingClock()
    supervisor = _supervisor(transport, clock)
    task = asyncio.create_task(supervisor.run())
    # Dentro dos 60 s do `replaced`: é aí que o pedido tem de valer.
    assert await settle(lambda: clock.sleeps == [POLICY.replaced_wait])
    supervisor.request_stop(STOP_HANDOVER)
    await asyncio.wait_for(task, timeout=2)
    assert supervisor.stop_reason == STOP_HANDOVER
    assert transport.connects == 1


async def test_a_stop_asked_before_the_run_starts_is_not_lost() -> None:
    transport = FakeTransport()
    supervisor = _supervisor(transport, FakeClock())
    supervisor.request_stop(STOP_HANDOVER)
    await asyncio.wait_for(supervisor.run(), timeout=2)
    assert supervisor.stop_reason == STOP_HANDOVER


async def test_cancelling_the_run_still_cancels_it() -> None:
    transport = FakeTransport()
    supervisor = _supervisor(transport, WaitingClock())
    task = asyncio.create_task(supervisor.run())
    assert await settle(lambda: transport.connects >= 1)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert supervisor.stop_reason is None
