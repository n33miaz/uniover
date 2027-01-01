import asyncio
import json
from collections.abc import (
    Callable,
)

import pytest

from uniover_agent.adapters.fakes import (
    FakeClock,
    FakeTransport,
)
from uniover_agent.core import (
    BackoffPolicy,
    ConnectionSupervisor,
    EnvelopeFactory,
    EnvelopeGate,
)

from .support import (
    AGENT_ID,
)

POLICY = BackoffPolicy()


def middle() -> float:
    return 0.5  # fator 1,0: sem jitter


class WaitingClock(FakeClock):
    """`sleep` espera o teste soltar; o relógio monotônico só anda quando o teste manda."""

    def __init__(self) -> None:
        super().__init__()
        self.release = asyncio.Event()

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        await self.release.wait()


async def settle(condition: Callable[[], bool], attempts: int = 200) -> bool:
    for _ in range(attempts):
        if condition():
            return True
        await asyncio.sleep(0)
    return condition()


class Harness:
    def __init__(self, transport: FakeTransport, stop_after: int | None = None) -> None:
        self.clock = FakeClock()
        self.transport = transport
        self.processed: list[str | bytes] = []
        self.stop_after = stop_after
        gate = EnvelopeGate(AGENT_ID)
        self.supervisor = ConnectionSupervisor(
            transport,
            self._process,
            EnvelopeFactory(AGENT_ID, gate, self.clock),
            self.clock,
            middle,
            agent_version="0.1.0",
            capabilities=["tv.remote"],
        )

    async def _process(self, raw: str | bytes) -> None:
        self.processed.append(raw)

    async def run_until(self, done: Callable[[], bool]) -> None:
        """Roda o laço e o cancela quando `done()` for verdadeiro (o laço não termina sozinho)."""
        task = asyncio.create_task(self.supervisor.run())
        for _ in range(1000):
            if done() or task.done():
                break
            await asyncio.sleep(0)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task


# ---- passagem para uma versão nova (handover) e disputa de identidade ----


def _supervisor(  # noqa: PLR0913 - as variações que cada teste muda, todas por nome
    transport: FakeTransport,
    clock: FakeClock,
    *,
    handover: bool = False,
    on_accepted: Callable[[], None] | None = None,
    is_owner: Callable[[], bool] | None = None,
    policy: BackoffPolicy | None = None,
    rehello_interval: float = 300.0,
    keepalive_interval: float = 25.0,
) -> ConnectionSupervisor:
    return ConnectionSupervisor(
        transport,
        lambda raw: asyncio.sleep(0),
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
        clock,
        middle,
        agent_version="0.1.0",
        capabilities=["tv.remote"],
        policy=policy,
        handover=handover,
        on_handover_accepted=on_accepted,
        is_owner=is_owner,
        rehello_interval=rehello_interval,
        keepalive_interval=keepalive_interval,
    )


def _ack(instance_id: str | None, *, source: str = "api") -> str:
    """A confirmação que a API manda à candidata promovida (`agent.handover.accepted.v1`)."""
    return json.dumps(
        {
            "v": 1,
            "id": "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8ec1",
            "type": "agent.handover.accepted.v1",
            "source": source,
            "target": "agent:pc-casa",
            "ts": "2026-11-10T14:00:00Z",
            "correlationId": "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8ec0",
            "body": {"instanceId": instance_id},
        }
    )


async def _run_until(supervisor: ConnectionSupervisor, done: Callable[[], bool]) -> None:
    task = asyncio.create_task(supervisor.run())
    for _ in range(400):
        if done():
            break
        await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
