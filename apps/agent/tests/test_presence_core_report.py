"""Serviço de presença: o relato à API pelo canal e o encerramento."""

import asyncio

from uniover_agent.core.presence_service import PresenceTimings
from uniover_agent.ports.presence import UserSession

from .support_presence_core import (
    FAST,
    FakeProbe,
    FakeTransport,
    bodies,
    reporter,
    until,
)


async def test_reports_on_connect_and_on_change_only() -> None:
    transport, probe, clock = FakeTransport([]), FakeProbe(), [0.0]
    stop = asyncio.Event()
    task = asyncio.create_task(reporter(transport, probe, clock).run(stop))
    await until(lambda: transport.sent and len(transport.sent[0]) == 1)
    await asyncio.sleep(0.05)
    assert len(transport.sent[0]) == 1  # nada mudou, o batimento ainda não venceu
    probe.sessions = [UserSession(1, active=True, locked=True)]
    await until(lambda: len(transport.sent[0]) == 2)
    stop.set()
    await task
    first, second = bodies(transport.sent[0])
    assert (first["session"], first["agent"]) == ("none", "stopped")
    assert (second["session"], second["agent"]) == ("locked", "stopped")
    assert transport.closed == 1


async def test_reports_again_when_the_heartbeat_is_due() -> None:
    transport, probe, clock = FakeTransport([]), FakeProbe(), [0.0]
    stop = asyncio.Event()
    task = asyncio.create_task(reporter(transport, probe, clock).run(stop))
    await until(lambda: transport.sent and len(transport.sent[0]) == 1)
    clock[0] = FAST.report_seconds
    await until(lambda: len(transport.sent[0]) == 2)
    stop.set()
    await task


async def test_a_growing_uptime_alone_waits_for_the_heartbeat() -> None:
    class Ticking(FakeProbe):
        def uptime_seconds(self) -> int:
            self.uptime += 5
            return self.uptime

    transport, probe, clock = FakeTransport([]), Ticking(), [0.0]
    stop = asyncio.Event()
    task = asyncio.create_task(reporter(transport, probe, clock).run(stop))
    await until(lambda: probe.reads >= 5)
    assert len(transport.sent[0]) == 1  # só o tempo ligado mudou: o batimento ainda não venceu
    clock[0] = FAST.report_seconds
    await until(lambda: len(transport.sent[0]) == 2)
    stop.set()
    await task
    first, second = bodies(transport.sent[0])
    assert second["uptimeSeconds"] > first["uptimeSeconds"]


async def test_ignores_anything_the_api_sends() -> None:
    transport, probe, clock = FakeTransport([]), FakeProbe(), [0.0]
    transport.inbound = ['{"type":"command.request.v1"}', "lixo"]
    stop = asyncio.Event()
    task = asyncio.create_task(reporter(transport, probe, clock).run(stop))
    await until(lambda: transport.sent and len(transport.sent[0]) == 1)
    await asyncio.sleep(0.03)
    stop.set()
    await task
    assert transport.attempts == 1
    assert all(m["type"] == "presence.state.v1" for m in transport.sent[0])


async def test_reconnects_after_the_channel_drops_and_reports_again() -> None:
    transport, probe, clock = FakeTransport([]), FakeProbe(), [0.0]
    stop = asyncio.Event()
    task = asyncio.create_task(reporter(transport, probe, clock).run(stop))
    await until(lambda: transport.sent and len(transport.sent[0]) == 1)
    transport.drop()
    await until(lambda: len(transport.sent) == 2 and len(transport.sent[1]) == 1)
    stop.set()
    await task
    assert transport.closed == 2


async def test_retries_while_the_network_is_down() -> None:
    transport, probe, clock = FakeTransport(["down", "down"]), FakeProbe(), [0.0]
    stop = asyncio.Event()
    task = asyncio.create_task(reporter(transport, probe, clock).run(stop))
    await until(lambda: transport.attempts == 3 and transport.sent)
    stop.set()
    await task


async def test_waits_the_long_pause_after_a_rejected_token() -> None:
    timings = PresenceTimings(
        report_seconds=30.0, poll_seconds=0.01, rejected_seconds=0.3, max_backoff_seconds=0.02
    )
    transport, probe, clock = FakeTransport(["refused"]), FakeProbe(), [0.0]
    service = reporter(transport, probe, clock)
    service.timings = timings
    stop = asyncio.Event()
    task = asyncio.create_task(service.run(stop))
    await until(lambda: transport.attempts == 1)
    await asyncio.sleep(0.1)
    assert transport.attempts == 1  # sem martelar a API com um token recusado
    await until(lambda: transport.attempts == 2)
    stop.set()
    await task


async def test_a_revocation_while_open_also_waits_the_long_pause() -> None:
    timings = PresenceTimings(
        report_seconds=30.0, poll_seconds=0.01, rejected_seconds=0.3, max_backoff_seconds=0.02
    )
    transport, probe, clock = FakeTransport(["revoked-later"]), FakeProbe(), [0.0]
    service = reporter(transport, probe, clock)
    service.timings = timings
    stop = asyncio.Event()
    task = asyncio.create_task(service.run(stop))
    await until(lambda: transport.sent and len(transport.sent[0]) == 1)
    transport.drop()
    await until(lambda: transport.closed == 1)
    await asyncio.sleep(0.1)
    assert transport.attempts == 1
    stop.set()
    await task


async def test_stop_ends_the_service_promptly_even_while_waiting() -> None:
    timings = PresenceTimings(rejected_seconds=900.0)
    transport, probe, clock = FakeTransport(["refused"]), FakeProbe(), [0.0]
    service = reporter(transport, probe, clock)
    service.timings = timings
    stop = asyncio.Event()
    task = asyncio.create_task(service.run(stop))
    await until(lambda: transport.attempts == 1)
    stop.set()
    async with asyncio.timeout(1.0):
        await task


async def test_stop_cancels_a_connection_that_is_still_opening() -> None:
    class Opening(FakeTransport):
        def __init__(self) -> None:
            super().__init__([])
            self.entered = asyncio.Event()
            self.cancelled = False

        async def connect(self) -> None:
            self.attempts += 1
            self.entered.set()
            try:
                await asyncio.Event().wait()  # a API não termina o aperto de mão
            except asyncio.CancelledError:
                self.cancelled = True
                raise

    transport = Opening()
    stop = asyncio.Event()
    task = asyncio.create_task(reporter(transport, FakeProbe(), [0.0]).run(stop))
    async with asyncio.timeout(1.0):
        await transport.entered.wait()
    stop.set()
    async with asyncio.timeout(1.0):
        await task
    assert transport.cancelled
    assert transport.closed == 1
    assert transport.attempts == 1


async def test_a_failed_windows_read_keeps_the_channel_and_the_last_report() -> None:
    transport, probe, clock = FakeTransport([]), FakeProbe(), [0.0]
    probe.failing = True
    stop = asyncio.Event()
    task = asyncio.create_task(reporter(transport, probe, clock).run(stop))
    await until(lambda: probe.reads >= 3)
    assert transport.sent == [[]]  # nada inventado enquanto a leitura falha
    probe.failing = False
    await until(lambda: len(transport.sent[0]) == 1)
    probe.failing = True
    reads = probe.reads
    await until(lambda: probe.reads >= reads + 3)
    probe.sessions = [UserSession(1, active=True, locked=False)]
    probe.failing = False
    await until(lambda: len(transport.sent[0]) == 2)
    stop.set()
    await task
    assert transport.attempts == 1
    assert transport.closed == 1
    first, second = bodies(transport.sent[0])
    assert (first["session"], second["session"]) == ("none", "open")
