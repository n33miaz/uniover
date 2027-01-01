"""A troca de instância da API: a conexão nova é aberta e confirmada antes de a antiga sair."""

import asyncio
import json
import logging
from collections.abc import Awaitable, Callable
from typing import Any

import pytest
from websockets.asyncio.server import ServerConnection

from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.adapters.transport_ws import WebSocketTransport
from uniover_agent.core import ConnectionSupervisor, EnvelopeFactory, EnvelopeGate
from uniover_agent.core.connection import (
    STOP_CREDENTIAL_REJECTED,
    STOP_HANDOVER,
    BackoffPolicy,
)

from .support import AGENT_ID, TOKEN, FakeApi, dump, envelope, tv_key

NOTICE = "api.restart.v1"
SERVER = "srv-antiga"
Link = Callable[[ServerConnection], Awaitable[None]]

# A conexão com a API funciona igual no laço principal e na thread própria.
pytestmark = pytest.mark.usefixtures("cloud_link")


def notice(**kw: Any) -> str:
    return dump(envelope(NOTICE, {"serverInstance": SERVER}, **kw))


def ack(hello: dict[str, Any]) -> str:
    body = {"instanceId": hello["body"]["instanceId"]}
    return dump(envelope("agent.handover.accepted.v1", body, correlation_id=hello["id"]))


async def until(ready: Callable[[], bool]) -> None:
    while not ready():  # noqa: ASYNC110 - o roteiro olha o estado do agente, que não avisa
        await asyncio.sleep(0.01)


async def read(connection: ServerConnection) -> dict[str, Any]:
    message: dict[str, Any] = json.loads(await connection.recv())
    return message


class Swap:
    """O agente de verdade (laço e transporte) contra uma API falsa que roteiriza cada conexão."""

    def __init__(
        self,
        *links: Link,
        reject: Callable[[str], int | None] | None = None,
        policy: BackoffPolicy | None = None,
    ) -> None:
        self.links = list(links)
        self.serving: set[asyncio.Task[Any]] = set()
        self.open: list[str] = []
        self.log: list[str] = []
        self.clock = FakeClock()
        self.connected = 0
        self.disconnected = 0
        # What each link was when its place was taken: `connected` counts the links so far.
        self.replaced: list[int] = []
        self.hold: asyncio.Event | None = None
        self.api = FakeApi(self._serve)
        if reject is not None:
            plain = self.api._process

            async def process(connection: ServerConnection, request: Any) -> Any:
                self.api.reject_status = reject(request.path)
                return await plain(connection, request)

            self.api._process = process  # type: ignore[method-assign]
        envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), self.clock)
        self.transport = WebSocketTransport(self.api_url, lambda: TOKEN, open_timeout=5)
        self.tasks: set[asyncio.Task[None]] = set()

        async def answer(command_id: str) -> None:
            if self.hold is not None:
                await self.hold.wait()
            await self.transport.send(envelopes.result(command_id, ok=True))

        async def handle(raw: str | bytes) -> None:
            message = json.loads(raw)
            self.log.append(f"run {message['id']}")
            task = asyncio.create_task(answer(message["id"]))
            self.tasks.add(task)
            task.add_done_callback(self.tasks.discard)

        async def on_connected() -> None:
            self.connected += 1

        def on_disconnected() -> None:
            self.disconnected += 1

        self.supervisor = ConnectionSupervisor(
            self.transport,
            handle,
            envelopes,
            self.clock,
            lambda: 0.5,
            agent_version="0.1.0",
            capabilities=("transport.keepalive.v1",),
            policy=policy,
            on_connected=on_connected,
            on_disconnected=on_disconnected,
            on_replaced=lambda: self.replaced.append(self.connected),
        )

    @property
    def api_url(self) -> str:
        return "ws://127.0.0.1:1/ws"

    async def _serve(self, connection: ServerConnection) -> None:
        assert connection.request is not None
        name = connection.request.path.rsplit("/", 1)[-1]
        self.log.append(f"open {name}")
        self.open.append(name)
        task = asyncio.current_task()
        assert task is not None
        self.serving.add(task)
        try:
            await self.links.pop(0)(connection)
        finally:
            self.serving.discard(task)
            self.open.remove(name)
            self.log.append(f"end {name}")

    async def run(self, done: asyncio.Event) -> None:
        """Roda até `done`; o laço ainda deve estar de pé e é cancelado no fim."""
        async with self.api as api:
            self.transport._url = api.url
            task = asyncio.create_task(self.supervisor.run())
            waiter = asyncio.create_task(done.wait())
            await asyncio.wait({task, waiter}, timeout=8, return_when=asyncio.FIRST_COMPLETED)
            finished = waiter.done()
            waiter.cancel()
            task.cancel()
            await asyncio.gather(task, waiter, return_exceptions=True)
            # O agente fechou as conexões dele: o que o roteiro ainda espera não prende o teste.
            if self.serving:
                await asyncio.wait(self.serving, timeout=1)
            for pending in tuple(self.serving):
                pending.cancel()
            assert finished, self.log


