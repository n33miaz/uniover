"""A parada pedida no ícone da bandeja avisa o app (`stopped`) antes de fechar a sessão."""

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from typing import Any
from unittest.mock import AsyncMock

import pytest

from uniover_agent.adapters.pc_screen_presence import (
    STOP_DELIVERED,
    STOP_OWNER,
    STOP_TRAY,
)
from uniover_agent.adapters.pc_screen_worker import Capture, Offer, Probes, ScreenSession

from .test_pc_screen_stop import until
from .test_pc_screen_worker import session


def worker_offer(**extra: Any) -> bytes:
    data = {"sdp": "s", "token": "t", "tokenTtlSeconds": 10, "maxLifetimeSeconds": 60, **extra}
    return json.dumps(data).encode()


def texts(sent: list[str | bytes]) -> list[dict[str, Any]]:
    return [json.loads(item) for item in sent if isinstance(item, str)]


def stopping_viewing(reason: list[str | None]) -> Any:
    @asynccontextmanager
    async def viewing() -> AsyncIterator[Callable[[], str | None]]:
        yield lambda: reason[0]

    return viewing


async def streaming(
    reason: list[str | None],
) -> tuple[ScreenSession, Any, asyncio.Task[None]]:
    screen, channel = session("192.168.1.6")
    screen.authorized = True
    screen.ready.set()

    def capture(_request: Any, _previous: int | None) -> Capture:
        return Capture(1, 128, 72, b"jpeg")

    task = asyncio.create_task(screen.stream(capture, lambda: 0, stopping_viewing(reason)))
    channel.message(k="s.get")
    await until(lambda: any(isinstance(item, bytes) for item in channel.sent))
    return screen, channel, task


async def test_the_owner_stop_tells_the_app_and_closes_without_another_frame() -> None:
    reason: list[str | None] = [None]
    screen, channel, task = await streaming(reason)

    reason[0] = STOP_OWNER
    await asyncio.wait_for(task, timeout=2)

    assert screen.closed.is_set()
    assert channel.sent[-1] == json.dumps({"k": "s.state", "state": "stopped"})
    assert texts(channel.sent).count({"k": "s.state", "state": "stopped"}) == 1


@pytest.mark.parametrize(
    ("stop", "buffered", "delivered"),
    [(STOP_OWNER, 0, True), (STOP_OWNER, 1, False), (STOP_TRAY, 0, False)],
    ids=["drained", "drain-timeout", "tray-closed"],
)
async def test_the_worker_tells_the_agent_only_when_the_owner_stop_reached_the_app(
    monkeypatch: pytest.MonkeyPatch, stop: str, buffered: int, delivered: bool
) -> None:
    screen, channel = session("192.168.1.6")
    screen.peer.close = AsyncMock()
    channel.bufferedAmount = buffered

    async def answer(_sdp: str) -> str:
        return "resposta"

    monkeypatch.setattr(screen, "answer", answer)
    replies: list[dict[str, str]] = []

    def reply(data: dict[str, str]) -> None:
        replies.append(data)
        channel.message(k="auth", token="bilhete-de-teste")

    offer = Offer.parse(worker_offer(token="bilhete-de-teste"))
    await asyncio.wait_for(
        screen.run(offer, asyncio.Event(), reply, stopping_viewing([stop]), Probes()), timeout=2
    )

    assert replies[0] == {"sdp": "resposta"}
    assert ({"k": STOP_DELIVERED} in replies) is delivered
    if stop == STOP_OWNER:
        assert texts(channel.sent) == [{"k": "s.state", "state": "stopped"}]
        assert await screen.report_state("stopped") is delivered
    assert screen.stop_delivered is delivered
    if delivered:
        assert replies[-1] == {"k": STOP_DELIVERED}


async def test_an_owner_stop_on_an_open_channel_is_reported_as_delivered() -> None:
    screen, channel = session("192.168.1.6")

    channel.bufferedAmount = 1
    notice = asyncio.create_task(screen.report_state("stopped"))
    await until(lambda: bool(channel.sent))
    assert not notice.done()
    assert not screen.closed.is_set()

    channel.bufferedAmount = 0
    channel.handlers["bufferedamountlow"]()
    assert await asyncio.wait_for(notice, timeout=2) is True
    assert channel.sent == [json.dumps({"k": "s.state", "state": "stopped"})]
    assert screen.closed.is_set()


async def test_an_owner_stop_on_a_closing_channel_stays_pending_for_the_renewal() -> None:
    """Com o canal já fechando, o aviso não sai: o worker não diz ao agente que entregou, e a
    renovação seguinte, que ainda vê o pedido do dono, avisa o app."""
    screen, channel = session("192.168.1.6")
    screen.authorized = True
    screen.ready.set()
    channel.readyState = "closing"

    def capture(_request: Any, _previous: int | None) -> Capture:
        pytest.fail("nenhum quadro sai de uma visualização parada")

    await asyncio.wait_for(
        screen.stream(capture, lambda: 0, stopping_viewing([STOP_OWNER])), timeout=2
    )

    assert channel.sent == []
    assert screen.closed.is_set()
    assert screen.stop_delivered is False
    # Outro chamador do mesmo estado também não toma o aviso como entregue.
    assert await screen.report_state("stopped") is False

    renewal, renewal_channel = session("192.168.1.6")
    renewal.authorized = True
    renewal.ready.set()
    await asyncio.wait_for(
        renewal.stream(capture, lambda: 0, stopping_viewing([STOP_OWNER])), timeout=2
    )

    assert renewal_channel.sent == [json.dumps({"k": "s.state", "state": "stopped"})]
    assert renewal.stop_delivered is True


async def test_a_vanished_tray_closes_without_claiming_the_owner_stopped() -> None:
    reason: list[str | None] = [None]
    screen, channel, task = await streaming(reason)

    reason[0] = STOP_TRAY
    await asyncio.wait_for(task, timeout=2)

    assert screen.closed.is_set()
    assert {"k": "s.state", "state": "stopped"} not in texts(channel.sent)


async def test_a_renewal_already_stopped_only_tells_the_app() -> None:
    screen, channel = session("192.168.1.6")
    screen.authorized = True
    screen.ready.set()
    channel.message(k="s.get")

    def capture(_request: Any, _previous: int | None) -> Capture:
        pytest.fail("nenhum quadro sai de uma visualização parada")

    await asyncio.wait_for(
        screen.stream(capture, lambda: 0, stopping_viewing([STOP_OWNER])), timeout=2
    )

    assert channel.sent == [json.dumps({"k": "s.state", "state": "stopped"})]
    assert screen.closed.is_set()
