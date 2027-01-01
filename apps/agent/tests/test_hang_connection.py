"""No network step waits forever: the agent abandons it and reconnects."""

import asyncio
from collections.abc import Callable
from typing import Any

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.core import ConnectionSupervisor, EnvelopeFactory, EnvelopeGate
from uniover_agent.ports import TransportError

from .support import AGENT_ID, beat_now
from .support_hang import FAST, ignore, never


class HangingTransport(FakeTransport):
    """Transporte que trava no passo pedido (a primeira vez) e depois se comporta."""

    def __init__(self, hangs: str) -> None:
        super().__init__([[], []])
        self.hangs = hangs
        self.hung_once = False

    async def _maybe_hang(self, step: str) -> None:
        if self.hangs == step and not self.hung_once:
            self.hung_once = True
            await never()

    async def connect(self) -> None:
        await self._maybe_hang("connect")
        await super().connect()

    async def send(self, message: dict[str, Any]) -> None:
        await self._maybe_hang("send")
        await super().send(message)

    async def close(self) -> None:
        await self._maybe_hang("close")
        await super().close()


def build(transport: FakeTransport, **kwargs: Any) -> ConnectionSupervisor:
    clock = FakeClock()
    return ConnectionSupervisor(
        transport,
        ignore,
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
        clock,
        lambda: 0.5,
        agent_version="0.1.0",
        capabilities=["tv.remote"],
        policy=FAST,
        **kwargs,
    )


async def run_until(
    supervisor: ConnectionSupervisor, done: Callable[[], bool], seconds: float = 15.0
) -> None:
    task = asyncio.create_task(supervisor.run())
    try:
        async with asyncio.timeout(seconds):
            while not done():
                assert not task.done(), "o laço de conexão terminou antes da condição"
                await asyncio.sleep(0.01)
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task


@pytest.mark.parametrize("step", ["connect", "send", "close"])
async def test_a_network_step_that_never_returns_is_abandoned_and_the_loop_reconnects(
    step: str,
) -> None:
    transport = HangingTransport(step)
    supervisor = build(transport)
    await run_until(supervisor, lambda: transport.connects >= 2 and transport.hung_once)
    assert transport.hung_once
    assert transport.connects >= 2, f"o laço ficou preso no passo {step}"


async def test_an_announcement_after_the_hello_that_hangs_does_not_stop_the_loop() -> None:
    transport = FakeTransport([[], []])
    calls = 0

    async def hangs_once() -> None:
        nonlocal calls
        calls += 1
        if calls == 1:
            await never()

    supervisor = build(transport, on_connected=hangs_once)
    await run_until(supervisor, lambda: calls >= 2)
    assert calls >= 2


class DeadChannel(FakeTransport):
    """Canal meio morto: o batimento não sai, o fechamento não volta e a leitura não acaba."""

    def __init__(self) -> None:
        super().__init__([[], []])
        self.close_calls = 0

    async def send(self, message: dict[str, Any]) -> None:
        if message["type"] == "agent.keepalive.v1":
            await never()
        await super().send(message)

    async def incoming(self):  # type: ignore[no-untyped-def]
        await never()
        yield ""

    async def close(self) -> None:
        self.close_calls += 1
        await never()


async def test_a_dead_channel_whose_close_also_hangs_still_reconnects() -> None:
    # O batimento estoura o prazo e o fechamento do canal também nunca volta: antes, a tarefa do
    # batimento ficava presa nesse fechamento e a leitura esperava para sempre.
    transport = DeadChannel()
    supervisor = build(transport, keepalive_sleep=beat_now)
    await run_until(supervisor, lambda: transport.connects >= 2)
    assert transport.connects >= 2, "o laço ficou preso num canal que não fecha"
    assert transport.close_calls >= 1


async def test_a_task_abandoned_by_a_session_never_touches_the_next_session() -> None:
    """Uma leitura que ignora o cancelamento fica para trás: acordando depois, não processa nada
    da sessão seguinte, que reaproveita o mesmo transporte."""
    processed: list[str] = []
    blocked = asyncio.Event()
    wake = asyncio.Event()
    next_session_ran = asyncio.Event()
    stale_reader_reached_m2 = asyncio.Event()

    class TwoSessions(FakeTransport):
        def __init__(self) -> None:
            super().__init__([["m1", "m2"], ["s2"]])

        async def send(self, message: dict[str, Any]) -> None:
            # O batimento da primeira sessão falha: a sessão acaba e a leitura (presa) é abandonada.
            if message["type"] == "agent.keepalive.v1" and self.connects == 1:
                await blocked.wait()
                raise TransportError("canal quebrado")
            await super().send(message)

        async def incoming(self):  # type: ignore[no-untyped-def]
            # Como o do transporte falso, mais o aviso de que a leitura abandonada retomou.
            for item in self._current:
                if isinstance(item, Exception):
                    raise item
                if item == "m2":
                    stale_reader_reached_m2.set()
                yield item

    async def process(raw: str | bytes) -> None:
        if raw == "m1":
            blocked.set()
            while not wake.is_set():  # ignora o cancelamento até ser solta
                try:
                    await asyncio.sleep(0.01)
                except asyncio.CancelledError:
                    continue
        processed.append(str(raw))
        if raw == "s2":
            next_session_ran.set()

    transport = TwoSessions()
    clock = FakeClock()
    supervisor = ConnectionSupervisor(
        transport,
        process,
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
        clock,
        lambda: 0.5,
        agent_version="0.1.0",
        capabilities=[],
        policy=FAST,
        keepalive_sleep=beat_now,
    )
    task = asyncio.create_task(supervisor.run())
    async with asyncio.timeout(15):
        await next_session_ran.wait()
    assert "s2" in processed, "a sessão seguinte não chegou a rodar"
    wake.set()  # a leitura abandonada acorda agora
    async with asyncio.timeout(10):
        await stale_reader_reached_m2.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert "m2" not in processed, "a leitura abandonada seguiu consumindo mensagens"


async def test_a_startup_failure_hook_that_never_returns_does_not_stop_the_loop() -> None:
    transport = FakeTransport([[], []])
    transport.connect_error = TransportError("sem rede")
    calls = 0

    async def stuck(exc: BaseException, unexpected: bool, count: int) -> None:
        nonlocal calls
        calls += 1
        await never()

    supervisor = build(transport, on_startup_failure=stuck)
    await run_until(supervisor, lambda: transport.connects >= 3 and calls >= 2)
    assert transport.connects >= 3 and calls >= 2, "o gancho preso parou o laço de conexão"
