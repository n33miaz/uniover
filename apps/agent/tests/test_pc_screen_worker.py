"""Cobre o caminho de captura sem abrir o desktop ou uma conexão de rede."""

import asyncio
import ctypes
import json
import sys
import threading
import time
from collections import deque
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager, nullcontext
from io import BytesIO
from types import SimpleNamespace
from typing import Any

import pytest
from PIL import Image

from uniover_agent.adapters import pc_screen_worker, pc_screen_worker_pipe
from uniover_agent.adapters.pc_direct_aiortc import aiortc_installed
from uniover_agent.adapters.pc_screen_monitors import Monitor, list_monitors
from uniover_agent.adapters.pc_screen_presence import STOP_OWNER
from uniover_agent.adapters.pc_screen_worker import (
    CHUNK_BYTES,
    FRAME_HEADER,
    FRAME_MAGIC,
    FRAME_TIMEOUT,
    REQUEST_IDLE_TIMEOUT,
    Capture,
    FrameRequest,
    Offer,
    Probes,
    ScreenSession,
    capture_frame,
    encode_frame,
)
from uniover_agent.contracts.pc_screen_mon_v1 import PcScreenMonV1Message
from uniover_agent.core.pc.absolute import MAX_MONITOR_ID, layout_print
from uniover_agent.ports.pc_direct import SCREEN_MAX_LIFETIME_SECONDS

from .test_pc_screen_worker_loopback import (
    TEST_TOKEN,
    WAIT,
    assert_no_pending_tasks,
    client_for_loopback,
    loopback_only,
)

__all__ = ["loopback_only"]

WORKER = "uniover_agent.adapters.pc_screen_worker"


class Channel:
    def __init__(self) -> None:
        self.label = "screen"
        self.ordered = True
        self.maxRetransmits = None
        self.maxPacketLifeTime = None
        self.bufferedAmount = 0
        self.readyState = "open"
        self.handlers: dict[str, Any] = {}
        self.sent: list[str | bytes] = []
        self.complete = asyncio.Event()
        self.message_sent = asyncio.Event()
        self.frame_sent = asyncio.Event()
        # Com `held`, o que é enviado espera na fila, como no `aiortc` com a rede lenta.
        self.held = False
        self.id = 1
        self.bufferedAmountLowThreshold = 0
        self.transport: Any = SimpleNamespace(
            _data_channel_queue=deque(),
            _outbound_queue=deque(),
            _sent_queue=deque(),
            _remote_partial_reliability=True,
            _update_advanced_peer_ack_point=lambda: None,
        )

    def on(self, event: str, handler: Any) -> None:
        self.handlers[event] = handler

    def _addBufferedAmount(self, amount: int) -> None:  # noqa: N802 - nome do aiortc
        self.bufferedAmount += amount

    def release(self) -> None:
        """A rede volta a andar: entrega tudo o que ainda está na fila."""
        self.held = False
        queue = self.transport._data_channel_queue
        while queue:
            _channel, protocol, data = queue.popleft()
            self._addBufferedAmount(-len(data))
            self.send(data.decode() if protocol == 51 else data)
        self.handlers["bufferedamountlow"]()

    def send(self, payload: str | bytes) -> None:
        if self.held:
            protocol, data = (51, payload.encode()) if isinstance(payload, str) else (53, payload)
            self._addBufferedAmount(len(data))
            self.transport._data_channel_queue.append((self, protocol, data))
            return
        self.sent.append(payload)
        self.message_sent.set()
        if isinstance(payload, bytes):
            self.frame_sent.set()
        if len(self.sent) == 4:
            self.complete.set()

    def close(self) -> None:
        if "close" in self.handlers:
            self.handlers["close"]()

    def message(self, **payload: Any) -> None:
        self.handlers["message"](json.dumps(payload))


def session(address: str, extra_ranges: tuple[str, ...] = ()) -> tuple[ScreenSession, Channel]:
    connection = SimpleNamespace(_nominated={1: SimpleNamespace(remote_addr=(address, 1234))})
    measure = ScreenSession(Offer("oferta", "bilhete-de-teste", 10, 60, extra_ranges))
    measure.peer = SimpleNamespace(
        connectionState="connected",
        sctp=SimpleNamespace(
            transport=SimpleNamespace(transport=SimpleNamespace(_connection=connection))
        ),
    )
    channel = Channel()
    measure.adopt(channel)
    return measure, channel


async def test_auth_then_frame_with_marker_and_metrics() -> None:
    measure, channel = session("192.168.1.6")
    captured: list[FrameRequest] = []

    def capture(request: FrameRequest, _previous: int | None) -> Capture:
        captured.append(request)
        return Capture(7, 1280, 720, b"x" * (CHUNK_BYTES + 1))

    probes = Probes(monitors=lambda: [PRIMARY])
    task = asyncio.create_task(measure.stream(capture, lambda: 40_000_000, nullcontext, probes))
    try:
        channel.message(k="s.get", marker=1)
        await asyncio.sleep(0)
        assert channel.sent == []
        assert captured == []

        channel.message(k="auth", token="bilhete-de-teste")
        channel.message(k="s.get", width=1280, fps=8, marker=42, reset=True)
        await asyncio.wait_for(channel.complete.wait(), timeout=1)
        monitor, stats, first, second = channel.sent
        assert PcScreenMonV1Message.model_validate_json(monitor).layout is not None
        assert json.loads(monitor)["layout"] == layout_print([PRIMARY])
        assert json.loads(stats)["bytes"] == FRAME_HEADER.size + CHUNK_BYTES + 1
        assert json.loads(stats)["privateMB"] == 40
        assert isinstance(first, bytes) and isinstance(second, bytes)
        assert len(first) == CHUNK_BYTES
        assert FRAME_HEADER.size == 16
        magic, _version, _flags, width, height, sequence, size = FRAME_HEADER.unpack(
            first[: FRAME_HEADER.size]
        )
        assert (magic, width, height, sequence, size) == (
            FRAME_MAGIC,
            1280,
            720,
            1,
            CHUNK_BYTES + 1,
        )
        assert (first + second)[FRAME_HEADER.size :] == b"x" * (CHUNK_BYTES + 1)
        assert captured == [FrameRequest(1280, 8, 42, True)]
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def test_rejects_non_lan_expired_and_wrong_token() -> None:
    for address, token, expired in (
        ("8.8.8.8", "bilhete-de-teste", False),
        ("192.168.1.6", "outro-bilhete", False),
        ("192.168.1.6", "bilhete-de-teste", True),
    ):
        measure, channel = session(address)
        if expired:
            measure.auth_deadline -= 2 * FRAME_TIMEOUT
        channel.message(k="auth", token=token)
        assert measure.closed.is_set()
        assert not measure.authorized
        assert channel.sent == []


