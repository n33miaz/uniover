"""Cobre o ritmo de captura e os prazos da sessão de tela, com o relógio na mão do teste.

Usa o canal falso de `test_pc_screen_worker.py`.
"""

import asyncio
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager, nullcontext
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters import pc_screen_worker
from uniover_agent.adapters.pc_screen_worker import (
    FRAME_TIMEOUT,
    REQUEST_IDLE_TIMEOUT,
    Capture,
    FrameRequest,
    Offer,
    Probes,
)
from uniover_agent.ports.pc_direct import SCREEN_MAX_LIFETIME_SECONDS

from .test_pc_screen_worker import WORKER, session


async def test_capture_respects_requested_frame_period(monkeypatch: pytest.MonkeyPatch) -> None:
    measure, _channel = session("192.168.1.6")
    request = FrameRequest(1280, 8, 0, False)
    measure.requests.put_nowait(request)
    now = 100.0
    captures: list[float] = []

    async def sleep(delay: float) -> None:
        nonlocal now
        now += delay

    async def capture_in_thread(_capture: Any, request: FrameRequest, _previous: Any) -> Capture:
        captures.append(now)
        if len(captures) == 1:
            measure.requests.put_nowait(request)
        else:
            measure.closed.set()
        return Capture(1, 1, 1, b"jpeg")

    monkeypatch.setattr(pc_screen_worker, "monotonic", lambda: now)
    monkeypatch.setattr(f"{WORKER}.asyncio.sleep", sleep)
    monkeypatch.setattr(f"{WORKER}.asyncio.to_thread", capture_in_thread)
    await measure.send_frames(lambda _request, _previous: Capture(0, 1, 1, b""), lambda: 40_000_000)
    assert captures == [100.0, 100.125]


