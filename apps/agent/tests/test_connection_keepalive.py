import asyncio
from typing import (
    Any,
)

import pytest

from uniover_agent.adapters.fakes import (
    FakeClock,
    FakeTransport,
)
from uniover_agent.core import (
    ConnectionSupervisor,
    EnvelopeFactory,
    EnvelopeGate,
)
from uniover_agent.core.connection import (
    APPLICATION_KEEPALIVE_SECONDS,
)
from uniover_agent.ports import (
    TransportError,
)

from .support import (
    AGENT_ID,
    BeatTicker,
)
from .support_connection import (
    middle,
    settle,
)


async def test_keepalive_send_failure_closes_the_channel_so_the_loop_reconnects() -> None:
    release = asyncio.Event()

    class BrokenKeepalive(FakeTransport):
        async def send(self, message: dict[str, Any]) -> None:
            if message["type"] == "agent.keepalive.v1":
                raise TransportError("canal quebrado")
            await super().send(message)

        async def incoming(self):  # type: ignore[no-untyped-def]
            # Fica aberto como uma conexão meio morta, até o laço fechá-la.
            await release.wait()
            raise TransportError("fechado")
            yield

        async def close(self) -> None:
            release.set()
            await super().close()

    transport = BrokenKeepalive()
    clock = FakeClock()
    ticker = BeatTicker()
    supervisor = ConnectionSupervisor(
        transport,
        lambda raw: asyncio.sleep(0),
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
        clock,
        middle,
        agent_version="0.1.0",
        capabilities=[],
        keepalive_sleep=ticker.sleep,
    )
    task = asyncio.create_task(supervisor.run())
    assert await settle(lambda: bool(ticker.requested)), "o laço não pediu a espera"
    ticker.tick()  # o primeiro batimento falha e o laço fecha o canal e reconecta
    assert await settle(lambda: transport.connects >= 2)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert transport.connects >= 2


async def test_the_keepalive_beats_every_five_seconds_and_carries_the_loop_lag_when_given() -> None:
    assert APPLICATION_KEEPALIVE_SECONDS == 5.0
    beats: list[dict[str, Any]] = []
    release = asyncio.Event()

    class Recording(FakeTransport):
        async def send(self, message: dict[str, Any]) -> None:
            if message["type"] == "agent.keepalive.v1":
                beats.append(message["body"])
            await super().send(message)

        async def incoming(self):  # type: ignore[no-untyped-def]
            await release.wait()
            raise TransportError("fechado")
            yield

    # Sem o campo aceito pela API, `None`: o batimento sai vazio, como o de sempre.
    lags = iter([None, 12, 0])
    clock = FakeClock()
    ticker = BeatTicker()
    supervisor = ConnectionSupervisor(
        Recording(),
        lambda raw: asyncio.sleep(0),
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
        clock,
        middle,
        agent_version="0.1.0",
        capabilities=[],
        keepalive_lag_ms=lambda: next(lags, 0),
        keepalive_sleep=ticker.sleep,
    )
    task = asyncio.create_task(supervisor.run())
    ticker.tick(3)
    assert await settle(lambda: len(beats) >= 3)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert beats[:3] == [{}, {"loopLagMs": 12}, {"loopLagMs": 0}]
    assert set(ticker.requested) == {APPLICATION_KEEPALIVE_SECONDS}


async def test_the_keepalive_waits_only_on_the_injected_sleep_and_never_on_real_time() -> None:
    # Os batimentos dormiam em `asyncio.sleep` direto, fora do relógio injetado: o teste só os via
    # com intervalo real curto e espera real, e numa máquina carregada lia uma lista vazia (#821).
    # Com a espera injetada, cada volta do laço é um `tick()`: nem um batimento a mais nem a menos.
    beats: list[dict[str, Any]] = []
    release = asyncio.Event()

    class Recording(FakeTransport):
        async def send(self, message: dict[str, Any]) -> None:
            if message["type"] == "agent.keepalive.v1":
                beats.append(message["body"])
            await super().send(message)

        async def incoming(self):  # type: ignore[no-untyped-def]
            await release.wait()
            raise TransportError("fechado")
            yield

    clock = FakeClock()
    ticker = BeatTicker()
    supervisor = ConnectionSupervisor(
        Recording(),
        lambda raw: asyncio.sleep(0),
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
        clock,
        middle,
        agent_version="0.1.0",
        capabilities=[],
        keepalive_sleep=ticker.sleep,
    )
    task = asyncio.create_task(supervisor.run())
    try:
        assert await settle(lambda: len(ticker.requested) == 1), "o laço não pediu a espera"
        assert not await settle(lambda: bool(beats), attempts=50)  # sem tick, nada sai
        ticker.tick(2)
        assert await settle(lambda: len(beats) == 2 and len(ticker.requested) == 3)
        assert beats == [{}, {}]
        assert ticker.requested == [APPLICATION_KEEPALIVE_SECONDS] * 3
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
