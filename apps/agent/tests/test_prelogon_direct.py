"""The direct channel of the sign-in screen, with the real `aiortc` at both ends (loopback only)."""

import asyncio
import contextlib
import io
import json
import random
import struct
import threading
import time
import weakref
from collections.abc import AsyncIterator, Sequence
from types import SimpleNamespace
from typing import Any

import pytest
from PIL import Image

from tests.test_pc_direct_aiortc import loopback_only as loopback_only  # noqa: PLC0414 - fixture
from uniover_agent.adapters import pc_direct_aiortc, prelogon_direct
from uniover_agent.adapters.pc_direct_aiortc import aiortc_installed
from uniover_agent.adapters.pc_inputs import UnknownKey, edit_inputs
from uniover_agent.adapters.pc_screen_frame import FrameRequest
from uniover_agent.adapters.pc_screen_monitors import Monitor
from uniover_agent.adapters.prelogon_direct import PrelogonPeer, command_inputs, to_events
from uniover_agent.core.envelope_gate import EnvelopeGate
from uniover_agent.core.pc.absolute import LayoutChanged, layout_print
from uniover_agent.core.pc.prelogon import MonitorRow
from uniover_agent.core.pc.secure_desktop import InputEvent
from uniover_agent.core.pc.unlock_gate import encode_proof
from uniover_agent.core.prelogon_service import PhoneSession, SendOutcome

pytestmark = pytest.mark.skipif(not aiortc_installed(), reason="aiortc is not installed")

TOKEN = "t" * 43
AGENT = "pc-sala"
PROOF = encode_proof(bytes(32), 60, bytes(64)).hex()
WIDTH, HEIGHT = 320, 200
SCREEN = Monitor(1, 0, 0, WIDTH, HEIGHT, True)


class Link:
    """The helper, as the session sees it."""

    session = 1
    key_ids: tuple[str, ...] = ("0" * 16,)

    def __init__(self) -> None:
        self.typed: list[InputEvent] = []
        self.outcome: SendOutcome = "ok"
        self.grabs = 0
        self.color = 40
        self.noise = b""
        self.checks: int | None = None  # how many more checks find it authorized; `None`: all

    def challenge(self) -> str | None:
        return None

    def present(self, _proof: str) -> bool:
        return True

    def authorized(self) -> bool | None:
        if self.checks is not None:
            self.checks -= 1
        return self.checks is None or self.checks >= 0

    def monitors(self) -> list[MonitorRow]:
        return [(1, 0, 0, WIDTH, HEIGHT, True)]

    def send(self, events: Sequence[InputEvent]) -> SendOutcome:
        self.typed += events
        return self.outcome

    def capture(self, area: tuple[int, int, int, int]) -> tuple[int, int, bytes] | None:
        assert area == SCREEN.area
        self.grabs += 1
        return WIDTH, HEIGHT, self.noise or bytes([self.color]) * (WIDTH * HEIGHT * 3)

    def close(self) -> None: ...


class SlowChannel:
    """A channel whose other end never reads: everything sent stays pending."""

    ordered, maxRetransmits, maxPacketLifeTime = True, None, None  # noqa: N815 - aiortc names
    readyState = "open"  # noqa: N815 - aiortc name

    def __init__(self, label: str, pending: int = 0) -> None:
        self.label = label
        self.bufferedAmount = pending  # noqa: N803, N815, RUF100 - aiortc name
        self.handlers: dict[str, Any] = {}

    def on(self, event: str, handler: Any) -> None:
        self.handlers[event] = handler

    def send(self, data: str | bytes) -> None:
        self.bufferedAmount += len(data)


class CountingGate(EnvelopeGate):
    checked = 0

    def check_inbound(self, raw: str | bytes) -> Any:
        self.checked += 1
        return super().check_inbound(raw)


