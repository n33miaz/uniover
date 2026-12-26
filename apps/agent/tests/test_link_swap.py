"""Duas conexões ao mesmo tempo: a busca da nova e a resposta que volta por onde veio o comando."""

import asyncio
import json
from typing import Any

import pytest
from websockets.asyncio.server import ServerConnection

from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.adapters.transport_ws import WebSocketTransport
from uniover_agent.core.link_swap import (
    HANDOVER_ACCEPTED_TYPE,
    RESTART_NOTICE_TYPE,
    LinkSwap,
    NewLink,
    SwappableTransport,
    api_message_body,
)

from .support import TOKEN, FakeApi, dump, envelope

# A conexão com a API funciona igual no laço principal e na thread própria.
pytestmark = pytest.mark.usefixtures("cloud_link")


def hello(instance_id: str, swap_from: str) -> dict[str, Any]:
    return {"type": "hello", "instanceId": instance_id, "swapFrom": swap_from}


def search(transport: SwappableTransport, clock: FakeClock, window: float = 60) -> LinkSwap:
    return LinkSwap(
        transport,
        hello,
        clock,
        lambda: 0.5,
        window=window,
        attempt_timeout=5,
        close_timeout=1,
    )


def accepted(instance_id: str) -> str:
    return dump(envelope(HANDOVER_ACCEPTED_TYPE, {"instanceId": instance_id}))


async def test_the_search_retries_and_returns_the_confirmed_link_with_what_came_before() -> None:
    hellos: list[dict[str, Any]] = []

    async def script(connection: ServerConnection) -> None:
        assert connection.request is not None
        if not connection.request.path.endswith("/handover"):
            return
        hellos.append(json.loads(await connection.recv()))
        if len(hellos) < 3:
            await connection.close(1012, "service_restart")
            return
        await connection.send(accepted("de-outra-execucao"))
        await connection.send("cedo")
        await connection.send(accepted(hellos[-1]["instanceId"]))

    clock = FakeClock()
    async with FakeApi(script) as api:
        transport = WebSocketTransport(api.url, lambda: TOKEN, open_timeout=5)
        await transport.connect()
        swap = search(transport, clock)
        swap.notice({"serverInstance": "srv-antiga"})
        link = await asyncio.wait_for(swap.run(), timeout=8)
        assert link is not None
        old = transport.adopt(link.transport)
        assert old.connected
        assert transport.connected
        await old.close()
        await transport.close()

    assert link.early == ("cedo",)
    assert [item["swapFrom"] for item in hellos] == ["srv-antiga"] * 3
    assert len({item["instanceId"] for item in hellos}) == 3
    assert clock.sleeps == [0.5] * 3


async def test_an_answer_goes_back_on_the_link_that_brought_the_command() -> None:
    received: dict[str, list[str]] = {"ws": [], "handover": []}

    async def script(connection: ServerConnection) -> None:
        assert connection.request is not None
        name = connection.request.path.rsplit("/", 1)[-1]
        await connection.send(json.dumps({"id": f"por-{name}"}))
        async for raw in connection:
            received[name].append(json.loads(raw)["n"])

    async with FakeApi(script) as api:
        transport = WebSocketTransport(api.url, lambda: TOKEN, open_timeout=5)
        await transport.connect()
        await anext(aiter(transport.incoming()))
        candidate = transport.candidate()
        await candidate.connect()
        await anext(aiter(candidate.incoming()))
        old = transport.adopt(candidate)

        await transport.send({"n": "antiga", "correlationId": "por-ws"})
        await transport.send({"n": "nova", "correlationId": "por-handover"})
        await transport.send({"n": "sem-pedido", "correlationId": None})
        await old.close()
        # A anterior saiu: a resposta que faltava vai pela atual, em vez de se perder.
        await transport.send({"n": "atrasada", "correlationId": "por-ws"})
        await transport.close()

    assert received == {"ws": ["antiga"], "handover": ["nova", "sem-pedido", "atrasada"]}


async def test_a_refused_credential_ends_the_window_at_once() -> None:
    clock = FakeClock()
    async with FakeApi(reject_status=401) as api:
        swap = search(WebSocketTransport(api.url, lambda: TOKEN, open_timeout=5), clock)
        swap.notice({"serverInstance": "srv-antiga"})
        task: asyncio.Task[NewLink | None] = asyncio.create_task(swap.run())
        while len(api.paths) < 1 or swap.attempting:  # noqa: ASYNC110 - a API falsa não avisa
            await asyncio.sleep(0.01)
        await asyncio.sleep(0.05)
        assert not task.done()  # segue à espera do próximo aviso
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    assert len(api.paths) == 1


@pytest.mark.parametrize("body", [{}, {"serverInstance": ""}, {"serverInstance": "x" * 65}])
async def test_a_malformed_notice_starts_nothing(body: dict[str, Any]) -> None:
    clock = FakeClock()
    swap = search(WebSocketTransport("ws://127.0.0.1:1/ws", lambda: TOKEN), clock)
    swap.notice(body)
    with pytest.raises(TimeoutError):
        await asyncio.wait_for(swap.run(), timeout=0.05)
    assert clock.sleeps == []


def test_only_the_transport_with_two_links_can_swap() -> None:
    assert isinstance(WebSocketTransport("ws://x/ws", lambda: TOKEN), SwappableTransport)
    assert not isinstance(FakeTransport([]), SwappableTransport)


def test_the_message_body_is_read_only_from_the_api() -> None:
    notice = envelope(RESTART_NOTICE_TYPE, {"serverInstance": "a"})
    assert api_message_body(dump(notice), RESTART_NOTICE_TYPE) == {"serverInstance": "a"}
    assert api_message_body(dump(notice).encode(), RESTART_NOTICE_TYPE) == {"serverInstance": "a"}
    assert api_message_body(dump(notice | {"source": "agent:x"}), RESTART_NOTICE_TYPE) == {}
    assert api_message_body(dump(notice), HANDOVER_ACCEPTED_TYPE) is None
    assert api_message_body(RESTART_NOTICE_TYPE, RESTART_NOTICE_TYPE) is None