async def test_the_new_link_is_confirmed_before_the_old_one_closes() -> None:
    done, confirmed = asyncio.Event(), asyncio.Event()
    seen: dict[str, Any] = {}

    async def old(connection: ServerConnection) -> None:
        await read(connection)
        await connection.send(notice())
        await confirmed.wait()
        # A API que sai só fecha depois: até aqui o agente não pode ter fechado do lado dele.
        with pytest.raises(TimeoutError):
            async with asyncio.timeout(0.2):
                await connection.recv()
        await connection.close(4411, "server-restart")

    async def new(connection: ServerConnection) -> None:
        seen["hello"] = await read(connection)
        seen["old_open"] = "ws" in swap.open
        await connection.send(ack(seen["hello"]))
        confirmed.set()
        await connection.send(dump(tv_key(id="0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e02")))
        seen["reply"] = await read(connection)
        done.set()
        await connection.wait_closed()

    swap = Swap(old, new)
    await swap.run(done)

    assert seen["old_open"] is True
    assert seen["hello"]["body"]["handover"] is True
    assert seen["hello"]["body"]["swapFrom"] == SERVER
    assert seen["reply"]["correlationId"] == "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e02"
    assert swap.api.paths[1].endswith("/handover")
    assert swap.api.connections == 2
    # Só a do fim do teste: para o resto do agente a conexão nunca caiu.
    assert swap.disconnected == 1
    assert swap.connected == 2
    # What belonged to the old link hears of it, once, before the new one is announced.
    assert swap.replaced == [1]


async def test_each_result_goes_back_once_on_the_link_that_brought_the_command() -> None:
    done, confirmed = asyncio.Event(), asyncio.Event()
    first, second = (f"0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e{n}" for n in ("11", "12"))
    replies: dict[str, list[str]] = {"old": [], "new": []}

    async def old(connection: ServerConnection) -> None:
        await read(connection)
        await connection.send(dump(tv_key(id=first)))
        await connection.send(notice())
        replies["old"].append((await read(connection))["correlationId"])
        await connection.close(4411, "server-restart")

    async def new(connection: ServerConnection) -> None:
        await connection.send(ack(await read(connection)))
        await connection.send(dump(tv_key(id=second)))
        confirmed.set()
        replies["new"].append((await read(connection))["correlationId"])
        await asyncio.sleep(0.2)
        done.set()
        async for raw in connection:
            replies["new"].append(json.loads(raw)["type"])

    swap = Swap(old, new)
    swap.hold = asyncio.Event()

    async def release() -> None:
        # Os dois comandos ainda estão em curso quando a conexão nova assume.
        await confirmed.wait()
        await until(lambda: f"run {second}" in swap.log)
        assert swap.hold is not None
        swap.hold.set()

    releasing = asyncio.create_task(release())
    await swap.run(done)
    await releasing

    assert replies == {"old": [first], "new": [second]}
    assert [line for line in swap.log if line.startswith("run")] == [
        f"run {first}",
        f"run {second}",
    ]


async def test_a_refused_attempt_keeps_the_old_link_and_is_tried_again() -> None:
    done = asyncio.Event()

    async def old(connection: ServerConnection) -> None:
        await read(connection)
        await connection.send(notice())
        await connection.wait_closed()

    async def still_the_old_instance(connection: ServerConnection) -> None:
        await connection.close(1012, "service_restart")

    async def new(connection: ServerConnection) -> None:
        await connection.send(ack(await read(connection)))
        assert "ws" in swap.open
        done.set()
        await connection.wait_closed()

    swap = Swap(old, still_the_old_instance, new)
    await swap.run(done)
    assert swap.api.connections == 3
    assert swap.disconnected == 1


async def test_an_old_link_that_ends_first_waits_for_the_attempt_in_progress() -> None:
    done, gone = asyncio.Event(), asyncio.Event()

    async def old(connection: ServerConnection) -> None:
        await read(connection)
        await connection.send(notice())
        await until(lambda: "handover" in swap.open)
        connection.transport.abort()
        gone.set()

    async def new(connection: ServerConnection) -> None:
        hello = await read(connection)
        await gone.wait()
        await asyncio.sleep(0.1)
        await connection.send(ack(hello))
        await asyncio.sleep(0.2)
        done.set()
        await connection.wait_closed()

    swap = Swap(old, new)
    await swap.run(done)
    assert swap.api.connections == 2
    assert swap.disconnected == 1


async def test_the_handover_close_of_the_old_link_does_not_stop_the_agent() -> None:
    # A mesma instância recebeu as duas: ela fecha a antiga com o código da passagem.
    done, attached = asyncio.Event(), asyncio.Event()

    async def old(connection: ServerConnection) -> None:
        await read(connection)
        await connection.send(notice())
        await attached.wait()
        await connection.close(4410, "handover")

    async def new(connection: ServerConnection) -> None:
        hello = await read(connection)
        attached.set()
        await asyncio.sleep(0.1)
        await connection.send(ack(hello))
        await asyncio.sleep(0.2)
        done.set()
        await connection.wait_closed()

    swap = Swap(old, new)
    await swap.run(done)
    assert swap.supervisor.stop_reason != STOP_HANDOVER
    assert swap.api.connections == 2