class Phone:
    """The app: the two channels it opens."""

    def __init__(self, aiortc: Any, *, screen_later: bool = False) -> None:
        self.aiortc = aiortc
        self.connection = aiortc.RTCPeerConnection(aiortc.RTCConfiguration(iceServers=[]))
        self.input = self.connection.createDataChannel("input", ordered=True)
        self.screen: Any = None
        self.heard: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self.seen: asyncio.Queue[Any] = asyncio.Queue()
        self.input.on("message", lambda text: self.heard.put_nowait(json.loads(text)))
        self.opened = asyncio.Event()
        self.input.on("open", self._check)
        if not screen_later:
            self.open_screen()

    def open_screen(self) -> None:
        self.opened.clear()
        self.screen = self.connection.createDataChannel("screen", ordered=True)
        self.screen.on("message", self.seen.put_nowait)
        self.screen.on("open", self._check)

    def _check(self) -> None:
        channels = [each for each in (self.input, self.screen) if each is not None]
        if all(each.readyState == "open" for each in channels):
            self.opened.set()

    async def open(self, peer: PrelogonPeer) -> None:
        await self.connection.setLocalDescription(await self.connection.createOffer())
        answer = await peer.accept_offer(self.connection.localDescription.sdp)
        description = self.aiortc.RTCSessionDescription(sdp=answer, type="answer")
        await self.connection.setRemoteDescription(description)
        async with asyncio.timeout(20):
            await self.opened.wait()

    def command(self, kind: str, body: dict[str, Any], command_id: str = "c1") -> None:
        self.input.send(json.dumps({"k": "cmd", "i": command_id, "t": kind, "b": body}))

    async def hear(self) -> dict[str, Any]:
        return await asyncio.wait_for(self.heard.get(), 10)

    async def see(self) -> Any:
        return await asyncio.wait_for(self.seen.get(), 10)

    async def frame(self) -> Image.Image:
        first = await self.see()
        magic, version, _, width, height, _, size = struct.unpack(">4sBBHHHI", first[:16])
        assert (magic, version, width, height) == (b"UOSF", 1, WIDTH, HEIGHT)
        data = first[16:]
        while len(data) < size:
            data += await self.see()
        return Image.open(io.BytesIO(data))


class Bench:
    def __init__(self, aiortc: Any) -> None:
        self.now = 0.0
        self.link = Link()
        self.session = PhoneSession("id", TOKEN, 60, 300, lambda: self.now)
        self.session.attach(self.link)
        self.peer = PrelogonPeer(self.session, EnvelopeGate(AGENT), AGENT)
        self.phone = Phone(aiortc)

    async def greet(self) -> None:
        await self.phone.open(self.peer)
        self.phone.input.send(json.dumps({"k": "auth", "tok": TOKEN}))
        ready = await self.phone.hear()
        assert ready["k"] == "ready"
        assert ready["caps"] == ["pc.key.v2", "pc.tap.v1", "pc.text.v2", "pc.text.v3"]
        self.phone.screen.send(json.dumps({"k": "auth", "token": TOKEN}))


@pytest.fixture
async def bench(loopback_only: None) -> AsyncIterator[Bench]:
    made = Bench(await pc_direct_aiortc.load_aiortc())
    yield made
    await made.peer.close("shutdown")
    with contextlib.suppress(Exception):
        await asyncio.wait_for(made.phone.connection.close(), 3)


async def test_the_phone_sees_and_types_only_after_the_proof(bench: Bench) -> None:
    await bench.greet()
    phone = bench.phone
    phone.command("pc.text.v2", {"text": "cedo"})
    refused = await phone.hear()
    assert refused == {"k": "ack", "i": "c1", "ok": False, "c": "unlock_required"}
    await asyncio.sleep(0.1)
    assert (bench.link.typed, bench.link.grabs, phone.seen.qsize()) == ([], 0, 0)

    assert await bench.session.present(PROOF)
    monitors = json.loads(await phone.see())
    assert monitors["k"] == "s.mon"
    assert monitors["layout"] == layout_print([SCREEN])
    phone.screen.send(json.dumps({"k": "s.get", "fps": 10}))
    with await phone.frame() as image:
        assert abs(image.getpixel((5, 5))[0] - 40) < 4  # type: ignore[index]
    phone.screen.send(json.dumps({"k": "s.get", "fps": 10}))
    assert json.loads(await phone.see())["k"] == "s.same"

    phone.command("pc.text.v2", {"text": "ok", "key": "ENTER"}, "c2")
    assert await phone.hear() == {"k": "ack", "i": "c2", "ok": True}
    # What was asked before the proof was never kept for later.
    assert bench.link.typed == to_events(edit_inputs(0, "ok", "ENTER"))


