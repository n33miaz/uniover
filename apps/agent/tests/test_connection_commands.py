"""Os comandos na passagem sem queda: quem segue, quem é recusado já e quem fica sem resposta."""

import asyncio
import json
from typing import Any

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.composition.connection_commands import AGENT_STARTING, OwnerCommands
from uniover_agent.core import EnvelopeFactory, EnvelopeGate

AGENT = "0192f1e4-0000-7000-8000-000000000001"
COMMAND = "0192f1e4-0000-7000-8000-0000000000c1"


def command(kind: str = "tv.key.v1", **changes: Any) -> str:
    return json.dumps({"id": COMMAND, "source": "api", "type": kind} | changes)


class Handover:
    """Uma execução da passagem: o que ela processou e o que respondeu, com a posse à mão."""

    def __init__(self) -> None:
        self.owner = asyncio.Event()
        self.tv_ready = asyncio.Event()
        self.processed: list[str | bytes] = []
        self.transport = FakeTransport()
        self.receive = OwnerCommands(
            self.process,
            self.transport,
            EnvelopeFactory(AGENT, EnvelopeGate(AGENT), FakeClock()),
            owner=self.owner,
            tv_ready=self.tv_ready,
        )

    async def process(self, raw: str | bytes) -> None:
        self.processed.append(raw)

    def refusals(self) -> list[tuple[str, str]]:
        sent = self.transport.sent
        assert all(message["body"]["ok"] is False for message in sent)
        return [(m["correlationId"], m["body"]["error"]["code"]) for m in sent]


@pytest.fixture
async def handover() -> Handover:
    return Handover()


@pytest.mark.parametrize("raw", [command(), command("pc.key.v1"), "isto não é json", b"\xff"])
async def test_the_owner_with_the_tv_ready_processes_everything(
    handover: Handover, raw: str | bytes
) -> None:
    handover.owner.set()
    handover.tv_ready.set()

    await handover.receive(raw)

    assert handover.processed == [raw]
    assert handover.refusals() == []


@pytest.mark.parametrize("kind", ["tv.key.v1", "pc.key.v1"])
@pytest.mark.parametrize("tv_ready", [False, True])
async def test_before_the_ownership_every_command_is_refused(
    handover: Handover, kind: str, tv_ready: bool
) -> None:
    if tv_ready:
        handover.tv_ready.set()

    await handover.receive(command(kind))

    assert handover.processed == []
    assert handover.refusals() == [(COMMAND, AGENT_STARTING)]


async def test_the_owner_refuses_only_the_tv_commands_while_the_tv_is_prepared(
    handover: Handover,
) -> None:
    handover.owner.set()
    others = [command("pc.key.v1"), command("api.keepalive.v1"), "isto não é json"]

    for raw in [command(), *others]:
        await handover.receive(raw)

    assert handover.processed == others
    assert handover.refusals() == [(COMMAND, AGENT_STARTING)]


async def test_the_same_gate_follows_the_ownership_as_it_opens(handover: Handover) -> None:
    await handover.receive(command())
    handover.owner.set()
    handover.tv_ready.set()
    await handover.receive(command())

    assert handover.processed == [command()]
    assert len(handover.refusals()) == 1


@pytest.mark.parametrize(
    "raw",
    [
        command("api.keepalive.v1"),
        command(source="agent"),
        command(id=7),
        command(id="não é um uuid"),
        json.dumps([COMMAND]),
        "isto não é json",
        b"\xff",
    ],
)
async def test_before_the_ownership_what_expects_no_answer_is_dropped(
    handover: Handover, raw: str | bytes
) -> None:
    await handover.receive(raw)

    assert handover.processed == []
    assert handover.refusals() == []
