"""Ordem entre as duas entradas das teclas da TV: a nuvem (WebSocket) e o canal direto (a ponte).

Aqui o laço de eventos é o de verdade. A nuvem é um servidor WebSocket local (em outra thread, para
seguir mandando com o laço principal parado) lido pelo `WebSocketTransport` de produção na thread da
conexão (`CloudLinkThread`), e o leitor entrega cada quadro ao `ProcessMessage`, como o do agente
(`Connection._read`). O canal direto é a `TvDirectBridge` de produção, chamada de outra thread, como
o laço do canal faz, e levando a tecla ao laço principal com `call_soon_threadsafe`, como o
`MainLoopCaller`. A faixa da TV fica no laço principal, que é o padrão.

O que estes testes garantem: a cadeia das teclas executa na ordem em que cada tecla CHEGOU ao
agente, venha de onde vier, mesmo depois de uma parada do laço principal. Chegar é ser lida pela
thread do caminho dela (a da conexão ou a do canal), que não depende do laço principal.
"""

import asyncio
import json
import queue
import threading
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from functools import partial
from typing import Any

import pytest
from websockets.asyncio.server import ServerConnection

from uniover_agent.adapters.cloud_link_thread import CLOUD_LINK_THREAD_NAME, CloudLinkThread
from uniover_agent.adapters.fakes import FakeClock, FakeTransport, FakeTvRemote
from uniover_agent.adapters.pc_input_thread import PcInputThread
from uniover_agent.adapters.transport_ws import WebSocketTransport
from uniover_agent.core import (
    Command,
    CommandResult,
    EnvelopeFactory,
    EnvelopeGate,
    HandleCommand,
    ProcessMessage,
    TvSessionManager,
    tv_key_handler,
)
from uniover_agent.core.pc.tv_bridge import TvDirectBridge
from uniover_agent.core.tv.arrival import ArrivalOrder

from .support import AGENT_ID, TOKEN, FakeApi, dump, envelope

# Teto de cada espera: nada aqui depende de tempo, só de eventos; o teto só evita travar a suíte.
WAIT_SECONDS = 5.0


class GatedRemote(FakeTvRemote):
    """Com `hold` ligado, a próxima tecla avisa (`busy`) e espera `gate`: a TV ainda ocupada.

    Cada tecla aplicada vai também para `applied`, que o teste consome na ordem."""

    def __init__(self) -> None:
        super().__init__()
        self.hold = False
        self.busy = asyncio.Event()
        self.gate = asyncio.Event()
        self.applied: asyncio.Queue[str] = asyncio.Queue()

    async def send_key(
        self, key: str, direction: str = "SHORT", *, before_send: Callable[[], None] | None = None
    ) -> None:
        if self.hold:
            self.hold = False
            self.busy.set()
            await self.gate.wait()
        await super().send_key(key, direction, before_send=before_send)
        self.applied.put_nowait(key)


class ObservedOrder(ArrivalOrder):
    """Avisa (`marks`) cada tecla da nuvem que chegou, da thread que a leu."""

    def __init__(self) -> None:
        super().__init__()
        self.marks: queue.Queue[int] = queue.Queue()

    def arrived(self) -> int:
        mark = super().arrived()
        self.marks.put(mark)
        return mark


class CloudServer:
    """A API: um servidor WebSocket numa thread só dele."""

    def __init__(self) -> None:
        self.host = PcInputThread(name="test-cloud")
        self.api = FakeApi(self._serve)
        self.connection: ServerConnection | None = None
        self.connected = threading.Event()

    async def _serve(self, connection: ServerConnection) -> None:
        self.connection = connection
        self.connected.set()

    def send(self, text: str) -> None:
        """De qualquer thread, sem depender do laço principal."""
        loop, connection = self.host.loop, self.connection
        assert loop is not None and connection is not None
        asyncio.run_coroutine_threadsafe(connection.send(text), loop).result(WAIT_SECONDS)


