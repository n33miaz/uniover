"""Serviço de presença: quanto ele espera antes de reconectar, e quando desiste."""

import asyncio
from typing import Any

from uniover_agent.core.presence_service import (
    STOP_DUPLICATE,
    PresenceReporter,
    PresenceTimings,
)
from uniover_agent.ports import ConnectionReplaced, PolicyViolation, TransportError

from .support_presence_core import FakeProbe, FakeTransport, reporter, until


class Pauses:
    """As esperas entre tentativas, anotadas em vez de dormidas; `advance` anda o relógio falso
    junto (para simular esperas longas sem esperar)."""

    def __init__(self, clock: list[float], *, advance: bool = False) -> None:
        self.clock = clock
        self.advance = advance
        self.waits: list[float] = []

    async def __call__(self, stop: asyncio.Event, seconds: float) -> None:
        self.waits.append(seconds)
        if self.advance:
            self.clock[0] += seconds
        await asyncio.sleep(0)


CADENCE = PresenceTimings(
    report_seconds=30.0,
    poll_seconds=0.01,
    rejected_seconds=900.0,
    replaced_seconds=60.0,
    refused_seconds=1800.0,
    stable_seconds=60.0,
    max_backoff_seconds=8.0,
)


def paced(
    transport: FakeTransport,
    clock: list[float],
    timings: PresenceTimings = CADENCE,
    *,
    advance: bool = False,
) -> tuple[PresenceReporter, Pauses]:
    service = reporter(transport, FakeProbe(), clock)
    service.timings = timings
    pauses = Pauses(clock, advance=advance)
    service.pause = pauses
    return service, pauses


async def test_a_replaced_connection_waits_the_replaced_pause_instead_of_one_second() -> None:
    transport, clock = FakeTransport([]), [0.0]
    transport.closing = {1: ConnectionReplaced("4409")}
    service, pauses = paced(transport, clock)
    stop = asyncio.Event()
    task = asyncio.create_task(service.run(stop))
    await until(lambda: transport.attempts == 2 and transport.sent[1])
    stop.set()
    await task
    assert pauses.waits == [CADENCE.replaced_seconds]
    assert service.stop_reason is None


async def test_two_replacements_in_the_window_stop_the_service_as_a_duplicate() -> None:
    transport, clock = FakeTransport([]), [0.0]
    transport.closing = {1: ConnectionReplaced("4409"), 2: ConnectionReplaced("4409")}
    service, pauses = paced(transport, clock)
    stop = asyncio.Event()
    async with asyncio.timeout(2.0):
        await service.run(stop)  # volta sozinho, sem `stop`
    assert not stop.is_set()
    assert service.stop_reason == STOP_DUPLICATE
    assert transport.attempts == 2
    assert pauses.waits == [CADENCE.replaced_seconds]


async def test_replacements_far_apart_are_not_a_duplicate() -> None:
    timings = PresenceTimings(
        poll_seconds=0.01, replaced_seconds=700.0, duplicate_window_seconds=600.0
    )
    transport, clock = FakeTransport([]), [0.0]
    transport.closing = {n: ConnectionReplaced("4409") for n in (1, 2, 3)}
    service, pauses = paced(transport, clock, timings, advance=True)
    stop = asyncio.Event()
    task = asyncio.create_task(service.run(stop))
    await until(lambda: transport.attempts == 4 and transport.sent[3])
    stop.set()
    await task
    assert service.stop_reason is None
    assert pauses.waits == [700.0, 700.0, 700.0]


async def test_a_policy_close_waits_the_refused_pause() -> None:
    transport, clock = FakeTransport([]), [0.0]
    transport.closing = {1: PolicyViolation("código 1008")}
    service, pauses = paced(transport, clock)
    stop = asyncio.Event()
    task = asyncio.create_task(service.run(stop))
    await until(lambda: transport.attempts == 2 and transport.sent[1])
    stop.set()
    await task
    assert pauses.waits == [CADENCE.refused_seconds]


async def test_a_channel_that_keeps_closing_right_away_backs_off() -> None:
    transport, clock = FakeTransport([]), [0.0]
    transport.closing = {n: TransportError("fechada pelo servidor") for n in range(1, 6)}
    service, pauses = paced(transport, clock)
    stop = asyncio.Event()
    task = asyncio.create_task(service.run(stop))
    await until(lambda: transport.attempts == 6 and transport.sent[5])
    stop.set()
    await task
    assert pauses.waits == [1.0, 2.0, 4.0, 8.0, 8.0]


async def test_a_connection_that_lasted_resets_the_backoff() -> None:
    class Lasting(FakeTransport):
        async def send(self, message: dict[str, Any]) -> None:
            clock[0] += CADENCE.stable_seconds  # esta conexão durou o bastante
            await super().send(message)

    clock = [0.0]
    transport = Lasting(["down", "down"])
    transport.closing = {3: TransportError("caiu")}
    service, pauses = paced(transport, clock)
    stop = asyncio.Event()
    task = asyncio.create_task(service.run(stop))
    await until(lambda: transport.attempts == 4 and transport.sent[1])
    stop.set()
    await task
    assert pauses.waits == [1.0, 2.0, 1.0]
