"""Estado da auto-atualização: `hello`, reenvio e aviso."""

import asyncio
import time
from typing import Any

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.core import (
    ConnectionSupervisor,
    EnvelopeFactory,
    EnvelopeGate,
    UpdateStatusWatcher,
)
from uniover_agent.ports import TransportError
from uniover_agent.ports.remote_care import UpdateStatus

from .support import AGENT_ID, beat_now
from .support_update_status import OLD, factory


class Harness:
    def __init__(self, update_status: Any, *, rehello: float = 300.0) -> None:
        self.clock = FakeClock()
        self.transport = FakeTransport([[]] * 3)
        self.supervisor = ConnectionSupervisor(
            self.transport,
            self._process,
            EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), self.clock),
            self.clock,
            lambda: 0.5,
            agent_version="0.1.0",
            capabilities=["transport.keepalive.v1"],
            update_status=update_status,
            rehello_interval=rehello,
        )

    async def _process(self, raw: str | bytes) -> None:
        return None

    async def first_hello(self) -> dict[str, Any]:
        task = asyncio.create_task(self.supervisor.run())
        for _ in range(200):
            if self.transport.sent:
                break
            await asyncio.sleep(0)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        return self.transport.sent[0]


async def test_the_hello_carries_the_update_state() -> None:
    body = {"outcome": "up_to_date", "installedSha": OLD, "latestSha": OLD}
    hello = await Harness(lambda: body).first_hello()
    assert hello["body"]["update"] == body


async def test_an_old_agent_style_hello_has_no_update_at_all() -> None:
    hello = await Harness(None).first_hello()
    assert "update" not in hello["body"]


@pytest.mark.parametrize("bad", [{"outcome": "bogus"}, {"outcome": "failed", "reason": "x" * 999}])
async def test_a_state_the_contract_refuses_never_keeps_the_agent_from_saying_hello(
    bad: dict[str, Any],
) -> None:
    hello = await Harness(lambda: bad).first_hello()
    assert hello["body"]["agentVersion"] == "0.1.0"
    assert "update" not in hello["body"]


async def test_a_reader_that_blows_up_never_keeps_the_agent_from_saying_hello() -> None:
    def explode() -> dict[str, Any]:
        raise RuntimeError("disco sumiu")

    hello = await Harness(explode).first_hello()
    assert "update" not in hello["body"]


async def test_the_hello_is_sent_again_while_connected() -> None:
    harness = Harness(lambda: {"outcome": "updated"}, rehello=0.0)
    harness.supervisor._keepalive_sleep = beat_now
    task = asyncio.create_task(harness.supervisor.run())
    hellos = 0
    for _ in range(500):
        hellos = sum(1 for m in harness.transport.sent if m["type"] == "agent.hello.v1")
        await asyncio.sleep(0)
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    assert hellos >= 1


class RecordingTransport(FakeTransport):
    def __init__(self) -> None:
        super().__init__()
        self.fail = False

    async def send(self, message: dict[str, Any]) -> None:
        if self.fail:
            raise TransportError("sem conexão")
        await super().send(message)


class MutableSource:
    def __init__(self, status: UpdateStatus) -> None:
        self.status = status

    def read(self) -> UpdateStatus:
        return self.status


async def test_the_watcher_tells_the_api_only_when_the_state_changes() -> None:
    transport = RecordingTransport()
    source = MutableSource(UpdateStatus(outcome="up_to_date", installed_sha=OLD))
    watcher = UpdateStatusWatcher(source, transport, factory(), FakeClock())
    await watcher.poll()
    assert [m["type"] for m in transport.sent] == ["agent.update.status.v1"]
    await watcher.poll()
    assert len(transport.sent) == 1
    source.status = UpdateStatus(outcome="updating", installed_sha=OLD)
    await watcher.poll()
    assert transport.sent[-1]["body"]["outcome"] == "updating"
    assert len(transport.sent) == 2


async def test_a_change_missed_while_offline_goes_out_when_the_link_is_back() -> None:
    transport = RecordingTransport()
    source = MutableSource(UpdateStatus(outcome="failed", reason="sem rede"))
    watcher = UpdateStatusWatcher(source, transport, factory(), FakeClock())
    transport.fail = True
    await watcher.poll()
    assert transport.sent == []
    transport.fail = False
    await watcher.poll()
    assert transport.sent[0]["body"] == {"outcome": "failed", "reason": "sem rede"}


async def test_the_watcher_loop_survives_a_broken_poll_and_starts_from_the_current_state() -> None:
    clock = FakeClock()
    transport = RecordingTransport()
    calls = {"n": 0}

    class Flaky:
        def read(self) -> UpdateStatus:
            calls["n"] += 1
            if calls["n"] == 2:
                raise RuntimeError("quebrou")
            return UpdateStatus(outcome="updated" if calls["n"] > 2 else "not_checked")

    watcher = UpdateStatusWatcher(Flaky(), transport, factory(), clock, interval=1.0)
    task = asyncio.create_task(watcher.run())
    # A leitura roda numa thread: espera por tempo (não por voltas do laço), senão um PC carregado
    # derruba o teste sem defeito nenhum.
    end = time.monotonic() + 10
    while not transport.sent and time.monotonic() < end:  # noqa: ASYNC110
        await asyncio.sleep(0.01)
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    # A primeira leitura é o ponto de partida (o `hello` já a levou): só a mudança sai.
    assert transport.sent[0]["body"]["outcome"] == "updated"
