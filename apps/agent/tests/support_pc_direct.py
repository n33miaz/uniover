"""Fakes and helpers shared by the PC direct channel tests."""

import asyncio
import json
import time
from collections.abc import AsyncIterator, Callable, Sequence
from typing import Any

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.core import (
    ClickPacer,
    ClockOffset,
    DirectSettings,
    EnvelopeFactory,
    EnvelopeGate,
    HandleCommand,
    PcDirectService,
    PcUseTracker,
    ProcessMessage,
    TvCounts,
    pc_handlers,
    pc_rtc_handlers,
)
from uniover_agent.core.pc.devices import DeviceDecision
from uniover_agent.core.pc.direct import BYE_FLUSH_SECONDS, RTC_SILENT_TYPES, RTC_TYPES
from uniover_agent.core.pc.lan import ExtraRanges
from uniover_agent.ports import INPUT_CHANNEL, POINTER_CHANNEL, DirectPeerFactory, PeerCallbacks
from uniover_agent.ports.pc_devices import ApprovalScope
from uniover_agent.ports.pc_direct import ScreenPeer

from .support import AGENT_ID, FakeAudio, dump, envelope

SESSION = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e01"
TOKEN = "q3Vx9Zk2mP7sT1wY4bN8cR5dF6gH0jLa"
SDP = "v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 AA\r\n"


class FakeInput:
    def __init__(self) -> None:
        self.calls: list[tuple[object, ...]] = []

    def move(self, dx: int, dy: int) -> None:
        self.calls.append(("move", dx, dy))

    def scroll(self, horizontal: int, vertical: int) -> None:
        self.calls.append(("scroll", horizontal, vertical))

    def zoom(self, steps: int) -> None:
        self.calls.append(("zoom", steps))

    def click(self, button: str, action: str, modifiers: Sequence[str] = ()) -> None:
        if modifiers:
            self.calls.append(("click", button, action, tuple(modifiers)))
        else:
            self.calls.append(("click", button, action))

    def key(
        self, key: str, modifiers: Sequence[str], *, repeat: int = 1, action: str = "PRESS"
    ) -> None:
        self.calls.append(("key", key, tuple(modifiers), repeat, action))

    def type_text(self, text: str) -> None:
        self.calls.append(("text", text))

    def edit_text(self, erase: int, text: str, key: str | None = None) -> None:
        self.calls.append(("edit", erase, text, key))

    def media(self, action: str, steps: int) -> None:
        self.calls.append(("media", action, steps))

    def release_all(self) -> None:
        self.calls.append(("release_all",))

    def release_orphans(self) -> None:
        self.calls.append(("release_orphans",))


class FakePower:
    def lock(self) -> None: ...
    def sleep(self) -> None: ...
    def schedule_shutdown(
        self, wait_seconds: int, notice_seconds: int, countdown_id: str = ""
    ) -> None: ...

    def shutdown(self, delay_seconds: int, countdown_id: str = "") -> None: ...
    def cancel_shutdown(self, countdown_id: str | None = None) -> bool:
        return True

    def restart(self, delay_seconds: int, countdown_id: str = "") -> None: ...
    def hibernation_available(self) -> bool:
        return True

    def hibernate(self) -> None: ...
    def log_off(self) -> None: ...
    def monitor_off(self) -> None: ...


class FakeLauncher:
    def launch(self, target: str) -> None: ...


class FakePeer:
    """O par WebRTC de mentira: guarda o que o agente manda e deixa o teste falar pelo celular."""

    def __init__(self, callbacks: PeerCallbacks) -> None:
        self.callbacks = callbacks
        self.sent: list[tuple[str, dict[str, Any]]] = []
        self.closed = False
        self.offers: list[str] = []
        self.candidates: list[tuple[str, str | None, int | None]] = []
        self.refuse: Exception | None = None
        self.info = ""

    def close_info(self) -> str:
        return self.info

    async def accept_offer(self, sdp: str) -> str:
        if self.refuse is not None:
            raise self.refuse
        self.offers.append(sdp)
        return "ANSWER-SDP"

    async def add_candidate(self, candidate: str, mid: str | None, index: int | None) -> None:
        self.candidates.append((candidate, mid, index))

    def send(self, channel: str, text: str) -> bool:
        self.sent.append((channel, json.loads(text)))
        return True

    async def close(self) -> None:
        self.closed = True

    def phone(self, channel: str, message: dict[str, Any] | str) -> None:
        text = message if isinstance(message, str) else json.dumps(message)
        self.callbacks.on_message(channel, text)

    def acks(self) -> list[dict[str, Any]]:
        return [m for c, m in self.sent if c == INPUT_CHANNEL and m.get("k") == "ack"]


