"""A conexão com a API numa thread própria e a ordem de chegada das teclas da TV."""

import asyncio
import threading
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager

import pytest
from websockets.asyncio.client import ClientConnection, connect
from websockets.asyncio.server import ServerConnection

from uniover_agent.adapters.cloud_link_thread import (
    CLOUD_LINK_THREAD_NAME,
    MAX_UNREAD_FRAMES,
    CloudLinkThread,
)
from uniover_agent.adapters.transport_ws import WebSocketTransport
from uniover_agent.core.tv.arrival import ArrivalOrder

from .support import TOKEN, FakeApi, dump, envelope, tv_key

WAIT_SECONDS = 5.0


def direct(order: ArrivalOrder, ran: list[str]) -> Callable[..., None]:
    """O salto do canal direto, atrás da ordem de chegada; aqui ele roda na hora."""

    def hop(callback: Callable[..., None], *args: str) -> None:
        callback(*args)

    ordered = order.behind(hop)
    return lambda key: ordered(ran.append, key)


# --- a ordem ------------------------------------------------------------------------------------


def test_a_direct_key_waits_only_for_what_arrived_before_it() -> None:
    order, ran = ArrivalOrder(), list[str]()
    submit = direct(order, ran)
    submit("free")
    first = order.arrived()
    submit("after-first")
    second = order.arrived()
    submit("after-second")
    assert ran == ["free"]

    order.settled(first)
    assert ran == ["free", "after-first"]
    order.settled(second)
    order.settled(second)  # de novo: nada muda
    submit("later")
    assert ran == ["free", "after-first", "after-second", "later"]


def test_frames_settled_out_of_order_release_no_key_early() -> None:
    # Na troca de instância há duas conexões, cada uma com o seu passo.
    order, ran = ArrivalOrder(), list[str]()
    submit = direct(order, ran)
    first, second = order.arrived(), order.arrived()
    submit("key")
    order.settled(second)
    assert ran == []
    order.settled(first)
    assert ran == ["key"]


# --- a thread -----------------------------------------------------------------------------------


@asynccontextmanager
async def link_thread(order: ArrivalOrder) -> AsyncIterator[CloudLinkThread]:
    thread = CloudLinkThread(order)
    thread.start()
    try:
        yield thread
    finally:
        await thread.stop()
        assert CLOUD_LINK_THREAD_NAME not in {item.name for item in threading.enumerate()}


async def until(condition: Callable[[], bool]) -> None:
    async with asyncio.timeout(WAIT_SECONDS):
        while not condition():  # noqa: ASYNC110 - o estado muda em outra thread
            await asyncio.sleep(0.005)


async def test_closing_with_an_untreated_tv_frame_releases_the_direct_key() -> None:
    async def script(connection: ServerConnection) -> None:
        await connection.send(dump(tv_key()))

    order, ran = ArrivalOrder(), list[str]()
    async with FakeApi(script) as api, link_thread(order) as thread:
        transport = WebSocketTransport(api.url, lambda: TOKEN, open_timeout=WAIT_SECONDS)
        transport.read_on(thread)
        await transport.connect()
        await until(lambda: bool(order._open))
        direct(order, ran)("OK")
        assert ran == []

        await transport.close()
        assert ran == ["OK"]


async def test_other_frames_never_hold_a_direct_key() -> None:
    async def script(connection: ServerConnection) -> None:
        await connection.send(dump(envelope("agent.features.v1", {"features": []})))

    order, ran = ArrivalOrder(), list[str]()
    async with FakeApi(script) as api, link_thread(order) as thread:
        transport = WebSocketTransport(api.url, lambda: TOKEN, open_timeout=WAIT_SECONDS)
        transport.read_on(thread)
        await transport.connect()
        assert await anext(transport.incoming())
        direct(order, ran)("OK")
        assert ran == ["OK"]
        await transport.close()


async def test_a_slow_reader_gets_every_frame_in_order() -> None:
    total = MAX_UNREAD_FRAMES * 3

    async def script(connection: ServerConnection) -> None:
        for index in range(total):
            await connection.send(str(index))
        await connection.close()

    async with FakeApi(script) as api, link_thread(ArrivalOrder()) as thread:
        connection = await thread.open(lambda: _open(api))
        await until(lambda: len(connection._frames) >= MAX_UNREAD_FRAMES)
        await asyncio.sleep(0.05)
        assert len(connection._frames) <= MAX_UNREAD_FRAMES + 1  # a leitura parou no teto
        assert [message async for message in connection] == [str(i) for i in range(total)]
        await connection.close()


async def _open(api: FakeApi) -> ClientConnection:
    return await connect(api.url)


async def test_an_open_cancelled_as_it_finishes_leaves_no_connection() -> None:
    connected, go = threading.Event(), threading.Event()
    opened: list[ClientConnection] = []

    async def opening() -> ClientConnection:
        opened.append(await _open(api))
        connected.set()
        await asyncio.to_thread(go.wait, WAIT_SECONDS)
        return opened[0]

    async with FakeApi() as api, link_thread(ArrivalOrder()) as thread:
        task = asyncio.create_task(thread.open(opening))
        await until(connected.is_set)
        # Com o laço principal preso, a abertura termina na thread sem que ele saiba.
        go.set()
        loop = thread._host.loop
        assert loop is not None
        asyncio.run_coroutine_threadsafe(asyncio.sleep(0.2), loop).result(WAIT_SECONDS)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        async with asyncio.timeout(WAIT_SECONDS):
            await asyncio.gather(*thread._leftovers)
        assert opened[0].close_code is not None