@pytest.mark.parametrize("address", ["100.64.0.5", "100.100.1.1", "100.127.255.254"])
async def test_a_screen_peer_from_the_vpn_range_is_closed_before_any_frame(address: str) -> None:
    # A tela é só da rede de casa: a faixa CGNAT (a do Tailscale, por exemplo) não conta, mesmo
    # com o bilhete certo. A tela também depende do controle direto aberto no mesmo aparelho,
    # que é só da rede de casa.
    measure, channel = session(address)
    channel.message(k="auth", token="bilhete-de-teste")
    assert measure.closed.is_set()
    assert not measure.authorized
    assert channel.sent == []


@pytest.mark.parametrize("address", ["100.64.0.5", "100.100.1.1", "100.127.255.254"])
async def test_a_screen_peer_from_the_configured_vpn_range_is_accepted(address: str) -> None:
    # Com a faixa extra configurada (e só assim), o par da VPN passa na checagem de endereço.
    measure, channel = session(address, ("100.64.0.0/10",))
    channel.message(k="auth", token="bilhete-de-teste")
    assert measure.authorized
    assert not measure.closed.is_set()


async def test_a_screen_peer_outside_the_configured_range_is_still_closed() -> None:
    measure, channel = session("100.128.0.1", ("100.64.0.0/10",))
    channel.message(k="auth", token="bilhete-de-teste")
    assert measure.closed.is_set()
    assert not measure.authorized


async def test_a_public_range_in_the_offer_does_not_widen_the_check() -> None:
    # Defesa em profundidade: o worker revalida; uma faixa pública na mensagem não abre nada.
    measure, channel = session("8.8.8.8", ("8.8.8.0/24",))
    channel.message(k="auth", token="bilhete-de-teste")
    assert measure.closed.is_set()
    assert not measure.authorized


def test_offer_parse_reads_the_extra_ranges() -> None:
    line = json.dumps(
        {
            "sdp": "oferta",
            "token": "bilhete",
            "tokenTtlSeconds": 10,
            "maxLifetimeSeconds": 60,
            "extraRanges": ["100.64.0.0/10", "fd00::/8"],
        }
    ).encode("ascii")
    assert Offer.parse(line).extra_ranges == ("100.64.0.0/10", "fd00::/8")


def test_offer_parse_without_extra_ranges_defaults_to_empty() -> None:
    line = json.dumps(
        {"sdp": "oferta", "token": "bilhete", "tokenTtlSeconds": 10, "maxLifetimeSeconds": 60}
    ).encode("ascii")
    assert Offer.parse(line).extra_ranges == ()


@pytest.mark.parametrize("ranges", ["100.64.0.0/10", [123], {"a": 1}])
def test_offer_parse_refuses_a_malformed_extra_ranges_field(ranges: object) -> None:
    line = json.dumps(
        {
            "sdp": "oferta",
            "token": "bilhete",
            "tokenTtlSeconds": 10,
            "maxLifetimeSeconds": 60,
            "extraRanges": ranges,
        }
    ).encode("ascii")
    with pytest.raises(ValueError, match="Oferta inválida"):
        Offer.parse(line)


def test_jpeg_contains_all_marker_bits_at_requested_width() -> None:
    value = 0xB739
    with Image.new("RGB", (512, 288), "#887799") as image:
        shot = encode_frame(image, FrameRequest(128, 5, value, False))
    assert shot.jpeg is not None
    with Image.open(BytesIO(shot.jpeg)) as decoded:
        assert decoded.size == (128, 72)
        rgb = decoded.convert("RGB")
        decoded_value = 0
        for bit in range(16):
            pixel = rgb.getpixel((4 + 8 * bit, 4))
            assert isinstance(pixel, tuple)
            if pixel[0] > 128:
                decoded_value |= 1 << bit
        assert decoded_value == value


async def test_closing_parent_pipe_closes_peer() -> None:
    offer = Offer("oferta", "bilhete-de-teste", 10, 60)
    pipe_closed = asyncio.Event()
    peer_closed = asyncio.Event()

    async def close_peer() -> None:
        peer_closed.set()

    class Session(ScreenSession):
        async def answer(self, sdp: str) -> str:
            assert sdp == "oferta"
            self.peer = SimpleNamespace(close=close_peer)
            return "resposta"

    replies: list[dict[str, str]] = []

    def reply(data: dict[str, str]) -> None:
        replies.append(data)
        pipe_closed.set()

    await asyncio.wait_for(
        Session(offer).run(offer, pipe_closed, reply, nullcontext, Probes()), timeout=1
    )
    assert peer_closed.is_set()
    assert replies == [{"sdp": "resposta"}]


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


async def test_worker_reports_init_timeout_during_sdp_negotiation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """
    Quando o prazo da sessão vence durante a negociação do SDP,
    o worker deve reportar init_timeout.
    """
    loop = asyncio.get_running_loop()
    now = loop.time()
    monkeypatch.setattr(loop, "time", lambda: now)
    monkeypatch.setattr(pc_screen_worker, "monotonic", lambda: now)
    # Prazo curto: 1 segundo
    offer = Offer("oferta", "bilhete-de-teste", 10, 1)
    # Cria a sessão diretamente com o offer correto (o helper session() usa lifetime=60)
    connection = SimpleNamespace(_nominated={1: SimpleNamespace(remote_addr=("192.168.1.6", 1234))})
    measure = ScreenSession(offer)
    measure.peer = SimpleNamespace(
        connectionState="connected",
        sctp=SimpleNamespace(
            transport=SimpleNamespace(transport=SimpleNamespace(_connection=connection))
        ),
    )
    channel = Channel()
    measure.adopt(channel)
    peer_closed = asyncio.Event()
    answer_started = asyncio.Event()

    async def close_peer() -> None:
        peer_closed.set()

    # A resposta do SDP nunca retorna (bloqueia até o timeout do deadline).
    async def slow_answer(_sdp: str) -> str:
        answer_started.set()
        await asyncio.Event().wait()  # Bloqueia indefinidamente
        return "resposta"

    @asynccontextmanager
    async def viewing() -> AsyncIterator[None]:
        yield

    monkeypatch.setattr(measure.peer, "close", close_peer, raising=False)
    monkeypatch.setattr(measure, "answer", slow_answer)
    channel.message(k="auth", token=offer.token)
    replies: list[dict[str, str]] = []
    task = asyncio.create_task(
        measure.run(offer, asyncio.Event(), replies.append, viewing, Probes())
    )
    try:
        await answer_started.wait()
        # Avança o tempo virtual para além do deadline (1s)
        now = measure.deadline + 0.1
        # Cede controle para o loop processar o timeout
        for _ in range(10):
            await asyncio.sleep(0)
        assert task.done()
        await task
        assert peer_closed.is_set()
        # Deve reportar init_timeout, não ficar em silêncio (o que causaria init_failed no pai).
        assert len(replies) == 1
        assert replies[0]["code"] == "init_timeout"
        assert "Tempo limite" in replies[0]["error"]
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def test_worker_reports_sdp_syntax_error_diagnostic(monkeypatch: pytest.MonkeyPatch) -> None:
    offer = Offer("oferta-invalida", "bilhete-de-teste", 10, 60)
    measure, _ = session("192.168.1.6")
    replies: list[dict[str, str]] = []

    async def invalid_answer(_sdp: str) -> str:
        raise ValueError("SDP com sintaxe inválida")

    monkeypatch.setattr(measure, "answer", invalid_answer)
    monkeypatch.setattr(measure.peer, "close", lambda: asyncio.sleep(0), raising=False)

    await measure.run(offer, asyncio.Event(), replies.append, nullcontext, Probes())
    assert replies == [
        {"error": "Não foi possível aceitar a oferta da tela.", "code": "sdp_syntax"}
    ]


