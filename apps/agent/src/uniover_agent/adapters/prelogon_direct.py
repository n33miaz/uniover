"""O canal direto do acesso antes do logon (ADR 0046): o celular, por WebRTC, até o ajudante.

Só dois canais de dados, ordenados e confiáveis, com as mensagens que o app já fala com o agente:

- `screen`: `s.get`, `s.mon`, `s.same` e os quadros `UOSF`, como na tela ao vivo;
- `input`: `cmd` e `ack`, só com texto, tecla e toque (`COMMANDS`). Nada de segurar tecla ou botão.

A primeira mensagem de cada canal é o `auth` com o token da oferta. Entrada pedida antes de o
ajudante aceitar a prova é recusada, nunca guardada para depois; nenhum quadro é tirado antes dela.
Só endereços da rede local e das faixas extras configuradas, como no canal direto do agente.
O texto digitado nunca vai para registro nem para uma resposta.
"""

import asyncio
import contextlib
import json
import logging
import re
import time
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any, Final

from uniover_agent.adapters.pc_direct_aiortc import (
    create_local_answer,
    load_aiortc,
    new_connection,
    prepare_offer,
    remote_is_lan,
)
from uniover_agent.adapters.pc_inputs import (
    RawInput,
    UnknownKey,
    abs_move_inputs,
    click_inputs,
    edit_inputs,
    key_inputs,
)
from uniover_agent.adapters.pc_screen_frame import Capture, FrameRequest, encode_frame, frame_header
from uniover_agent.adapters.pc_screen_monitors import Monitor, cap_monitors
from uniover_agent.config_checks import IceServer
from uniover_agent.core.envelope_gate import EnvelopeGate, Rejected
from uniover_agent.core.pc.absolute import (
    STALE_LAYOUT,
    TAP_TYPE,
    AbsoluteTarget,
    LayoutChanged,
    MonitorArea,
    layout_print,
    locate,
)
from uniover_agent.core.pc.lan import ExtraRanges
from uniover_agent.core.pc.secure_desktop import InputEvent, RateLimiter
from uniover_agent.core.prelogon_service import END_PEER, PhoneSession

_log = logging.getLogger(__name__)

INPUT: Final = "input"
SCREEN: Final = "screen"
COMMANDS: Final = frozenset({"pc.text.v2", "pc.text.v3", "pc.key.v2", TAP_TYPE})
MAX_MESSAGE_CHARS: Final = 4096
MAX_INVALID: Final = 30
MAX_WAITING: Final = 32
COMMANDS_PER_SECOND: Final = 40.0
# Tudo o que chega, contado antes de ser lido: comandos, pedidos de quadro e o que não é nada disso.
MESSAGES_PER_SECOND: Final = 120.0
# O que pode esperar num canal antes de a conexão acabar; o da tela espera esvaziar bem antes.
MAX_PENDING_BYTES: Final = 128 * 1024
CHUNK_BYTES: Final = 16 * 1024
# O que pode esperar no canal da tela, contando a mensagem que vai entrar.
MAX_BUFFERED: Final = 4 * CHUNK_BYTES
MONITOR_RECHECK_FRAMES: Final = 30
CAPTURE_RETRY_SECONDS: Final = 0.25
# Quanto a despedida tem para sair antes de a conexão fechar.
BYE_SECONDS: Final = 0.2
_COMMAND_ID: Final = re.compile(r"[A-Za-z0-9_-]{1,64}")


class _NotAllowed(Exception):  # noqa: N818 - uso interno, vira um `ack` de recusa
    """Uma ação que este canal não leva."""


def command_inputs(
    message_type: str, body: dict[str, Any], monitors: Sequence[Monitor]
) -> list[RawInput]:
    """Os eventos de um comando já conferido pelo contrato."""
    if message_type in {"pc.text.v2", "pc.text.v3"}:
        return edit_inputs(body.get("erase", 0), body.get("text", ""), body.get("key"))
    if message_type == "pc.key.v2":
        if body.get("action", "PRESS") != "PRESS":
            raise _NotAllowed  # uma tecla segurada poderia ficar presa no fim da conexão
        return key_inputs(body["key"], body.get("modifiers", ()), body.get("repeat", 1))
    if message_type != TAP_TYPE or body["action"] not in {"CLICK", "DOUBLE"}:
        raise _NotAllowed
    areas = [MonitorArea(m.id, m.left, m.top, m.width, m.height) for m in monitors]
    _, (x, y) = locate(areas, AbsoluteTarget.from_body(body))
    clicks = click_inputs(body["button"], body["action"], body.get("modifiers", ()))
    return [*abs_move_inputs(x, y), *clicks]