@dataclass
class Rig:
    process: ProcessMessage
    remote: GatedRemote
    bridge: TvDirectBridge
    cloud: CloudServer
    order: ObservedOrder
    transport: WebSocketTransport
    clock: FakeClock
    # Cada tecla, no instante em que entrou na cadeia (o leitor a processou ou o callback da ponte
    # rodou no laço principal).
    entered: asyncio.Queue[str]
    direct_results: list[str]

    def write_cloud(self, key: str) -> None:
        """Uma tecla da nuvem; volta quando ela chegou ao agente (de outra thread)."""
        self.cloud.send(dump(envelope("tv.key.v3", {"key": key})))
        self.order.marks.get(timeout=WAIT_SECONDS)

    def submit_direct(self, key: str) -> None:
        """Uma tecla pelo canal direto (chamado da thread do canal)."""
        self.bridge.submit(
            Command(f"direto-{key}", "tv.key.v3", {"key": key}),
            self.clock.monotonic(),
            lambda result: self.direct_results.append(result.status.value),
        )

    async def wait_keys(self, count: int) -> list[str]:
        """As próximas `count` teclas que a TV aplicou, na ordem."""
        async with asyncio.timeout(WAIT_SECONDS):
            return [await self.remote.applied.get() for _ in range(count)]

    async def wait_entered(self, key: str) -> None:
        """Espera `key` entrar na cadeia (executando ou ainda na vez)."""
        async with asyncio.timeout(WAIT_SECONDS):
            assert await self.entered.get() == key


async def read_cloud(
    transport: WebSocketTransport, process: ProcessMessage, entered: asyncio.Queue[str]
) -> None:
    # Como o leitor do agente: um quadro por vez, entregue ao `ProcessMessage` antes do próximo.
    async for raw in transport.incoming():
        await process(raw)
        entered.put_nowait(json.loads(raw)["body"]["key"])


@asynccontextmanager
async def rig() -> AsyncIterator[Rig]:
    loop = asyncio.get_running_loop()
    clock = FakeClock()  # parado: nenhuma tecla envelhece; só a ordem está em jogo
    remote = GatedRemote()
    session = TvSessionManager(clock, remote)
    keys = tv_key_handler(session, monotonic=clock.monotonic)
    gate = EnvelopeGate(AGENT_ID)
    process = ProcessMessage(
        AGENT_ID,
        gate,
        HandleCommand({"tv.key.v3": keys}, clock),
        EnvelopeFactory(AGENT_ID, gate, clock),
        FakeTransport(),
        monotonic=clock.monotonic,
    )

    entered: asyncio.Queue[str] = asyncio.Queue()

    def deliver(
        command: Command,
        received_at: float,
        on_result: Callable[[CommandResult], None],
        valid: Callable[[], bool],
    ) -> None:
        process.submit_direct_tv(command, received_at, on_result, valid)
        entered.put_nowait(command.body["key"])

    def to_main(callback: Callable[..., None], *args: Any) -> None:
        # Como o `MainLoopCaller`: da thread do canal ao laço principal, sem esperar.
        loop.call_soon_threadsafe(callback, *args)

    def to_lane(callback: Callable[[], None]) -> None:
        callback()  # o `ack` voltaria ao laço do canal; aqui só se anota o resultado

    order = ObservedOrder()
    bridge = TvDirectBridge(deliver, to_main=order.behind(to_main), to_lane=to_lane)
    cloud = CloudServer()
    link_thread = CloudLinkThread(order)
    cloud.host.start()
    link_thread.start()
    await cloud.host.call(cloud.api.__aenter__)
    transport = WebSocketTransport(cloud.api.url, lambda: TOKEN, open_timeout=WAIT_SECONDS)
    transport.read_on(link_thread)
    await transport.connect()
    # The handshake ends on the client before the server handler has to have run.
    assert await asyncio.to_thread(cloud.connected.wait, WAIT_SECONDS)
    reading = asyncio.create_task(read_cloud(transport, process, entered))
    built = Rig(process, remote, bridge, cloud, order, transport, clock, entered, [])
    try:
        # A sessão já aberta, como no uso: a primeira tecla abre e as do teste só disputam a vez.
        await asyncio.to_thread(built.write_cloud, "HOME")
        await built.wait_entered("HOME")
        assert await built.wait_keys(1) == ["HOME"]
        yield built
    finally:
        reading.cancel()
        await asyncio.gather(reading, return_exceptions=True)
        await transport.close()
        await process.aclose()
        await link_thread.stop()
        await cloud.host.call(partial(cloud.api.__aexit__, None, None, None))
        await asyncio.to_thread(cloud.host.stop)
    assert CLOUD_LINK_THREAD_NAME not in {thread.name for thread in threading.enumerate()}


