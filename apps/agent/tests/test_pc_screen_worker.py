"""Cobre o caminho de captura sem abrir o desktop ou uma conexão de rede."""

import asyncio
import json
import threading
import time
from collections import deque
from collections.abc import Callable
from contextlib import nullcontext
from io import BytesIO
from types import SimpleNamespace
from typing import Any

import pytest
from PIL import Image

from uniover_agent.adapters import pc_screen_worker
from uniover_agent.adapters.pc_direct_aiortc import aiortc_installed
from uniover_agent.adapters.pc_screen_monitors import Monitor
from uniover_agent.adapters.pc_screen_presence import STOP_OWNER
from uniover_agent.adapters.pc_screen_worker import (
    CHUNK_BYTES,
    FRAME_HEADER,
    FRAME_MAGIC,
    FRAME_TIMEOUT,
    Capture,
    FrameRequest,
    Offer,
    Probes,
    ScreenSession,
    encode_frame,
)
from uniover_agent.contracts.pc_screen_mon_v1 import PcScreenMonV1Message
from uniover_agent.core.pc.absolute import layout_print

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