async def test_worker_reports_sdp_failed_diagnostic_on_generic_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    offer = Offer("oferta", "bilhete-de-teste", 10, 60)
    measure, _ = session("192.168.1.6")
    replies: list[dict[str, str]] = []

    async def failing_answer(_sdp: str) -> str:
        raise RuntimeError("falha genérica de conexão")

    monkeypatch.setattr(measure, "answer", failing_answer)
    monkeypatch.setattr(measure.peer, "close", lambda: asyncio.sleep(0), raising=False)

    await measure.run(offer, asyncio.Event(), replies.append, nullcontext, Probes())
    assert replies == [
        {"error": "Não foi possível aceitar a oferta da tela.", "code": "sdp_failed"}
    ]


async def test_worker_reports_capture_error_diagnostic_and_stops_on_fatal_exception(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    offer = Offer("oferta", "bilhete-de-teste", 10, 60)
    measure, channel = session("192.168.1.6")
    replies: list[dict[str, str]] = []

    async def answer(_sdp: str) -> str:
        return "resposta-sdp"

    monkeypatch.setattr(measure, "answer", answer)
    monkeypatch.setattr(measure.peer, "close", lambda: asyncio.sleep(0), raising=False)
    monkeypatch.setattr(pc_screen_worker, "private_bytes", lambda: 0)

    async def failing_capture(_capture: Any, _request: FrameRequest, _previous: Any) -> Capture:
        raise RuntimeError("falha fatal no subsistema de captura")

    monkeypatch.setattr(f"{WORKER}.asyncio.to_thread", failing_capture)
    channel.message(k="auth", token=offer.token)

    task = asyncio.create_task(
        measure.run(offer, asyncio.Event(), replies.append, nullcontext, Probes())
    )
    await asyncio.sleep(0.01)
    channel.message(k="s.get")

    with pytest.raises(RuntimeError, match="falha fatal no subsistema de captura"):
        await task

    assert replies[-1] == {
        "k": "error",
        "code": "capture_error",
        "error": "Falha no worker de tela.",
        "exception_type": "RuntimeError",
        "file": "test_pc_screen_worker.py",
        "line": str(failing_capture.__code__.co_firstlineno + 1),
    }
    assert "falha fatal no subsistema de captura" not in caplog.text
    assert measure.closed.is_set()


async def test_worker_reports_unavailable_tray_after_answer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    offer = Offer("oferta", "bilhete-de-teste", 10, 60)
    measure, channel = session("192.168.1.6")
    replies: list[dict[str, str]] = []

    async def answer(_sdp: str) -> str:
        return "resposta-sdp"

    @asynccontextmanager
    async def unavailable_indicator() -> AsyncIterator[None]:
        assert replies == [{"sdp": "resposta-sdp"}]
        raise RuntimeError("O ícone não confirmou a exibição da tela.")
        yield

    monkeypatch.setattr(measure, "answer", answer)
    monkeypatch.setattr(measure.peer, "close", lambda: asyncio.sleep(0), raising=False)
    channel.message(k="auth", token=offer.token)

    await measure.run(offer, asyncio.Event(), replies.append, unavailable_indicator, Probes())

    assert replies[0] == {"sdp": "resposta-sdp"}
    failure = replies[1]
    assert set(failure) == {"k", "code", "error", "exception_type", "file", "line"}
    assert failure["k"] == "error"
    assert failure["code"] == "tray_unavailable"
    assert failure["error"] == "Falha no worker de tela."
    assert failure["exception_type"] == "ScreenIndicatorError"
    assert failure["file"] == "pc_screen_worker.py"
    assert failure["line"].isdigit()
    assert "O ícone não confirmou a exibição da tela." not in json.dumps(failure)
    assert channel.sent == []


async def test_a_monitor_exception_after_the_first_frame_sends_no_other_frame(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pc_screen_worker, "STOP_INTERVAL", 0.01)
    offer = Offer("oferta", "bilhete-de-teste", 10, 60)
    measure, channel = session("192.168.1.6")
    replies: list[dict[str, str]] = []
    send = channel.send

    def track(payload: str | bytes) -> None:
        send(payload)
        if isinstance(payload, bytes):
            if measure.sequence == 1:
                channel.message(k="s.get")
            else:
                channel.close()

    async def answer(_sdp: str) -> str:
        return "resposta-sdp"

    def requested() -> str | None:
        if measure.sequence == 2:
            # O segundo quadro já está pronto. A drenagem e a falha ocorrem na mesma consulta.
            channel.bufferedAmount = 0
            measure.buffer_low.set()
            raise OSError("a consulta da bandeja falhou")
        return None

    def memory() -> int:
        if measure.sequence == 1:
            channel.bufferedAmount = 4 * CHUNK_BYTES
        return 0

    monkeypatch.setattr(measure, "answer", answer)
    monkeypatch.setattr(measure.peer, "close", lambda: asyncio.sleep(0), raising=False)
    monkeypatch.setattr(channel, "send", track)
    monkeypatch.setattr(pc_screen_worker, "private_bytes", memory)
    monkeypatch.setattr(pc_screen_worker, "capture_frame", lambda _r, _p: Capture(1, 10, 10, b"j"))
    channel.message(k="auth", token=offer.token)
    channel.message(k="s.get")
    async with asyncio.timeout(2):
        await measure.run(
            offer, asyncio.Event(), replies.append, lambda: nullcontext(requested), Probes()
        )

    assert sum(isinstance(item, bytes) for item in channel.sent) == 1
    answer_reply, failure = replies
    assert answer_reply == {"sdp": "resposta-sdp"}
    assert failure["code"] == "tray_unavailable"
    assert failure["exception_type"] == "OSError"
    assert measure.closed.is_set()


async def test_worker_closes_normally_when_the_channel_starts_closing_during_a_frame(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    offer = Offer("oferta", "bilhete-de-teste", 10, 60)
    measure, channel = session("192.168.1.6")
    replies: list[dict[str, str]] = []

    async def answer(_sdp: str) -> str:
        return "resposta-sdp"

    send = channel.send

    def send_first_chunk(payload: str | bytes) -> None:
        assert channel.readyState == "open"
        send(payload)
        if isinstance(payload, bytes):
            # O aiortc muda o estado antes de emitir o evento de fechamento.
            channel.readyState = "closing"

    async def capture(_capture: Any, _request: FrameRequest, _previous: Any) -> Capture:
        return Capture(7, 1280, 720, b"x" * (CHUNK_BYTES + 1))

    monkeypatch.setattr(measure, "answer", answer)
    monkeypatch.setattr(measure.peer, "close", lambda: asyncio.sleep(0), raising=False)
    monkeypatch.setattr(channel, "send", send_first_chunk)
    monkeypatch.setattr(pc_screen_worker, "private_bytes", lambda: 0)
    monkeypatch.setattr(f"{WORKER}.asyncio.to_thread", capture)
    channel.message(k="auth", token=offer.token)
    channel.message(k="s.get")

    async with asyncio.timeout(1):
        await measure.run(offer, asyncio.Event(), replies.append, nullcontext, Probes())

    assert replies == [{"sdp": "resposta-sdp"}]
    assert len([payload for payload in channel.sent if isinstance(payload, bytes)]) == 1
    assert measure.closed.is_set()


async def test_worker_main_reports_unclassified_exception_safely(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def fail_to_start(*_args: Any, **_kwargs: Any) -> None:
        raise RuntimeError("bilhete reservado")

    monkeypatch.setattr(pc_screen_worker, "Thread", fail_to_start)

    with pytest.raises(SystemExit) as exit_info:
        await pc_screen_worker.main()

    assert exit_info.value.code == 1
    captured = capsys.readouterr()
    assert json.loads(captured.out) == {
        "k": "error",
        "code": "unknown",
        "error": "Falha no worker de tela.",
        "exception_type": "RuntimeError",
        "file": "test_pc_screen_worker.py",
        "line": str(fail_to_start.__code__.co_firstlineno + 1),
    }
    assert captured.err == ""


async def test_worker_main_reports_invalid_offer_code(monkeypatch: pytest.MonkeyPatch) -> None:
    replies: list[dict[str, str]] = []

    def mock_print(payload: str, flush: bool = True) -> None:
        replies.append(json.loads(payload))

    class FakeThread:
        def __init__(self, target: Any, args: tuple[Any, ...], daemon: bool) -> None:
            loop, raw, _closed, _answer = args
            loop.call_soon(raw.set_result, b"nao-e-um-json")

        def start(self) -> None:
            pass

    monkeypatch.setattr(pc_screen_worker, "Thread", FakeThread)
    monkeypatch.setattr("builtins.print", mock_print)

    await pc_screen_worker.main()
    assert replies == [{"error": "Oferta inválida.", "code": "invalid_offer"}]


async def test_worker_main_reports_dpi_failure_code(monkeypatch: pytest.MonkeyPatch) -> None:
    replies: list[dict[str, str]] = []

    def mock_print(payload: str, flush: bool = True) -> None:
        replies.append(json.loads(payload))

    raw_payload = json.dumps(
        {
            "sdp": "sdp",
            "token": "token",
            "tokenTtlSeconds": 10,
            "maxLifetimeSeconds": 60,
        }
    ).encode("ascii")

    class FakeThread:
        def __init__(self, target: Any, args: tuple[Any, ...], daemon: bool) -> None:
            loop, raw, _closed, _answer = args
            loop.call_soon(raw.set_result, raw_payload)

        def start(self) -> None:
            pass

    user32_mock = SimpleNamespace(
        SetProcessDpiAwarenessContext=lambda _arg: False,
    )
    monkeypatch.setattr(pc_screen_worker, "Thread", FakeThread)
    monkeypatch.setattr(pc_screen_worker, "tray_alive", lambda: True)
    # `raising=False`: no Linux do CI o `ctypes` não tem `windll`.
    monkeypatch.setattr(ctypes, "windll", SimpleNamespace(user32=user32_mock), raising=False)
    monkeypatch.setattr("builtins.print", mock_print)

    await pc_screen_worker.main()
    assert replies == [
        {
            "error": "Não foi possível habilitar as coordenadas físicas da tela.",
            "code": "dpi_failed",
        }
    ]


async def test_pipe_ignores_bytes_after_the_offer_until_eof(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    loop = asyncio.get_running_loop()
    offer: asyncio.Future[bytes] = loop.create_future()
    closed = asyncio.Event()
    chunks = iter([b'{"sdp":', b'"oferta"}\nresto', b"mais bytes", b""])
    reads: list[bytes] = []

    def read(_fd: int, _size: int) -> bytes:
        chunk = next(chunks)
        reads.append(chunk)
        return chunk

    monkeypatch.setattr(
        pc_screen_worker_pipe, "sys", SimpleNamespace(stdin=SimpleNamespace(fileno=lambda: 0))
    )
    monkeypatch.setattr(pc_screen_worker_pipe, "os", SimpleNamespace(read=read))
    pc_screen_worker_pipe._read_pipe(loop, offer, closed)

    assert await offer == b'{"sdp":"oferta"}'
    assert reads[-2:] == [b"mais bytes", b""]
    assert closed.is_set()


def test_same_crop_skips_the_jpeg_but_not_a_marked_or_reset_request() -> None:
    with Image.new("RGB", (256, 144), "#336699") as image:
        first = encode_frame(image, FrameRequest(128, 5, 0, False))
        same = encode_frame(image, FrameRequest(128, 5, 0, False), first.crc)
        reset = encode_frame(image, FrameRequest(128, 5, 0, True), first.crc)
        marked = encode_frame(image, FrameRequest(128, 5, 3, False), first.crc)
        other = encode_frame(image, FrameRequest(64, 5, 0, False), first.crc)
    assert first.jpeg is not None
    assert (same.jpeg, same.crc) == (None, first.crc)
    assert reset.jpeg is not None and marked.jpeg is not None
    assert marked.crc == first.crc
    assert other.jpeg is not None


async def test_unchanged_screen_answers_s_same_and_cursor_is_throttled() -> None:
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    measure.ready.set()
    positions = iter([(1, 2), (1, 2), (3, 4)])
    calls = 0

    def capture(_request: FrameRequest, previous: int | None) -> Capture:
        nonlocal calls
        calls += 1
        return Capture(9, 10, 10, None if previous == 9 else b"jpeg")

    def cursor() -> tuple[int, int] | None:
        return next(positions, (3, 4))

    probes = Probes(monitors=lambda: [Monitor(0, 0, 0, 1920, 1080, True)], cursor=cursor)
    task = asyncio.create_task(measure.stream(capture, lambda: 0, nullcontext, probes))
    try:
        channel.message(k="s.get")
        await asyncio.sleep(0.2)
        channel.message(k="s.get")
        await asyncio.sleep(0.3)
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    texts = [json.loads(item) for item in channel.sent if isinstance(item, str)]
    assert texts[0] == {
        "k": "s.mon",
        "monitors": [{"id": 0, "width": 1920, "height": 1080, "primary": True, "x": 0, "y": 0}],
        "layout": layout_print([PRIMARY]),
    }
    assert {"k": "s.same", "crc": 9} in texts
    cursors = [item for item in texts if item["k"] == "s.cur"]
    assert [(item["x"], item["y"]) for item in cursors] == [(1, 2), (3, 4)]
    assert sum(isinstance(item, bytes) for item in channel.sent) == 1


async def test_locked_screen_is_reported_while_idle_and_ends_the_session() -> None:
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    measure.ready.set()
    states = iter(["ok", "elevated", "elevated", "locked"])
    probes = Probes(state=lambda: next(states, "locked"))
    task = asyncio.create_task(
        measure.stream(lambda _r, _p: Capture(0, 1, 1, b""), lambda: 0, nullcontext, probes)
    )
    try:
        await asyncio.wait_for(measure.closed.wait(), timeout=2)
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    reported = [json.loads(item)["state"] for item in channel.sent if "state" in str(item)]
    assert reported == ["elevated", "locked"]


def stuck_read(release: threading.Event, calls: list[int]) -> Callable[[], str]:
    """Uma leitura do estado presa na tranca do ajudante."""

    def read() -> str:
        calls.append(1)
        release.wait(2)
        return "elevated"

    return read


async def test_a_slow_state_read_does_not_hold_the_screen_loop() -> None:
    measure, channel = session("192.168.1.6")
    release = threading.Event()
    calls: list[int] = []
    started = time.monotonic()
    task = asyncio.create_task(measure.watch_state(stuck_read(release, calls)))
    try:
        await asyncio.sleep(0.6)
        assert time.monotonic() - started < 1.5
        assert len(calls) == 1
        measure.closed.set()
        release.set()
        await asyncio.wait_for(task, timeout=1)
    finally:
        release.set()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    assert channel.sent == []


def test_closing_the_session_does_not_wait_for_a_stuck_state_read() -> None:
    release = threading.Event()
    calls: list[int] = []
    measure, channel = session("192.168.1.6")

    async def close_while_reading() -> None:
        task = asyncio.create_task(measure.watch_state(stuck_read(release, calls)))
        await eventually(lambda: bool(calls))
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    started = time.monotonic()
    try:
        asyncio.run(close_while_reading())
        assert time.monotonic() - started < 1.5
    finally:
        release.set()
    assert channel.sent == []


async def test_a_deeply_nested_unlock_line_is_refused_and_the_pipe_stays_open(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    loop = asyncio.get_running_loop()
    offer: asyncio.Future[bytes] = loop.create_future()
    nested = b"[" * 1_000_000
    valid = b'{"k":"unlock.codes","id":2}'
    reads = iter([b"{}\n", nested + b"\n" + valid + b"\n", b""])
    monkeypatch.setattr(
        pc_screen_worker_pipe, "sys", SimpleNamespace(stdin=SimpleNamespace(fileno=lambda: 0))
    )
    monkeypatch.setattr(pc_screen_worker_pipe, "os", SimpleNamespace(read=lambda *_: next(reads)))
    replies: list[dict[str, Any]] = []
    caplog.set_level("DEBUG")

    pc_screen_worker_pipe._read_pipe(
        loop,
        offer,
        asyncio.Event(),
        lambda line: pc_screen_worker_pipe.answer_unlock(line, replies.append, lambda: None),
    )

    assert replies == [{"k": "unlock.codes", "id": 2, "values": []}]
    assert "[[[[" not in caplog.text


def test_same_pixels_with_swapped_dimensions_are_not_the_same_frame() -> None:
    data = bytes(range(256)) * 576
    with (
        Image.frombytes("RGB", (192, 256), data) as tall,
        Image.frombytes("RGB", (256, 192), data) as wide,
    ):
        first = encode_frame(tall, FrameRequest(1920, 5, 0, False))
        second = encode_frame(wide, FrameRequest(1920, 5, 0, False), first.crc)
    assert second.jpeg is not None
    assert second.crc != first.crc


async def test_frame_after_a_marked_one_is_never_answered_with_s_same() -> None:
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    measure.ready.set()
    bases: list[int | None] = []

    def capture(request: FrameRequest, previous: int | None) -> Capture:
        bases.append(previous)
        return Capture(7, 10, 10, None if previous == 7 and not request.marker else b"jpeg")

    task = asyncio.create_task(measure.stream(capture, lambda: 0, nullcontext))
    try:
        for marker in (0, 5, 0, 0):
            channel.message(k="s.get", fps=10, marker=marker)
            await asyncio.sleep(0.25)
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    texts = [json.loads(item) for item in channel.sent if isinstance(item, str)]
    assert bases == [None, 7, None, 7]
    assert [item for item in texts if item["k"] == "s.same"] == [{"k": "s.same", "crc": 7}]


async def test_capture_lock_waits_for_the_notice_being_drained() -> None:
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    measure.ready.set()
    channel.bufferedAmount = 1
    release = asyncio.Event()

    async def hold(_threshold: int) -> None:
        await release.wait()

    measure.wait_buffer = hold  # type: ignore[method-assign,assignment]
    notice = asyncio.create_task(measure.report_state("locked"))
    await asyncio.sleep(0.05)
    second = asyncio.create_task(measure.report_state("locked"))
    await asyncio.sleep(0.05)
    assert not notice.done() and not second.done()
    release.set()
    await asyncio.wait_for(asyncio.gather(notice, second), timeout=2)
    assert measure.closed.is_set()


async def eventually(ready: Callable[[], bool]) -> None:
    async with asyncio.timeout(2):
        while not ready():  # noqa: ASYNC110 - as filas do canal não avisam que mudaram
            await asyncio.sleep(0.005)


async def waiting_frame(
    monkeypatch: pytest.MonkeyPatch, viewing: Any, probes: Probes | None = None
) -> tuple[ScreenSession, Channel, asyncio.Task[None]]:
    """Uma sessão com um quadro inteiro ainda na fila de envio do canal."""
    monkeypatch.setattr(pc_screen_worker, "STOP_INTERVAL", 0.01)
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    measure.ready.set()
    channel.held = True

    def capture(_request: FrameRequest, _previous: int | None) -> Capture:
        return Capture(1, 128, 72, b"x" * (2 * CHUNK_BYTES))

    task = asyncio.create_task(measure.stream(capture, lambda: 0, viewing, probes))
    channel.message(k="s.get")
    # O cabeçalho empurra o fim da foto para um terceiro pedaço.
    await eventually(lambda: len(channel.transport._data_channel_queue) == 3)
    return measure, channel, task


async def test_an_owner_stop_drops_the_frames_still_waiting_to_be_sent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stop: list[str | None] = [None]
    measure, channel, task = await waiting_frame(monkeypatch, lambda: nullcontext(lambda: stop[0]))

    stop[0] = STOP_OWNER
    await eventually(lambda: measure.state == "stopped")
    channel.release()
    await asyncio.wait_for(task, timeout=2)

    assert channel.sent == [json.dumps({"k": "s.state", "state": "stopped"})]
    assert channel.bufferedAmount == 0
    assert measure.stop_delivered is True
    assert measure.closed.is_set()


async def test_a_lock_still_delivers_the_frames_captured_before_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    state = ["ok"]
    measure, channel, task = await waiting_frame(
        monkeypatch, nullcontext, Probes(state=lambda: state[0])
    )
    try:
        state[0] = "locked"
        await eventually(lambda: measure.state == "locked")
        channel.release()
        await asyncio.wait_for(measure.closed.wait(), timeout=2)
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    assert [type(item) for item in channel.sent] == [bytes, bytes, bytes, str]
    assert channel.sent[-1] == json.dumps({"k": "s.state", "state": "locked"})


@pytest.mark.parametrize("cause", ["changed-layout", "peer-cannot-skip"])
async def test_an_owner_stop_closes_at_once_when_waiting_frames_cannot_be_dropped(
    monkeypatch: pytest.MonkeyPatch, cause: str
) -> None:
    """Sem como descartar o quadro, o canal fecha sem o aviso, que fica para a renovação."""
    stop: list[str | None] = [None]
    measure, channel, task = await waiting_frame(monkeypatch, lambda: nullcontext(lambda: stop[0]))
    if cause == "changed-layout":
        channel.transport = SimpleNamespace()
    else:
        channel.transport._remote_partial_reliability = False
        channel.transport._sent_queue.append(SimpleNamespace(stream_id=1, protocol=53))

    stop[0] = STOP_OWNER
    await asyncio.wait_for(task, timeout=0.9)

    assert channel.sent == []
    assert measure.closed.is_set()
    assert measure.stop_delivered is False


@pytest.mark.skipif(not aiortc_installed(), reason="aiortc não está instalado")
@pytest.mark.usefixtures("loopback_only")
async def test_an_owner_stop_ends_a_frame_already_in_flight_on_a_real_channel(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Com o `aiortc` real e a rede perdendo a foto: depois da parada nenhum pedaço sai, nem por
    retransmissão, e o aviso ainda chega."""
    jpeg = b"x" * (3 * CHUNK_BYTES)
    monkeypatch.setattr(pc_screen_worker, "capture_frame", lambda _r, _p: Capture(1, 9, 9, jpeg))
    monkeypatch.setattr(pc_screen_worker, "private_bytes", lambda: 0)
    stop: list[str | None] = [None]
    frame_packets = 0
    client = await client_for_loopback()
    run: asyncio.Task[None] | None = None
    try:
        offer = Offer(await client.offer(), TEST_TOKEN, 30, 60)
        measure = ScreenSession(offer)
        replies: asyncio.Queue[dict[str, str]] = asyncio.Queue()
        viewing: Any = lambda: nullcontext(lambda: stop[0])  # noqa: E731
        run = asyncio.create_task(
            measure.run(offer, asyncio.Event(), replies.put_nowait, viewing, Probes())
        )
        await client.accept((await asyncio.wait_for(replies.get(), WAIT))["sdp"])
        await asyncio.wait_for(client.opened.wait(), WAIT)
        sctp = measure.peer.sctp
        send_chunk = sctp._send_chunk

        async def lose_frames(chunk: Any, *args: Any) -> None:
            nonlocal frame_packets
            if getattr(chunk, "protocol", None) == 53:
                frame_packets += 1
                return
            await send_chunk(chunk, *args)

        monkeypatch.setattr(sctp, "_send_chunk", lose_frames)
        client.send_json({"k": "auth", "token": TEST_TOKEN})
        client.send_json({"k": "s.get"})
        # Parte da foto já saiu, parte espera a vez no SCTP e o resto espera no canal.
        await eventually(lambda: bool(sctp._outbound_queue and sctp._data_channel_queue))
        assert sctp._sent_queue

        before = frame_packets
        stop[0] = STOP_OWNER
        assert await client.next_json() == {"k": "s.state", "state": "stopped"}
        await asyncio.wait_for(run, WAIT)

        assert frame_packets == before
        assert client.binary_chunks.empty()
        assert measure.stop_delivered is True
    finally:
        if run is not None:
            run.cancel()
            await asyncio.gather(run, return_exceptions=True)
        await client.close()
    await assert_no_pending_tasks()


PRIMARY = Monitor(0, 0, 0, 1920, 1080, True)
LEFT = Monitor(1, -1280, -200, 1280, 1024, False)
RIGHT = Monitor(2, 1920, 0, 1920, 1080, False)


def test_announce_monitors_includes_virtual_desktop_origin_coordinates() -> None:
    measure, channel = session("192.168.1.6")
    measure.monitors = [PRIMARY, RIGHT]
    measure.announce_monitors()
    assert len(channel.sent) == 1
    assert json.loads(channel.sent[0]) == {
        "k": "s.mon",
        "monitors": [
            {"id": 0, "width": 1920, "height": 1080, "primary": True, "x": 0, "y": 0},
            {"id": 2, "width": 1920, "height": 1080, "primary": False, "x": 1920, "y": 0},
        ],
        "layout": layout_print([PRIMARY, RIGHT]),
    }


def test_frame_request_monitor_is_optional_and_validated() -> None:
    assert FrameRequest.parse({"k": "s.get"}).monitor is None
    assert FrameRequest.parse({"k": "s.get", "monitor": 3}).monitor == 3
    assert FrameRequest.parse({"k": "s.get", "monitor": 0}).monitor == 0
    assert FrameRequest.parse({"k": "s.get", "monitor": 2**31 - 1}).monitor == 2**31 - 1
    bad_values: list[Any] = [None, True, -1, 1.5, "1", 2**31, [], {}]
    for bad in bad_values:
        with pytest.raises(ValueError):
            FrameRequest.parse({"k": "s.get", "monitor": bad})


def test_frame_request_defaults_and_whole_floats_follow_the_schema() -> None:
    request = FrameRequest.parse({"k": "s.get"})
    assert (request.width, request.fps, request.marker, request.reset) == (1280, 5, 0, False)
    request = FrameRequest.parse({"k": "s.get", "width": 640.0, "fps": 10, "monitor": 1.0})
    assert (request.width, request.fps, request.monitor) == (640, 10, 1)


@pytest.mark.parametrize(
    "message",
    [
        {"k": "s.get", "extra": 1},
        {"k": "s.get", "monitor": 0, "unknown": None},
        {"k": "s.mon"},
        {"width": 1280},
        {},
        {"k": "s.get", "width": 127},
        {"k": "s.get", "width": 1921},
        {"k": "s.get", "fps": 0},
        {"k": "s.get", "fps": 11},
        {"k": "s.get", "marker": 65536},
        {"k": "s.get", "marker": -1},
        {"k": "s.get", "reset": 1},
        {"k": "s.get", "reset": None},
        {"k": "s.get", "width": True},
    ],
)
def test_frame_request_refuses_what_the_schema_refuses(message: dict[str, Any]) -> None:
    with pytest.raises(ValueError):
        FrameRequest.parse(message)


def test_frame_request_error_does_not_echo_the_payload() -> None:
    with pytest.raises(ValueError) as caught:
        FrameRequest.parse({"k": "s.get", "monitor": None, "segredo": "valor-sigiloso"})
    text = f"{caught.value!s} {caught.value!r}"
    assert "valor-sigiloso" not in text and "segredo" not in text
    assert caught.value.__cause__ is None and caught.value.__suppress_context__


def test_unknown_key_or_null_monitor_from_the_channel_is_rejected_and_counted() -> None:
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    channel.message(k="s.get", monitor=None)
    channel.message(k="s.get", extra=True)
    assert measure.requests.empty()
    assert measure.invalid == 2
    channel.message(k="s.get", monitor=1)
    assert measure.requests.get_nowait().monitor == 1


def test_announce_monitors_never_sends_an_empty_list() -> None:
    measure, channel = session("192.168.1.6")
    measure.announce_monitors()
    assert channel.sent == []


def test_announced_monitors_match_the_contract_model() -> None:
    measure, channel = session("192.168.1.6")
    measure.monitors = [LEFT, PRIMARY, RIGHT]
    measure.announce_monitors()
    message = PcScreenMonV1Message.model_validate_json(channel.sent[0])
    assert [item.id for item in message.monitors] == [1, 0, 2]
    assert message.layout is not None


async def test_session_without_monitors_announces_nothing_and_still_serves_frames() -> None:
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    measure.ready.set()

    def capture(_request: FrameRequest, _previous: int | None) -> Capture:
        return Capture(1, 10, 10, b"jpeg")

    task = asyncio.create_task(
        measure.stream(capture, lambda: 0, nullcontext, Probes(monitors=lambda: []))
    )
    try:
        channel.message(k="s.get")
        async with asyncio.timeout(5):
            await channel.frame_sent.wait()
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    assert [m for m in channel.sent if isinstance(m, str)] == []


async def test_initial_oserror_and_empty_list_retry_until_the_monitors_appear(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pc_screen_worker, "MONITOR_RETRY_INTERVAL", 0.001)
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    measure.ready.set()
    calls = 0

    def read() -> list[Monitor]:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise OSError("transient")
        return [] if calls == 2 else [PRIMARY]

    task = asyncio.create_task(
        measure.stream(lambda *_: Capture(1, 10, 10, b"j"), lambda: 0, nullcontext, Probes(read))
    )
    try:
        async with asyncio.timeout(5):
            await channel.message_sent.wait()
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    assert calls >= 3
    assert json.loads(channel.sent[0])["k"] == "s.mon"
    assert measure.monitors == [PRIMARY]


def test_announced_monitors_are_capped_at_16_keeping_the_primary() -> None:
    measure, channel = session("192.168.1.6")
    measure.monitors = [Monitor(i, i * 10, 0, 10, 10, i == 20) for i in range(21)]
    measure.announce_monitors()
    message = PcScreenMonV1Message.model_validate_json(channel.sent[0])
    ids = [item.id for item in message.monitors]
    assert len(ids) == 16 and 20 in ids and ids[:15] == list(range(15))


async def test_empty_layout_reading_keeps_the_announced_monitors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    measure.ready.set()
    layout = [PRIMARY]
    rejected = asyncio.Event()

    def capture(request: FrameRequest, _previous: int | None) -> Capture:
        return Capture(1, 10, 10, b"jpeg")

    original_reject = measure.reject_request

    def reject() -> None:
        original_reject()
        rejected.set()

    monkeypatch.setattr(measure, "reject_request", reject)
    task = asyncio.create_task(
        measure.stream(capture, lambda: 0, nullcontext, Probes(monitors=lambda: list(layout)))
    )
    try:
        async with asyncio.timeout(5):
            await channel.message_sent.wait()
        layout.clear()
        channel.message(k="s.get", monitor=7)
        async with asyncio.timeout(5):
            await rejected.wait()
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    announced_messages = [json.loads(m) for m in channel.sent if isinstance(m, str)]
    assert [m["k"] for m in announced_messages] == ["s.mon"]
    for item in announced_messages:
        PcScreenMonV1Message.model_validate(item)
    assert measure.monitors == [PRIMARY]


async def test_s_mon_lists_every_monitor_and_requests_pick_one_by_id() -> None:
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    measure.ready.set()
    areas: list[tuple[int, int, int, int] | None] = []

    def capture(request: FrameRequest, _previous: int | None) -> Capture:
        areas.append(request.area)
        return Capture(len(areas), 10, 10, b"jpeg")

    probes = Probes(monitors=lambda: [LEFT, PRIMARY])
    task = asyncio.create_task(measure.stream(capture, lambda: 0, nullcontext, probes))
    try:
        channel.message(k="s.get")
        await asyncio.sleep(0.05)
        channel.message(k="s.get", monitor=1)
        await asyncio.sleep(0.3)
        channel.message(k="s.get", monitor=0)
        await asyncio.sleep(0.3)
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    first = json.loads(channel.sent[0])
    assert first == {
        "k": "s.mon",
        "monitors": [
            {"id": 1, "width": 1280, "height": 1024, "primary": False, "x": -1280, "y": -200},
            {"id": 0, "width": 1920, "height": 1080, "primary": True, "x": 0, "y": 0},
        ],
        "layout": layout_print([LEFT, PRIMARY]),
    }
    # Sem monitor pedido a captura fica no caminho do principal (sem área).
    assert areas == [None, (-1280, -200, 0, 824), (0, 0, 1920, 1080)]


async def test_monitor_layout_is_reread_and_announced_when_it_changes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(f"{WORKER}.MONITOR_RECHECK_FRAMES", 2)
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    measure.ready.set()
    layout = [PRIMARY]
    areas: list[tuple[int, int, int, int] | None] = []

    def capture(request: FrameRequest, _previous: int | None) -> Capture:
        areas.append(request.area)
        return Capture(len(areas), 10, 10, b"jpeg")

    task = asyncio.create_task(
        measure.stream(capture, lambda: 0, nullcontext, Probes(monitors=lambda: list(layout)))
    )
    try:
        channel.message(k="s.get", monitor=0)
        await asyncio.sleep(0.1)
        layout[:] = [Monitor(0, 0, 0, 2560, 1440, True)]
        for _ in range(3):
            channel.message(k="s.get", monitor=0)
            await asyncio.sleep(0.3)
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    texts = [json.loads(m) for m in channel.sent if isinstance(m, str)]
    announced = [m for m in texts if m.get("k") == "s.mon"]
    assert [a["monitors"][0]["width"] for a in announced] == [1920, 2560]
    # O arranjo novo tem outra impressão: o toque com a antiga é recusado como `stale_layout`.
    assert [a["layout"] for a in announced] == [
        layout_print([PRIMARY]),
        layout_print([Monitor(0, 0, 0, 2560, 1440, True)]),
    ]
    assert areas[0] == (0, 0, 1920, 1080)
    assert areas[-1] == (0, 0, 2560, 1440)


async def test_monitor_layout_refresh_waits_after_each_failure_and_recovers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = 100.0
    monkeypatch.setattr(pc_screen_worker, "monotonic", lambda: now)
    monkeypatch.setattr(pc_screen_worker, "MONITOR_RECHECK_FRAMES", 2)
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    measure.ready.set()
    updated = Monitor(0, 0, 0, 2560, 1440, True)
    read_times: list[float] = []
    areas: list[tuple[int, int, int, int] | None] = []
    frame_sent = asyncio.Event()
    send = channel.send

    def read_monitors() -> list[Monitor]:
        read_times.append(now)
        if len(read_times) in (2, 3):
            raise OSError("Falha ao enumerar os monitores.")
        return [PRIMARY if len(read_times) == 1 else updated]

    def capture(request: FrameRequest, _previous: int | None) -> Capture:
        areas.append(request.area)
        return Capture(1, 10, 10, b"jpeg")

    def send_frame(payload: str | bytes) -> None:
        send(payload)
        if isinstance(payload, bytes):
            frame_sent.set()

    monkeypatch.setattr(channel, "send", send_frame)
    task = asyncio.create_task(
        measure.stream(capture, lambda: 0, nullcontext, Probes(monitors=read_monitors))
    )
    try:
        for frame_time in (100.0, 100.25, 100.5, 101.25, 101.5, 102.25, 102.5):
            now = frame_time
            channel.message(k="s.get", monitor=0)
            await asyncio.wait_for(frame_sent.wait(), timeout=FRAME_TIMEOUT)
            frame_sent.clear()
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    assert read_times == [100.0, 100.25, 101.25, 102.25]
    assert areas == [PRIMARY.area] * 5 + [updated.area] * 2
    announced = [json.loads(message) for message in channel.sent if isinstance(message, str)]
    assert [message["k"] for message in announced] == ["s.mon", "s.mon"]
    assert [message["layout"] for message in announced] == [
        layout_print([PRIMARY]),
        layout_print([updated]),
    ]


async def test_unknown_monitor_triggers_a_layout_reread_before_rejecting() -> None:
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    measure.ready.set()
    layout = [PRIMARY]
    areas: list[tuple[int, int, int, int] | None] = []

    def capture(request: FrameRequest, _previous: int | None) -> Capture:
        areas.append(request.area)
        return Capture(1, 10, 10, b"jpeg")

    task = asyncio.create_task(
        measure.stream(capture, lambda: 0, nullcontext, Probes(monitors=lambda: list(layout)))
    )
    try:
        await asyncio.wait_for(channel.message_sent.wait(), timeout=FRAME_TIMEOUT)
        layout.append(LEFT)
        channel.message(k="s.get", monitor=1)
        await asyncio.wait_for(channel.frame_sent.wait(), timeout=FRAME_TIMEOUT)
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    assert (measure.invalid, areas) == (0, [LEFT.area])


async def test_unknown_monitor_is_an_invalid_request_and_the_loop_survives(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    measure, channel = session("192.168.1.6")
    measure.authorized = True
    measure.ready.set()
    captured: list[FrameRequest] = []
    rejected = asyncio.Event()
    reject_request = measure.reject_request

    def capture(request: FrameRequest, _previous: int | None) -> Capture:
        captured.append(request)
        return Capture(1, 10, 10, b"jpeg")

    def reject() -> None:
        reject_request()
        rejected.set()

    monkeypatch.setattr(measure, "reject_request", reject)
    task = asyncio.create_task(
        measure.stream(capture, lambda: 0, nullcontext, Probes(monitors=lambda: [PRIMARY]))
    )
    try:
        channel.message(k="s.get", monitor=7)
        await asyncio.wait_for(rejected.wait(), timeout=FRAME_TIMEOUT)
        assert (measure.invalid, captured, measure.closed.is_set()) == (1, [], False)
        channel.message(k="s.get")
        await asyncio.wait_for(channel.frame_sent.wait(), timeout=FRAME_TIMEOUT)
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    assert len(captured) == 1 and captured[0].monitor is None


def test_capture_uses_the_virtual_rectangle_and_the_width_limit_applies_to_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    grabbed: list[dict[str, Any]] = []

    def grab(**kwargs: Any) -> Image.Image:
        grabbed.append(kwargs)
        return Image.new("RGB", (1280, 1024), "#112233")

    monkeypatch.setattr("uniover_agent.adapters.pc_screen_capture.ImageGrab.grab", grab)
    monkeypatch.setattr(
        "uniover_agent.adapters.pc_windows._input_desktop_name",
        lambda: "default",
        raising=False,
    )
    request = FrameRequest(640, 5, 0, False, 1, LEFT.area)
    shot = capture_frame(request)
    assert grabbed == [{"bbox": (-1280, -200, 0, 824), "all_screens": True}]
    assert (shot.width, shot.height) == (640, 512)


@pytest.mark.skipif(sys.platform != "win32", reason="usa a API real de monitores do Windows")
def test_list_monitors_reads_the_real_layout() -> None:
    monitors = list_monitors()
    assert monitors
    assert len({m.id for m in monitors}) == len(monitors)
    assert all(0 <= m.id <= MAX_MONITOR_ID for m in monitors)
    assert sum(m.primary for m in monitors) == 1
    assert all(m.width > 0 and m.height > 0 for m in monitors)
