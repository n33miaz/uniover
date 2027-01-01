"""A resposta da API pode chegar antes de o envio que a provocou devolver.

A conexão com a API é lida e escrita numa thread própria: `send` só devolve depois de uma ida e
volta a ela, e o laço principal pode tratar a resposta nesse meio tempo. Aqui o transporte segura a
volta do envio até a resposta ter sido tratada, então a ordem não depende de sorte.
"""

import asyncio
import json
from typing import Any

import pytest
from websockets.asyncio.server import ServerConnection

from uniover_agent.adapters.fakes import FakeClock, FakeTransport, FakeTvRemote
from uniover_agent.adapters.transport_ws import WebSocketTransport
from uniover_agent.composition import connection as connection_module
from uniover_agent.composition.connection import run
from uniover_agent.composition.system import EXIT_CREDENTIAL_REJECTED, silence_noisy_loggers
from uniover_agent.core import ConnectionSupervisor, EnvelopeFactory, EnvelopeGate
from uniover_agent.ports import CredentialRejected, TransportError

from .support import AGENT_ID, FakeApi, dump, envelope
from .support_handover_run import (
    LISTED,
    accept,
    features_of,
    next_frame,
    pc_input_patch,
    slow_tv_prepare,
    store,
    tv_settings,
)
from .support_pc_composition import FakeInput
from .test_tv_composition import pair_fake_tv

HELLO = "agent.hello.v1"


@pytest.mark.parametrize("fail", [False, True], ids=["prepared", "failed-prepare"])
async def test_a_tv_command_that_beats_the_return_of_the_hello_is_served(
    monkeypatch: pytest.MonkeyPatch, fail: bool
) -> None:
    # O `hello` depois do preparo é o que diz à API que a TV pode ser comandada: um comando que
    # chega antes de o envio dele devolver já encontra a TV liberada, com o preparo certo ou não.
    monkeypatch.setattr(connection_module, "fetch_api_features", features_of(LISTED))
    monkeypatch.setattr(connection_module, "HANDOVER_POLL_SECONDS", 0.05)
    monkeypatch.setattr(connection_module, "acquire", lambda base=None: True)
    pair_fake_tv(monkeypatch, FakeTvRemote())
    pc_input_patch(monkeypatch, FakeInput())
    gate = asyncio.Event()
    gate.set()
    slow_tv_prepare(monkeypatch, gate, fail=fail)
    answered = asyncio.Event()
    returned: list[bool] = []

    class HeldHelloTransport(WebSocketTransport):
        """O segundo `hello` sai na hora, mas o envio só devolve com o comando já respondido."""

        hellos = 0

        async def send(self, message: dict[str, Any]) -> None:
            await super().send(message)
            if message["type"] != HELLO:
                return
            self.hellos += 1
            if self.hellos == 2:
                await answered.wait()
                returned.append(True)

    monkeypatch.setattr(connection_module, "WebSocketTransport", HeldHelloTransport)
    seen: list[Any] = []
    codes: list[str | None] = []

    async def script(connection: ServerConnection) -> None:
        await accept(connection, json.loads(await connection.recv()))
        await next_frame(connection, HELLO, seen)
        await connection.send(
            dump(envelope("tv.wake.v1", {}, id="0192f1e4-0000-7000-8000-0000000000e1"))
        )
        result = await next_frame(connection, "command.result.v1", seen)
        assert returned == []
        codes.append(result["body"].get("error", {}).get("code"))
        answered.set()
        await connection.close(4403, "revoked")

    silence_noisy_loggers()
    async with FakeApi(script) as api:
        code = await asyncio.wait_for(run(tv_settings(api), store, handover=True), 30)
    assert code == EXIT_CREDENTIAL_REJECTED
    assert codes == [None]


class HeldFirstHello(FakeTransport):
    """O envio do primeiro `hello` só devolve (ou falha) quando o teste solta."""

    def __init__(self) -> None:
        super().__init__()
        self.sending = asyncio.Event()
        self.release = asyncio.Event()
        self.failure: Exception | None = None

    async def send(self, message: dict[str, Any]) -> None:
        await super().send(message)
        if not self.sending.is_set():
            self.sending.set()
            await self.release.wait()
            if self.failure is not None:
                raise self.failure


def supervisor_with(transport: FakeTransport, declared: list[str]) -> ConnectionSupervisor:
    clock = FakeClock()
    return ConnectionSupervisor(
        transport,
        lambda raw: asyncio.sleep(0),
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
        clock,
        lambda: 0.5,
        agent_version="0.1.0",
        capabilities=lambda: list(declared),
    )


def hello_capabilities(transport: FakeTransport) -> list[list[str]]:
    return [m["body"]["capabilities"] for m in transport.sent if m["type"] == HELLO]


async def test_a_capability_learned_while_the_first_hello_leaves_is_declared_at_once() -> None:
    # A lista da API chega (por HTTP) com o primeiro `hello` já montado e o envio ainda por
    # devolver: o reenvio não pode ser dispensado, senão ela esperaria o periódico (5 minutos).
    transport = HeldFirstHello()
    declared = ["transport.keepalive.v1"]
    supervisor = supervisor_with(transport, declared)
    running = asyncio.create_task(supervisor.run())
    try:
        await asyncio.wait_for(transport.sending.wait(), 5)
        declared.append("tv.presence.v1")
        await supervisor.hello_now()
        assert hello_capabilities(transport) == [
            ["transport.keepalive.v1"],
            ["transport.keepalive.v1", "tv.presence.v1"],
        ]
    finally:
        transport.release.set()
        running.cancel()
        await asyncio.gather(running, return_exceptions=True)


@pytest.mark.parametrize("failure", [TransportError("caiu"), CredentialRejected("revogado")])
async def test_a_first_hello_that_fails_leaves_no_session_open(failure: Exception) -> None:
    transport = HeldFirstHello()
    transport.failure = failure
    supervisor = supervisor_with(transport, ["transport.keepalive.v1"])
    session = asyncio.create_task(supervisor._session())
    await asyncio.wait_for(transport.sending.wait(), 5)
    transport.release.set()
    with pytest.raises(type(failure)):
        await session
    await supervisor.hello_now()  # sem sessão aberta: nada a reenviar
    assert len(hello_capabilities(transport)) == 1