async def test_an_api_without_the_candidate_route_gets_the_usual_reconnection() -> None:
    done = asyncio.Event()

    async def old(connection: ServerConnection) -> None:
        await read(connection)
        await connection.send(notice())
        await until(lambda: len(swap.api.paths) >= 2)
        await asyncio.sleep(0.1)
        await connection.close(4411, "server-restart")

    async def again(connection: ServerConnection) -> None:
        assert "handover" not in (await read(connection))["body"]
        done.set()
        await connection.wait_closed()

    swap = Swap(old, again, reject=lambda path: 404 if path.endswith("/handover") else None)
    await swap.run(done)
    assert [path.rsplit("/", 1)[-1] for path in swap.api.paths] == ["ws", "handover", "ws"]


async def test_a_revocation_heard_on_the_old_link_stops_the_agent() -> None:
    confirmed = asyncio.Event()

    async def old(connection: ServerConnection) -> None:
        await read(connection)
        await connection.send(notice())
        await confirmed.wait()
        await asyncio.sleep(0.1)
        await connection.close(4403, "revoked")

    async def new(connection: ServerConnection) -> None:
        await connection.send(ack(await read(connection)))
        confirmed.set()
        await connection.wait_closed()

    swap = Swap(old, new)
    async with swap.api as api:
        swap.transport._url = api.url
        await asyncio.wait_for(swap.supervisor.run(), timeout=8)
    assert swap.supervisor.stop_reason == STOP_CREDENTIAL_REJECTED


async def test_stopping_during_the_swap_closes_both_links() -> None:
    done, closed = asyncio.Event(), asyncio.Event()

    async def old(connection: ServerConnection) -> None:
        await read(connection)
        await connection.send(notice())
        await connection.wait_closed()
        closed.set()

    async def new(connection: ServerConnection) -> None:
        await connection.send(ack(await read(connection)))
        await asyncio.sleep(0.1)
        done.set()
        await connection.wait_closed()

    swap = Swap(old, new)
    await swap.run(done)
    assert closed.is_set()
    assert swap.open == []


async def test_a_window_without_a_switch_changes_nothing(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    done = asyncio.Event()
    refused = 0

    async def old(connection: ServerConnection) -> None:
        hello = await read(connection)
        assert "swapFrom" not in hello["body"]
        await connection.send(notice())
        await until(lambda: refused >= 3)
        # Um segundo aviso no meio da janela não a recomeça.
        await connection.send(notice(id="0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e21"))
        await until(lambda: refused >= 11)
        await asyncio.sleep(0.3)
        # A conexão atual segue servindo.
        await connection.send(dump(tv_key(id="0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e22")))
        assert (await read(connection))["type"] == "command.result.v1"
        done.set()
        await connection.wait_closed()

    async def the_same_instance(connection: ServerConnection) -> None:
        nonlocal refused
        assert (await read(connection))["body"]["swapFrom"] == SERVER
        refused += 1
        await connection.close(1012, "service_restart")

    swap = Swap(old, *[the_same_instance] * 40, policy=BackoffPolicy(swap_window=5))
    await swap.run(done)

    # Sorteio no meio da faixa: 0,45 s entre tentativas, só dentro da janela de 5 s.
    assert swap.clock.sleeps == pytest.approx([0.45] * len(swap.clock.sleeps))
    assert refused == len(swap.clock.sleeps) == 11
    assert swap.connected == 1
    assert "conexão perdida" not in caplog.text


async def test_the_agent_closes_the_old_link_when_the_api_does_not() -> None:
    done = asyncio.Event()

    async def old(connection: ServerConnection) -> None:
        await read(connection)
        await connection.send(notice())
        await connection.wait_closed()
        assert "handover" in swap.open
        done.set()

    async def new(connection: ServerConnection) -> None:
        await connection.send(ack(await read(connection)))
        await connection.wait_closed()

    swap = Swap(old, new, policy=BackoffPolicy(swap_drain=0.1))
    await swap.run(done)
    assert swap.disconnected == 1


async def test_a_notice_that_is_not_from_the_api_changes_nothing() -> None:
    done = asyncio.Event()

    async def old(connection: ServerConnection) -> None:
        await read(connection)
        await connection.send(notice(source="agent:outro"))
        await asyncio.sleep(0.2)
        done.set()
        await connection.wait_closed()

    swap = Swap(old)
    await swap.run(done)
    assert swap.api.connections == 1


async def test_a_transport_with_one_link_ignores_the_notice() -> None:
    forwarded: list[str | bytes] = []

    async def handle(raw: str | bytes) -> None:
        forwarded.append(raw)

    clock = FakeClock()
    transport = FakeTransport([[notice(), "comando"]])
    supervisor = ConnectionSupervisor(
        transport,
        handle,
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
        clock,
        lambda: 0.5,
        agent_version="0.1.0",
        capabilities=(),
    )
    task = asyncio.create_task(supervisor.run())
    for _ in range(400):
        if forwarded:
            break
        await asyncio.sleep(0)
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    assert forwarded == ["comando"]