class Lab:
    """Serviço, faixa do PC e handlers de verdade, com PC falso e par falso."""

    def __init__(  # noqa: PLR0913 - ganchos de teste, todos com padrão
        self,
        settings: DirectSettings | None = None,
        ttl: int = 30,
        *,
        block_clicks: bool = False,
        zoom_delay: float = 0.0,
        factory: DirectPeerFactory | None = None,
        pacer: ClickPacer | None = None,
        pc: Any | None = None,
        screen_factory: Callable[[], ScreenPeer] | None = None,
        absolute: Any | None = None,
        extra_ranges: ExtraRanges = (),
    ) -> None:
        self.clock = FakeClock()
        self.gate = EnvelopeGate(AGENT_ID)
        self.transport = FakeTransport()
        self.envelopes = EnvelopeFactory(AGENT_ID, self.gate, self.clock)
        self.pc = pc if pc is not None else FakeInput()
        self.audio = FakeAudio()
        self.api_clock = ClockOffset()
        handlers = pc_handlers(
            self.pc,
            FakePower(),
            FakeLauncher(),
            [],
            shutdown_delay_seconds=30,
            clock=self.api_clock,
            use=PcUseTracker(),
            pacer=pacer,
            audio=self.audio,
            absolute=absolute,
        )
        self.click_gate = asyncio.Event()
        if block_clicks:
            inner = handlers["pc.click.v1"]

            async def slow_click(command: Any) -> Any:
                await self.click_gate.wait()
                return await inner(command)

            handlers["pc.click.v1"] = slow_click
        if zoom_delay:
            zoom = handlers["pc.pointer.zoom.v1"]

            async def late_zoom(command: Any) -> Any:
                await asyncio.sleep(zoom_delay)
                return await zoom(command)

            handlers["pc.pointer.zoom.v1"] = late_zoom
        self.peers: list[FakePeer] = []
        self.closed: list[tuple[str, str]] = []
        self.tv_counts: list[TvCounts | None] = []
        self.records: list[tuple[str, str, str]] = []
        self.claims: list[Any] = []
        self.ttl = ttl

        async def notify(session_id: str, reason: str, tv: TvCounts | None = None) -> None:
            self.closed.append((session_id, reason))
            self.tv_counts.append(tv)

        async def announce_reconcile(claim: Any) -> None:
            self.claims.append(claim)

        self.service = PcDirectService(
            factory=factory or self._factory,
            agent_id=AGENT_ID,
            gate=self.gate,
            api_clock=self.api_clock,
            notify_closed=notify,
            record=lambda kind, severity, detail: self.records.append((kind, severity, detail)),
            settings=settings or DirectSettings(tick_seconds=0.005),
            announce_reconcile=announce_reconcile,
            screen_factory=screen_factory,
            absolute=absolute is not None,
            extra_ranges=extra_ranges,
        )
        handlers.update(pc_rtc_handlers(self.service, self.transport, self.envelopes))
        # A faixa e os `pc.rtc.*` usam os mesmos handlers do agente de verdade.
        self.process = ProcessMessage(
            AGENT_ID,
            self.gate,
            HandleCommand(handlers, self.clock),
            self.envelopes,
            self.transport,
            background_types=RTC_TYPES,
            silent_types={"pc.pointer.v1", *RTC_SILENT_TYPES},
            release_inputs=self.pc.release_all,
            on_cloud_pc_input=self.service.cloud_input,
            on_release_queued=pacer.hurry if pacer is not None else None,
            direct_active=lambda: self.service.holds_inputs,
        )
        if pacer is not None:
            pacer.bind(self.process.release_waiting)
        self.service.bind(self.process.submit_direct, self.process.direct_lost)

    def _factory(self, callbacks: PeerCallbacks) -> FakePeer:
        peer = FakePeer(callbacks)
        self.peers.append(peer)
        return peer

    @property
    def peer(self) -> FakePeer:
        return self.peers[-1]

    async def open(
        self,
        token: str = TOKEN,
        session: str = SESSION,
        lifetime: int | None = None,
        **extra: Any,
    ) -> str:
        return await self.service.open(session, SDP, token, self.ttl, lifetime, **extra)

    async def open_authenticated(self, *, clock: bool = True, **extra: Any) -> FakePeer:
        await self.open(**extra)
        self.peer.phone(INPUT_CHANNEL, {"k": "auth", "tok": TOKEN})
        await settle()
        if clock:
            await self.sync_clock(self.peer)
        return self.peer

    @staticmethod
    async def sync_clock(peer: FakePeer) -> None:
        """Dois sinais de vida que concordam firmam a escala de relógio: só então a entrada vale."""
        for n in (1, 2):
            peer.phone(POINTER_CHANNEL, {"k": "ping", "n": n, "t": int(time.time() * 1000)})
        await settle()

    def command(
        self, message_type: str, body: dict[str, Any], command_id: str = "c1"
    ) -> dict[str, Any]:
        return {
            "k": "cmd",
            "i": command_id,
            "t": message_type,
            "b": body,
            "ts": int(time.time() * 1000),
            "p": {"s": 0, "x": 0, "y": 0, "w": 0, "h": 0},
        }

    async def aclose(self) -> None:
        await self.service.aclose()
        await self.process.aclose()


