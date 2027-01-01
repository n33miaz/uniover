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
    _ack,
    _run_until,
    _supervisor,
    middle,
)


async def test_the_handover_stays_pending_after_the_hello_is_sent_until_the_api_confirms() -> None:
    # O envio local do hello não prova que a API o leu: sem a confirmação segue candidata.
    release = asyncio.Event()

    class Blocking(FakeTransport):
        async def incoming(self):  # type: ignore[no-untyped-def]
            await release.wait()
            yield "nunca"

    transport = Blocking()
    supervisor = _supervisor(transport, FakeClock(), handover=True)
    assert supervisor.handover_pending is True
    await _run_until(supervisor, lambda: bool(transport.sent))
    assert supervisor.handover_pending is True
    assert _supervisor(FakeTransport(), FakeClock()).handover_pending is False


async def test_a_drop_before_the_confirmation_keeps_the_next_connection_a_candidate() -> None:
    candidate_flags: list[bool] = []

    class Recording(FakeTransport):
        async def connect(self) -> None:
            candidate_flags.append(supervisor.handover_pending)
            await super().connect()

    # 1ª conexão: o hello sai e a conexão cai antes de a API ler. 2ª: a API confirma.
    transport = Recording([[TransportError("caiu antes da admissão")], [], []])
    accepted: list[bool] = []
    supervisor = _supervisor(
        transport, FakeClock(), handover=True, on_accepted=lambda: accepted.append(True)
    )
    await _run_until(supervisor, lambda: transport.connects >= 2)
    # As duas conexões se apresentam como candidatas e os dois hellos pedem a passagem.
    assert candidate_flags[:2] == [True, True]
    hellos = [m["body"] for m in transport.sent if m["type"] == "agent.hello.v1"]
    assert [h.get("handover") for h in hellos[:2]] == [True, True]
    assert hellos[0]["instanceId"] == hellos[1]["instanceId"]
    assert supervisor.handover_pending is True
    assert accepted == []


async def test_the_confirmation_with_its_instance_id_ends_the_candidacy_and_is_not_forwarded() -> (
    None
):
    forwarded: list[str | bytes] = []
    accepted: list[bool] = []
    transport = FakeTransport()
    clock = FakeClock()
    supervisor = ConnectionSupervisor(
        transport,
        lambda raw: _collect(forwarded, raw),
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
        clock,
        middle,
        agent_version="0.1.0",
        capabilities=[],
        handover=True,
        on_handover_accepted=lambda: accepted.append(True),
    )
    assert supervisor.instance_id is not None
    transport.sessions = [[_ack(supervisor.instance_id), "comando"]]
    await _run_until(supervisor, lambda: "comando" in forwarded)
    assert accepted == [True]
    assert supervisor.handover_pending is False
    # A confirmação é do canal: o resto do agente só vê o comando.
    assert forwarded == ["comando"]


async def _collect(into: list[str | bytes], raw: str | bytes) -> None:
    into.append(raw)


@pytest.mark.parametrize("variant", ["another-instance", "not-from-the-api", "no-instance"])
async def test_a_confirmation_that_is_not_for_this_run_is_dropped_and_changes_nothing(
    variant: str,
) -> None:
    accepted: list[bool] = []
    transport = FakeTransport()
    supervisor = _supervisor(
        transport, FakeClock(), handover=True, on_accepted=lambda: accepted.append(True)
    )
    assert supervisor.instance_id is not None
    wrong = {
        "another-instance": _ack("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8eff"),
        "not-from-the-api": _ack(supervisor.instance_id, source="agent:pc-casa"),
        "no-instance": _ack(None),
    }[variant]
    transport.sessions = [[wrong]]
    await _run_until(
        supervisor, lambda: transport.connects >= 1 and transport.closes >= 0 and False
    )
    assert accepted == []
    assert supervisor.handover_pending is True


async def test_the_hello_keeps_saying_handover_until_the_confirmation() -> None:
    release = asyncio.Event()

    class Blocking(FakeTransport):
        async def incoming(self):  # type: ignore[no-untyped-def]
            await release.wait()
            yield "nunca"

    transport = Blocking()
    supervisor = _supervisor(transport, FakeClock(), handover=True)
    task = asyncio.create_task(supervisor.run())
    for _ in range(200):
        if transport.sent:
            break
        await asyncio.sleep(0)
    await supervisor.hello_now()  # o reenvio (do periódico ou de uma capacidade nova)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    hellos = [m["body"] for m in transport.sent if m["type"] == "agent.hello.v1"]
    assert len(hellos) == 2
    assert [h["handover"] for h in hellos] == [True, True]
    # O identificador é desta execução e não muda entre os hellos.
    assert hellos[0]["instanceId"] == hellos[1]["instanceId"]


async def test_after_the_confirmation_the_hello_says_neither_handover_nor_instance_id() -> None:
    transport = FakeTransport()
    supervisor = _supervisor(transport, FakeClock(), handover=True)
    assert supervisor.instance_id is not None
    transport.sessions = [[_ack(supervisor.instance_id)]]
    await _run_until(supervisor, lambda: supervisor.handover_pending is False)
    assert supervisor.handover_pending is False
    body = supervisor._hello()["body"]
    # Uma API revertida (contrato fechado) recusaria os dois campos num hello comum.
    assert "handover" not in body
    assert "instanceId" not in body


async def test_a_plain_hello_carries_neither_handover_nor_instance_id() -> None:
    transport = FakeTransport([["a"]])
    supervisor = _supervisor(transport, FakeClock())
    task = asyncio.create_task(supervisor.run())
    for _ in range(200):
        if transport.sent:
            break
        await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    body = transport.sent[0]["body"]
    assert "handover" not in body
    assert "instanceId" not in body