@pytest.mark.parametrize("keep_requesting", [False, True], ids=["sem-pedidos", "tempo-maximo"])
async def test_worker_closes_when_the_screen_deadline_expires(
    monkeypatch: pytest.MonkeyPatch, keep_requesting: bool
) -> None:
    loop = asyncio.get_running_loop()
    now = loop.time()
    monkeypatch.setattr(loop, "time", lambda: now)
    monkeypatch.setattr(pc_screen_worker, "monotonic", lambda: now)
    offer = Offer("oferta", "bilhete-de-teste", 10, SCREEN_MAX_LIFETIME_SECONDS)
    measure, channel = session("192.168.1.6")
    measure.deadline = now + offer.lifetime
    peer_closed = asyncio.Event()
    viewing_started = asyncio.Event()

    async def close_peer() -> None:
        peer_closed.set()

    async def answer(_sdp: str) -> str:
        return "resposta"

    @asynccontextmanager
    async def viewing() -> AsyncIterator[None]:
        viewing_started.set()
        yield

    monkeypatch.setattr(measure.peer, "close", close_peer, raising=False)
    monkeypatch.setattr(measure, "answer", answer)

    async def capture_in_thread(_capture: Any, _request: FrameRequest, _previous: Any) -> Capture:
        return Capture(1, 1, 1, b"jpeg")

    monkeypatch.setattr(f"{WORKER}.asyncio.to_thread", capture_in_thread)
    monkeypatch.setattr(pc_screen_worker, "private_bytes", lambda: 0)
    channel.message(k="auth", token=offer.token)
    replies: list[dict[str, str]] = []
    task = asyncio.create_task(
        measure.run(offer, asyncio.Event(), replies.append, viewing, Probes())
    )
    try:
        await viewing_started.wait()
        if keep_requesting:
            # Mantém o fluxo ativo até o limite, inclusive com pedido pendente nesse instante.
            for _ in range((offer.lifetime - 1) // (FRAME_TIMEOUT - 1)):
                now += FRAME_TIMEOUT - 1
                channel.message(k="s.get")
                await asyncio.sleep(0)
            assert not task.done()
            assert len(channel.sent) > 1
            now = measure.deadline
            channel.message(k="s.get")
        else:
            now += REQUEST_IDLE_TIMEOUT
        for _ in range(10):
            await asyncio.sleep(0)
        assert task.done()
        await task
        assert peer_closed.is_set()
        # Prazo vencido é fim normal: só a resposta SDP vai ao pai, sem diagnóstico de erro.
        assert [list(reply) for reply in replies] == [["sdp"]]
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


@asynccontextmanager
async def running_session(
    monkeypatch: pytest.MonkeyPatch, capture_in_thread: Callable[..., Any]
) -> AsyncIterator[SimpleNamespace]:
    """Uma sessão autorizada, à espera de pedidos, com o relógio na mão do teste (`advance`)."""
    loop = asyncio.get_running_loop()
    now = loop.time()
    monkeypatch.setattr(loop, "time", lambda: now)
    monkeypatch.setattr(pc_screen_worker, "monotonic", lambda: now)
    monkeypatch.setattr(f"{WORKER}.asyncio.to_thread", capture_in_thread)
    monkeypatch.setattr(pc_screen_worker, "private_bytes", lambda: 0)
    offer = Offer("oferta", "bilhete-de-teste", 10, SCREEN_MAX_LIFETIME_SECONDS)
    measure, channel = session("192.168.1.6")
    measure.deadline = now + offer.lifetime

    async def close_peer() -> None:
        pass

    async def answer(_sdp: str) -> str:
        return "resposta"

    async def advance(seconds: float) -> None:
        nonlocal now
        now += seconds
        for _ in range(20):
            await asyncio.sleep(0)

    monkeypatch.setattr(measure.peer, "close", close_peer, raising=False)
    monkeypatch.setattr(measure, "answer", answer)
    channel.message(k="auth", token=offer.token)
    pipe_closed = asyncio.Event()
    replies: list[dict[str, str]] = []
    task = asyncio.create_task(
        measure.run(offer, pipe_closed, replies.append, nullcontext, Probes())
    )
    try:
        await advance(0)
        yield SimpleNamespace(
            advance=advance, channel=channel, pipe_closed=pipe_closed, replies=replies, task=task
        )
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def quick_capture(_capture: Any, _request: FrameRequest, _previous: Any) -> Capture:
    return Capture(1, 1, 1, b"jpeg")


async def test_a_pause_of_30_seconds_keeps_the_session_and_the_next_request_is_answered(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A página escondida para de pedir quadros por até 30 s e volta sem abrir outra sessão.
    async with running_session(monkeypatch, quick_capture) as running:
        for frames in (1, 2):
            await running.advance(30)
            assert not running.task.done()
            running.channel.message(k="s.get")
            await running.advance(0)
            assert sum(isinstance(item, bytes) for item in running.channel.sent) == frames


async def test_41_seconds_without_a_request_end_the_session(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with running_session(monkeypatch, quick_capture) as running:
        await running.advance(39)
        assert not running.task.done()
        await running.advance(2)
        assert running.task.done()
        await running.task
        # Fim normal: só a resposta SDP vai ao pai, sem diagnóstico de erro.
        assert [list(reply) for reply in running.replies] == [["sdp"]]


@pytest.mark.parametrize("stuck", ["captura", "envio"])
async def test_a_stuck_capture_or_send_still_ends_the_session_at_10_seconds(
    monkeypatch: pytest.MonkeyPatch, stuck: str
) -> None:
    started = asyncio.Event()

    async def capture(_capture: Any, _request: FrameRequest, _previous: Any) -> Capture:
        started.set()
        if stuck == "captura":
            await asyncio.Event().wait()
        running.channel.held = True
        return Capture(1, 1, 1, b"jpeg")

    async with running_session(monkeypatch, capture) as running:
        # O prazo conta do pedido, não do começo da espera por ele.
        await running.advance(30)
        running.channel.message(k="s.get")
        await running.advance(0)
        assert started.is_set()
        await running.advance(9)
        assert not running.task.done()
        await running.advance(1)
        assert running.task.done()
        await running.task


async def test_a_session_waiting_for_a_request_ends_at_once_when_the_agent_closes_the_pipe(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # O agente tem uma sessão de tela por vez: a oferta nova encerra a anterior e espera ela sair.
    async with running_session(monkeypatch, quick_capture) as running:
        await running.advance(FRAME_TIMEOUT + 1)
        assert not running.task.done()
        running.pipe_closed.set()
        await running.advance(0)
        assert running.task.done()
        await running.task
