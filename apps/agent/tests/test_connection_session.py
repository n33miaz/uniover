import asyncio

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
from uniover_agent.ports import (
    TransportError,
)

from .support import (
    AGENT_ID,
)
from .support_connection import (
    Harness,
    middle,
)


async def test_connects_sends_hello_and_processes_messages() -> None:
    transport = FakeTransport([["a", "b"]])
    harness = Harness(transport)
    await harness.run_until(lambda: transport.connects >= 2)
    (hello, *_) = transport.sent
    assert hello["type"] == "agent.hello.v1"
    assert hello["body"] == {"agentVersion": "0.1.0", "capabilities": ["tv.remote"]}
    assert harness.processed == ["a", "b"]
    assert transport.closes >= 1


async def test_cancellation_closes_the_transport() -> None:
    gate_open = asyncio.Event()

    class Blocking(FakeTransport):
        async def incoming(self):  # type: ignore[no-untyped-def]
            await gate_open.wait()
            yield "nunca"

    transport = Blocking()
    harness = Harness(transport)
    task = asyncio.create_task(harness.supervisor.run())
    await asyncio.sleep(0.01)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert transport.closes == 1
    assert not transport.connected


async def test_on_connected_runs_after_the_hello_on_every_connection() -> None:
    clock = FakeClock()
    transport = FakeTransport([[TransportError("caiu")], []])
    order: list[str] = []

    async def announce() -> None:
        # Quando roda, o `hello` já saiu; o que vier depois dele é o estado atual.
        order.append(f"hello={len(transport.sent)}")

    supervisor = ConnectionSupervisor(
        transport,
        lambda raw: asyncio.sleep(0),
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
        clock,
        middle,
        agent_version="0.1.0",
        capabilities=[],
        on_connected=announce,
    )
    task = asyncio.create_task(supervisor.run())
    for _ in range(200):
        if len(order) >= 2:
            break
        await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert order[:2] == ["hello=1", "hello=2"]


async def test_hello_now_resends_the_hello_with_the_current_capabilities() -> None:
    clock = FakeClock()
    capabilities = ["transport.keepalive.v1"]
    gate_open = asyncio.Event()

    class Blocking(FakeTransport):
        async def incoming(self):  # type: ignore[no-untyped-def]
            await gate_open.wait()
            yield "nunca"

    transport = Blocking()
    supervisor = ConnectionSupervisor(
        transport,
        lambda raw: asyncio.sleep(0),
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
        clock,
        middle,
        agent_version="0.1.0",
        capabilities=lambda: list(capabilities),
    )
    await supervisor.hello_now()  # sem sessão aberta: nada a reenviar
    assert transport.sent == []
    task = asyncio.create_task(supervisor.run())
    for _ in range(200):
        if transport.sent:
            break
        await asyncio.sleep(0)
    capabilities.append("tv.presence.v1")  # a API passou a listar a capacidade
    await supervisor.hello_now()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    declared = [m["body"]["capabilities"] for m in transport.sent if m["type"] == "agent.hello.v1"]
    assert declared == [["transport.keepalive.v1"], ["transport.keepalive.v1", "tv.presence.v1"]]
    await supervisor.hello_now()  # sessão encerrada: de novo nada a reenviar
    assert len(transport.sent) == 2