async def settle() -> None:
    for _ in range(30):
        await asyncio.sleep(0)
    await asyncio.sleep(0.01)


async def wait_until(condition: Callable[[], bool]) -> None:
    """Espera o efeito observável em vez de um tempo fixo; o prazo só existe para não travar."""
    async with asyncio.timeout(5):
        while not condition():  # noqa: ASYNC110 - o par falso não avisa quando algo chega
            await asyncio.sleep(0.001)


async def settle_close() -> None:
    """Fechar avisa o app do motivo (`bye`) e dá um instante para sair antes de fechar o par."""
    await settle()
    await asyncio.sleep(BYE_FLUSH_SECONDS * 2)


@pytest.fixture
async def lab() -> AsyncIterator[Lab]:
    instance = Lab()
    yield instance
    await instance.aclose()


def ptr(seq: int, x: int, y: int = 0, w: int = 0, h: int = 0, **extra: Any) -> dict[str, Any]:
    return {"k": "ptr", "s": seq, "x": x, "y": y, "w": w, "h": h, **extra}


def offer_envelope(session: str = SESSION, token: str = TOKEN) -> str:
    body = {
        "sessionId": session,
        "sdp": SDP,
        "token": token,
        "tokenTtlSeconds": 30,
        "maxLifetimeSeconds": 600,
    }
    return dump(envelope("pc.rtc.offer.v1", body, ts="2026-11-08T12:00:00.000Z"))


PAGE = "3fa9c10d7be2465a"
OTHER_PAGE = "9c01e7d2a4b85f36"


async def open_with_marker(lab: Lab, marker: int | None, epoch: str | None = PAGE) -> FakePeer:
    await lab.open()
    auth: dict[str, Any] = {"k": "auth", "tok": TOKEN}
    if marker is not None:
        auth["cs"] = marker
    if epoch is not None:
        auth["ce"] = epoch
    lab.peer.phone(INPUT_CHANNEL, auth)
    await settle()
    await lab.sync_clock(lab.peer)
    return lab.peer


# ---- o dono de mentira da aprovação de aparelhos, usado também pelos arquivos irmãos ----
class _Approvals:
    """O dono de mentira: decide por aparelho; só conta quantas vezes foi consultado."""

    def __init__(self, decision: DeviceDecision) -> None:
        self.decision = decision
        self.checked: list[tuple[str | None, str | None]] = []
        self.names: dict[str, str] = {}

    def check(
        self,
        device_id: str | None,
        device_name: str | None,
        scope: ApprovalScope = ApprovalScope.CONTROL,
    ) -> DeviceDecision:
        self.checked.append((device_id, device_name))
        return self.decision

    def check_peer(
        self,
        device_id: str | None,
        device_name: str | None,
        scope: ApprovalScope,
        peer: str | None,
    ) -> DeviceDecision:
        return self.check(device_id, device_name, scope)

    def approved_name(self, device_id: str | None) -> str | None:
        return self.names.get(device_id or "")