def to_events(inputs: Sequence[RawInput]) -> list[InputEvent]:
    return [InputEvent(i.kind, i.flags, i.dx, i.dy, i.data, i.vk, i.scan) for i in inputs]


def render(
    shot: tuple[int, int, bytes], request: FrameRequest, previous_crc: int | None
) -> Capture:
    from PIL import Image  # noqa: PLC0415 - carregado no primeiro quadro

    width, height, pixels = shot
    with Image.frombytes("RGB", (width, height), pixels) as image:
        return encode_frame(image, request, previous_crc)


class PrelogonPeer:
    """Implementa `PhonePeer`. Tudo passa por `phone`, que sabe se já se pode agir."""

    def __init__(  # noqa: PLR0913 - a conexão, o contrato e os limites, estes com padrão
        self,
        phone: PhoneSession,
        gate: EnvelopeGate,
        agent_id: str,
        extra_ranges: ExtraRanges = (),
        *,
        ice_servers: tuple[IceServer, ...] = (),
        messages_per_second: float = MESSAGES_PER_SECOND,
        max_pending_bytes: int = MAX_PENDING_BYTES,
    ) -> None:
        self._phone = phone
        self._gate = gate
        self._agent_id = agent_id
        self._extra_ranges = extra_ranges
        self._ice_servers = ice_servers
        self._pc: Any = None
        self._channels: dict[str, Any] = {}
        self._known: set[str] = set()  # os canais que já apresentaram o token
        self._invalid = 0
        self._intake = RateLimiter(messages_per_second, messages_per_second, time.monotonic)
        self._max_pending = max_pending_bytes
        self._rate = RateLimiter(COMMANDS_PER_SECOND, COMMANDS_PER_SECOND, time.monotonic)
        self._commands: asyncio.Queue[tuple[str, str, dict[str, Any]]] = asyncio.Queue(MAX_WAITING)
        self._frames: asyncio.Queue[FrameRequest] = asyncio.Queue(1)
        self._drained = asyncio.Event()
        self._screen_ready = asyncio.Event()  # o canal da tela apresentou o token
        self._leaving = asyncio.Lock()  # uma saída da tela por vez, da confirmação ao envio
        self._tasks: list[asyncio.Task[None]] = []
        self._monitors: list[Monitor] = []

    async def accept_offer(self, sdp: str) -> str:
        offer = prepare_offer(sdp, self._extra_ranges)
        aiortc = await load_aiortc()
        pc = new_connection(aiortc, self._ice_servers)
        self._pc = pc
        pc.on("datachannel", self._adopt)
        pc.on("connectionstatechange", self._on_state)
        await pc.setRemoteDescription(aiortc.RTCSessionDescription(sdp=offer, type="offer"))
        answer = await create_local_answer(pc, self._extra_ranges)
        self._tasks = [
            asyncio.create_task(self._guarded(self._type())),
            asyncio.create_task(self._guarded(self._show())),
        ]
        return answer

    async def _guarded(self, work: Any) -> None:
        try:
            await work
        except Exception as exc:  # só o tipo: a mensagem poderia citar o que foi digitado
            _log.warning("canal da tela de entrada encerrado (%s)", type(exc).__name__)
            self._phone.end(END_PEER)

    def _on_state(self) -> None:
        state = self._pc.connectionState if self._pc is not None else "closed"
        if state in {"failed", "closed", "disconnected"}:
            self._phone.end(END_PEER)
        elif state == "connected" and not remote_is_lan(self._pc, self._extra_ranges):
            self._phone.end(END_PEER)

    def _adopt(self, channel: Any) -> None:
        label = str(channel.label)
        reliable = (
            channel.ordered and channel.maxRetransmits is None and channel.maxPacketLifeTime is None
        )
        if label not in {INPUT, SCREEN} or label in self._channels or not reliable:
            channel.close()
            return
        self._channels[label] = channel
        channel.on("message", lambda message: self._on_message(label, message))
        channel.on("close", lambda: self._phone.end(END_PEER))
        channel.on("bufferedamountlow", self._drained.set)

    def _on_message(self, label: str, message: object) -> None:
        if self._phone.ended.is_set():
            return
        if not self._intake.take():
            self._reject()
            return
        data: object = None
        if isinstance(message, str) and len(message) <= MAX_MESSAGE_CHARS:
            with contextlib.suppress(ValueError, RecursionError):
                data = json.loads(message)
        if label not in self._known:
            self._greet(label, data)
            return
        if not isinstance(data, dict):
            self._reject()
        elif data.get("k") == "bye":
            self._phone.end(END_PEER)
        elif label == SCREEN:
            self._on_screen(data)
        else:
            self._on_command(data)

    def _greet(self, label: str, data: object) -> None:
        first = data if isinstance(data, dict) and data.get("k") == "auth" else {}
        # O canal da tela chama o campo de `token` e o de entrada de `tok`, como no agente.
        if not self._phone.authenticate(first.get("token", first.get("tok"))):
            return
        self._known.add(label)
        if label == SCREEN:
            self._screen_ready.set()
        if label == INPUT:
            life = self._phone.remaining
            ready = {"k": "ready", "life": life, "caps": sorted(COMMANDS), "sc": ["prelogon"]}
            self._send(INPUT, ready)

    def _reject(self) -> None:
        self._invalid += 1
        if self._invalid >= MAX_INVALID:
            self._phone.end(END_PEER)

    def _on_screen(self, data: dict[str, Any]) -> None:
        try:
            self._frames.put_nowait(FrameRequest.parse(data))
        except ValueError, asyncio.QueueFull:
            self._reject()

    def _on_command(self, data: dict[str, Any]) -> None:
        command_id = data.get("i")
        if not isinstance(command_id, str) or _COMMAND_ID.fullmatch(command_id) is None:
            self._reject()
            return
        message_type, body = data.get("t"), data.get("b")
        if (
            data.get("k") != "cmd"
            or not isinstance(message_type, str)
            or message_type not in COMMANDS
        ):
            self._answer(command_id, "unsupported")
            self._reject()
        elif not self._phone.may_act():
            self._answer(command_id, "unlock_required")
        elif self._commands.full() or not self._rate.take():
            self._answer(command_id, "rate")
        elif not self._valid(message_type, body):
            self._answer(command_id, "invalid_message")
            self._reject()
        else:
            self._commands.put_nowait((command_id, message_type, dict(body or {})))

    def _valid(self, message_type: str, body: object) -> bool:
        """O corpo pelo mesmo contrato da nuvem; a recusa nunca traz o conteúdo."""
        now = datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        envelope = {
            "v": 1,
            "id": str(uuid.uuid4()),
            "type": message_type,
            "source": "api",
            "target": f"agent:{self._agent_id}",
            "ts": now,
            "correlationId": None,
            "body": body,
        }
        return not isinstance(self._gate.check_inbound(json.dumps(envelope)), Rejected)

    def _send(self, label: str, data: dict[str, Any] | str | bytes) -> bool:
        """Se saiu. Um celular que não lê o que recebe perde a conexão em vez de encher a fila."""
        channel = self._channels.get(label)
        if channel is None or channel.readyState != "open":
            return False
        message = json.dumps(data) if isinstance(data, dict) else data
        if channel.bufferedAmount + len(message) > self._max_pending:
            self._phone.end(END_PEER)
            return False
        channel.send(message)
        return True

    def _answer(self, command_id: str, code: str | None = None) -> None:
        reply: dict[str, Any] = {"k": "ack", "i": command_id, "ok": code is None}
        if code is not None:
            reply["c"] = code
        self._send(INPUT, reply)

    async def _type(self) -> None:
        """Um comando de cada vez, na ordem em que chegaram."""
        while True:
            await self._type_next()

    async def _type_next(self) -> None:
        """Uma chamada por comando: à espera do próximo, o texto do anterior não fica na memória."""
        command_id, message_type, body = await self._commands.get()
        try:
            inputs = command_inputs(message_type, body, self._monitors)
        except LayoutChanged:
            await self._announce(force=True)
            self._answer(command_id, STALE_LAYOUT)
            return
        except UnknownKey, _NotAllowed, ValueError:
            self._answer(command_id, "unsupported")
            return
        outcome = await self._phone.send(to_events(inputs))
        codes = {"ok": None, "rate": "rate", "failed": "failed", "refused": "unlock_required"}
        self._answer(command_id, codes[outcome])

    async def _announce(self, *, force: bool = False) -> None:
        """Relê os monitores e os anuncia se mudaram (ou se o app se enganou deles). Só contam como
        anunciados os que saíram, por um canal da tela que já apresentou o token."""
        if not self._screen_ready.is_set():
            return
        current = cap_monitors([Monitor(*row) for row in await self._phone.monitors()])
        if not current or (current == self._monitors and not force):
            return
        rows = [
            {"id": m.id, "primary": m.primary, "width": m.width, "height": m.height}
            | {"x": m.left, "y": m.top}
            for m in current
        ]
        news = {"k": "s.mon", "monitors": rows, "layout": layout_print(current)}
        if await self._deliver(news):
            self._monitors = current

    async def _deliver(self, data: dict[str, Any] | bytes) -> bool:
        """A única saída do canal da tela. Cada mensagem tem a própria confirmação, e a seguinte só
        a pede depois de esta sair: uma revogação cruza com no máximo uma mensagem, de até
        `CHUNK_BYTES` se é parte de um quadro."""
        message = data if isinstance(data, bytes) else json.dumps(data)
        async with self._leaving:
            await self._room(MAX_BUFFERED - len(message))
            if not await self._phone.confirm():
                return False
            # Sem espera desde a resposta: o fim não cabe entre as duas.
            return self._send(SCREEN, message)

    async def _show(self) -> None:
        """Nenhum monitor nem quadro antes de a prova ser aceita; depois, um quadro por pedido."""
        await self._phone.accepted.wait()
        await self._screen_ready.wait()
        while not self._monitors:
            if self._phone.may_act():
                await self._announce()
            if not self._monitors:
                await asyncio.sleep(CAPTURE_RETRY_SECONDS)
        crc: int | None = None
        sequence, last = 0, 0.0
        while True:
            request = await self._frames.get()
            await asyncio.sleep(max(0.0, last + 1 / request.fps - time.monotonic()))
            last = time.monotonic()
            shot = await self._capture(request, recheck=sequence % MONITOR_RECHECK_FRAMES == 0)
            frame = await asyncio.to_thread(render, shot, request, crc)
            if not self._phone.may_act():
                return
            crc = None if request.marker else frame.crc
            if frame.jpeg is None:
                if not await self._deliver({"k": "s.same", "crc": frame.crc}):
                    return
                continue
            sequence += 1
            payload = frame_header(frame, sequence) + frame.jpeg
            for offset in range(0, len(payload), CHUNK_BYTES):
                if not await self._deliver(payload[offset : offset + CHUNK_BYTES]):
                    return

    async def _capture(self, request: FrameRequest, *, recheck: bool) -> tuple[int, int, bytes]:
        """O monitor pedido (ou o principal). Uma recusa passageira é tentada de novo até o fim da
        conexão, que cancela esta espera."""
        while True:
            chosen = self._chosen(request.monitor)
            if recheck or chosen is None:
                await self._announce(force=chosen is None)
                chosen = self._chosen(request.monitor) or self._chosen(None)
            if chosen is not None:
                shot = await self._phone.capture(chosen.area)
                if shot is not None:
                    return shot
            recheck = True
            await asyncio.sleep(CAPTURE_RETRY_SECONDS)

    def _chosen(self, monitor: int | None) -> Monitor | None:
        if monitor is None:
            primary = (m for m in self._monitors if m.primary)
            return next(primary, self._monitors[0] if self._monitors else None)
        return next((m for m in self._monitors if m.id == monitor), None)

    async def _room(self, threshold: int) -> None:
        """Espera o canal esvaziar: um celular lento recebe menos quadros, nunca uma fila deles."""
        channel = self._channels.get(SCREEN)
        if channel is None:
            return
        channel.bufferedAmountLowThreshold = threshold
        while channel.readyState == "open" and channel.bufferedAmount > threshold:
            self._drained.clear()
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._drained.wait(), 1.0)

    async def close(self, reason: str) -> None:
        for task in self._tasks:
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)
        while not self._commands.empty():  # o que não foi digitado não fica na memória
            self._commands.get_nowait()
        pc, self._pc = self._pc, None
        if pc is None:
            return
        with contextlib.suppress(Exception):
            if INPUT in self._known and self._channels[INPUT].readyState == "open":
                self._send(INPUT, {"k": "bye", "r": reason})
                await asyncio.sleep(BYE_SECONDS)
        await pc.close()