@pytest.mark.parametrize("screen_later", [False, True])
async def test_the_monitors_wait_for_the_screen_channel_to_be_approved(
    bench: Bench, *, screen_later: bool
) -> None:
    phone = bench.phone = Phone(bench.phone.aiortc, screen_later=screen_later)
    await phone.open(bench.peer)
    phone.input.send(json.dumps({"k": "auth", "tok": TOKEN}))
    assert (await phone.hear())["k"] == "ready"
    assert await bench.session.present(PROOF)
    await asyncio.sleep(0.5)  # longer than one retry of the announcement
    assert phone.seen.empty()
    if screen_later:
        phone.open_screen()
        await asyncio.wait_for(phone.opened.wait(), 10)
    phone.screen.send(json.dumps({"k": "auth", "token": TOKEN}))
    assert json.loads(await phone.see())["k"] == "s.mon"


@pytest.mark.parametrize("fragments", [0, 1])
async def test_the_remaining_fragments_are_dropped_when_the_access_is_revoked(
    bench: Bench, fragments: int
) -> None:
    await bench.greet()
    assert await bench.session.present(PROOF)
    await bench.phone.see()  # the monitors
    bench.link.noise = random.Random(1).randbytes(WIDTH * HEIGHT * 3)  # noqa: S311 - an image
    bench.link.checks = fragments
    bench.phone.screen.send(json.dumps({"k": "s.get", "fps": 10}))
    with contextlib.suppress(TimeoutError):
        await asyncio.wait_for(bench.session.ended.wait(), 3)
    await asyncio.sleep(0.2)
    assert bench.phone.seen.qsize() == fragments
    assert bench.session.end_reason == "helper"


async def test_an_unchanged_screen_is_not_told_after_a_revocation(bench: Bench) -> None:
    await bench.greet()
    assert await bench.session.present(PROOF)
    await bench.phone.see()  # the monitors
    bench.phone.screen.send(json.dumps({"k": "s.get", "fps": 10}))
    (await bench.phone.frame()).close()
    bench.link.checks = 0
    bench.phone.screen.send(json.dumps({"k": "s.get", "fps": 10}))
    with contextlib.suppress(TimeoutError):
        await asyncio.wait_for(bench.session.ended.wait(), 3)
    await asyncio.sleep(0.2)
    assert bench.phone.seen.empty()


async def _slow_peer(gate: EnvelopeGate, pending: int = 0) -> tuple[PhoneSession, SlowChannel, Any]:
    """An approved session whose input channel never drains, and what takes its messages."""
    session = PhoneSession("id", TOKEN, 60, 300, lambda: 0.0)
    session.attach(Link())
    slow = SlowChannel("input", pending)
    PrelogonPeer(session, gate, AGENT)._adopt(slow)
    hear = slow.handlers["message"]
    hear(json.dumps({"k": "auth", "tok": TOKEN}))
    return session, slow, hear