async def stall_while(action: Callable[[], None]) -> None:
    """Prende o laço principal (um callback que bloqueia) enquanto outra thread roda `action`.

    Tudo o que `action` manda (bytes no socket, teclas pela ponte) chega com o laço parado."""
    loop = asyncio.get_running_loop()
    stalled = threading.Event()
    release = threading.Event()

    def block() -> None:
        stalled.set()
        release.wait(WAIT_SECONDS)

    def other_thread() -> None:
        if stalled.wait(WAIT_SECONDS):
            try:
                action()
            finally:
                release.set()

    worker = threading.Thread(target=other_thread)
    worker.start()
    loop.call_soon(block)
    try:
        await asyncio.sleep(0)  # o `block` roda aqui e só volta com a ação feita
    finally:
        release.set()
        await asyncio.to_thread(worker.join, WAIT_SECONDS)
    assert stalled.is_set()


async def test_rig_waits_for_a_late_server_handler(monkeypatch: pytest.MonkeyPatch) -> None:
    # The client's `connect()` can return before the server handler has run.
    serve = CloudServer._serve

    async def late(server: CloudServer, connection: ServerConnection) -> None:
        await asyncio.sleep(0.2)
        await serve(server, connection)

    monkeypatch.setattr(CloudServer, "_serve", late)

    async with rig() as r:
        assert r.cloud.connection is not None


async def test_a_cloud_key_already_read_stays_ahead_of_a_later_direct_key() -> None:
    async with rig() as r:
        r.remote.hold = True
        await asyncio.to_thread(r.write_cloud, "RIGHT")
        await r.wait_entered("RIGHT")
        await asyncio.wait_for(r.remote.busy.wait(), WAIT_SECONDS)

        # A TV ainda está com o RIGHT quando o OK chega pela ponte.
        await asyncio.to_thread(r.submit_direct, "OK")
        await r.wait_entered("OK")
        r.remote.gate.set()

        assert await r.wait_keys(2) == ["RIGHT", "OK"]
        assert r.direct_results == ["ok"]


async def test_a_direct_key_already_queued_stays_ahead_of_a_later_cloud_key() -> None:
    async with rig() as r:
        r.remote.hold = True
        await asyncio.to_thread(r.submit_direct, "DOWN")
        await r.wait_entered("DOWN")
        await asyncio.wait_for(r.remote.busy.wait(), WAIT_SECONDS)

        await asyncio.to_thread(r.write_cloud, "LEFT")
        await r.wait_entered("LEFT")
        r.remote.gate.set()

        assert await r.wait_keys(2) == ["DOWN", "LEFT"]


async def test_both_paths_keep_the_arrival_order_across_a_stall() -> None:
    async with rig() as r:

        def arrive() -> None:
            r.write_cloud("RIGHT")
            r.submit_direct("UP")
            r.write_cloud("LEFT")
            r.submit_direct("DOWN")

        await stall_while(arrive)

        assert await r.wait_keys(4) == ["RIGHT", "UP", "LEFT", "DOWN"]


async def test_a_cloud_key_that_arrived_first_during_a_stall_runs_first() -> None:
    async with rig() as r:

        def arrive() -> None:
            r.write_cloud("RIGHT")  # chega primeiro ao agente...
            r.submit_direct("OK")  # ...e esta depois, ainda com o laço parado

        await stall_while(arrive)

        assert await r.wait_keys(2) == ["RIGHT", "OK"]


async def test_a_direct_key_that_arrived_first_during_a_stall_runs_first() -> None:
    async with rig() as r:

        def arrive() -> None:
            r.submit_direct("OK")
            r.write_cloud("RIGHT")

        await stall_while(arrive)

        assert await r.wait_keys(2) == ["OK", "RIGHT"]