async def test_a_flood_is_dropped_before_it_is_read_or_validated(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    gate, read = CountingGate(AGENT), 0

    def loads(text: str) -> Any:
        nonlocal read
        read += 1
        return json.loads(text)

    session, _, hear = await _slow_peer(gate)
    assert await session.present(PROOF)
    monkeypatch.setattr(prelogon_direct, "json", SimpleNamespace(loads=loads, dumps=json.dumps))
    for _ in range(1000):
        hear(json.dumps({"k": "cmd", "i": "c1", "t": "pc.text.v2", "b": {"text": "x"}}))
    assert read <= 150
    assert gate.checked <= 50
    assert session.end_reason == "peer"


async def test_answers_to_a_phone_that_does_not_read_them_are_bounded() -> None:
    limit = 128 * 1024
    session, slow, hear = await _slow_peer(EnvelopeGate(AGENT), limit - 1000)
    for _ in range(100):  # no proof yet: each one is only refused
        hear(json.dumps({"k": "cmd", "i": "c1", "t": "pc.text.v2", "b": {"text": "x"}}))
    assert limit - 1000 < slow.bufferedAmount <= limit
    assert session.end_reason == "peer"


async def test_a_command_is_forgotten_once_it_was_typed(
    bench: Bench, monkeypatch: pytest.MonkeyPatch
) -> None:
    class Inputs(list[Any]):
        """The events of a command, which can be followed after their use."""

    made: list[weakref.ref[Inputs]] = []

    def follow(*parts: Any) -> Inputs:
        inputs = Inputs(command_inputs(*parts))
        made.append(weakref.ref(inputs))
        return inputs

    monkeypatch.setattr(prelogon_direct, "command_inputs", follow)
    await bench.greet()
    assert await bench.session.present(PROOF)
    bench.phone.command("pc.text.v2", {"text": "x"})
    assert (await bench.phone.hear())["ok"] is True
    await asyncio.sleep(0.1)
    assert [each() for each in made] == [None]


class ScreenChannel:
    """The screen channel without a network: it only counts what waits to leave."""

    readyState = "open"  # noqa: N815 - mirrors the aiortc attribute
    bufferedAmountLowThreshold = 0  # noqa: N815

    def __init__(self) -> None:
        self.bufferedAmount = 0
        self.sent: list[Any] = []

    def send(self, data: str | bytes) -> None:
        self.bufferedAmount += len(data)
        self.sent.append(data)


async def approved_peer(link: Link) -> tuple[PhoneSession, PrelogonPeer, ScreenChannel]:
    session = PhoneSession("id", TOKEN, 60, 300, lambda: 0.0)
    session.attach(link)
    assert session.authenticate(TOKEN)
    assert await session.present(PROOF)
    peer, screen = PrelogonPeer(session, EnvelopeGate(AGENT), AGENT), ScreenChannel()
    peer._channels["screen"] = screen
    peer._screen_ready.set()
    return session, peer, screen


async def test_only_one_confirmed_output_can_be_on_its_way() -> None:
    asking: list[int] = []
    most: list[int] = []

    class Slow(Link):
        def authorized(self) -> bool | None:
            asking.append(1)
            most.append(len(asking))
            time.sleep(0.05)
            asking.pop()
            return True

    _, peer, screen = await approved_peer(Slow())
    await asyncio.gather(*(peer._announce(force=True) for _ in range(3)))
    assert len(screen.sent) == 3
    assert max(most) == 1


async def test_the_screen_queue_never_passes_its_limit() -> None:
    link = Link()
    link.noise = random.Random(1).randbytes(WIDTH * HEIGHT * 3)  # noqa: S311 - an image
    _, peer, screen = await approved_peer(link)
    peaks: list[int] = []
    send = screen.send

    def record(data: str | bytes) -> None:
        send(data)
        peaks.append(screen.bufferedAmount)

    screen.send = record  # type: ignore[method-assign]
    screen.bufferedAmount = 65_535  # an odd amount, as a short last fragment leaves behind
    showing = asyncio.create_task(peer._show())
    async with asyncio.timeout(10):
        for _ in range(3):
            peer._frames.put_nowait(FrameRequest.parse({"k": "s.get", "fps": 10}))
            while not peer._frames.empty() or screen.bufferedAmount:
                screen.bufferedAmount = max(0, screen.bufferedAmount - 1_001)
                peer._drained.set()
                await asyncio.sleep(0.001)
    showing.cancel()
    assert len(peaks) >= 4  # the monitors and an image in several fragments
    assert max(peaks) <= 65_536


@pytest.mark.parametrize("late", ["monitors", "authorized"])
async def test_an_answer_that_arrives_after_the_end_is_dropped(
    monkeypatch: pytest.MonkeyPatch, late: str
) -> None:
    link = Link()
    session, peer, screen = await approved_peer(link)
    answer = getattr(link, late)
    loop = asyncio.get_running_loop()

    over = threading.Event()

    def end() -> None:
        session.end("api_lost")
        over.set()

    def slow() -> Any:
        loop.call_soon_threadsafe(end)
        assert over.wait(5)
        return answer()

    monkeypatch.setattr(link, late, slow)
    if late == "monitors":
        assert await session.monitors() == []
    await peer._announce(force=True)
    assert screen.sent == []


async def test_a_wrong_first_message_ends_everything(bench: Bench) -> None:
    await bench.phone.open(bench.peer)
    bench.phone.input.send(json.dumps({"k": "cmd", "i": "c1", "t": "pc.text.v2", "b": {}}))
    await asyncio.wait_for(bench.session.ended.wait(), 10)
    assert bench.session.end_reason == "auth"
    assert not bench.session.authenticate(TOKEN)


async def test_only_typing_and_touch_are_taken(bench: Bench) -> None:
    await bench.greet()
    assert await bench.session.present(PROOF)
    phone = bench.phone
    await phone.see()  # the monitors
    for kind, body, code in (
        ("pc.app.launch.v1", {"appId": "x"}, "unsupported"),
        ("pc.clipboard.set.v1", {"text": "x"}, "unsupported"),
        ("pc.power.v1", {"action": "SHUTDOWN"}, "unsupported"),
        ("pc.key.v2", {"key": "CTRL", "action": "DOWN"}, "unsupported"),
        ("pc.text.v2", {"text": "x", "extra": 1}, "invalid_message"),
    ):
        phone.command(kind, body)
        assert await phone.hear() == {"k": "ack", "i": "c1", "ok": False, "c": code}
    assert bench.link.typed == []
    tap = {"m": 1, "l": 0, "u": 1, "v": 1, "w": WIDTH, "h": HEIGHT}
    phone.command("pc.tap.v1", tap | {"button": "LEFT", "action": "CLICK"})
    assert (await phone.hear())["c"] == "stale_layout"
    tap["l"] = json.loads(await phone.see())["layout"]
    phone.command("pc.tap.v1", tap | {"button": "LEFT", "action": "CLICK"})
    assert (await phone.hear())["ok"] is True
    assert [event.kind for event in bench.link.typed] == ["mouse"] * 3


async def test_input_that_windows_did_not_take_is_answered_as_failed(bench: Bench) -> None:
    await bench.greet()
    assert await bench.session.present(PROOF)
    bench.link.outcome = "failed"
    bench.phone.command("pc.text.v2", {"text": "x"})
    # The code the page already words as "not executed", without trying again.
    assert await bench.phone.hear() == {"k": "ack", "i": "c1", "ok": False, "c": "failed"}


async def test_the_end_says_goodbye_and_closes(bench: Bench) -> None:
    await bench.greet()
    assert await bench.session.present(PROOF)
    bench.session.end("signed_in")
    bench.phone.command("pc.text.v2", {"text": "tarde"})
    await bench.peer.close(bench.session.end_reason)
    assert await bench.phone.hear() == {"k": "bye", "r": "signed_in"}
    assert bench.link.typed == []


async def test_the_phone_leaving_ends_the_session(bench: Bench) -> None:
    await bench.greet()
    bench.phone.input.send(json.dumps({"k": "bye", "r": "user"}))
    await asyncio.wait_for(bench.session.ended.wait(), 10)
    assert bench.session.end_reason == "peer"


async def test_a_phone_outside_the_local_network_is_dropped(
    bench: Bench, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(prelogon_direct, "remote_is_lan", lambda *_: False)
    with contextlib.suppress(TimeoutError):
        await asyncio.wait_for(bench.phone.open(bench.peer), 10)
    await asyncio.wait_for(bench.session.ended.wait(), 10)
    assert bench.session.end_reason == "peer"


@pytest.mark.parametrize("offer", ["v=0\r\n", "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"])
async def test_an_offer_that_is_not_only_data_is_refused(offer: str) -> None:
    session = PhoneSession("id", TOKEN, 60, 300, lambda: 0.0)
    with pytest.raises(ValueError, match="oferta"):
        await PrelogonPeer(session, EnvelopeGate(AGENT), AGENT).accept_offer(offer)


def test_a_command_never_leaves_a_key_or_button_held() -> None:
    held = {"m": 1, "l": layout_print([SCREEN]), "u": 0, "v": 0, "w": WIDTH, "h": HEIGHT}
    for action in ("DOWN", "UP"):
        with pytest.raises(prelogon_direct._NotAllowed):
            command_inputs("pc.key.v2", {"key": "SHIFT", "action": action}, [])
        with pytest.raises(prelogon_direct._NotAllowed):
            command_inputs("pc.tap.v1", held | {"button": "LEFT", "action": action}, [SCREEN])
    with pytest.raises(LayoutChanged):
        command_inputs("pc.tap.v1", held | {"button": "LEFT", "action": "CLICK"}, [])
    with pytest.raises(UnknownKey):
        command_inputs("pc.key.v2", {"key": "nope"}, [])
