"""Processo de medição de fotos JPEG pela rede local."""

import asyncio
import contextlib
import ctypes
import hmac
import json
import logging
import ntpath
import os
import struct
import sys
import zlib
from collections.abc import Callable
from concurrent.futures import Future
from contextlib import AbstractAsyncContextManager
from ctypes import wintypes
from dataclasses import dataclass, replace
from functools import partial
from io import BytesIO
from itertools import chain
from threading import Thread
from time import monotonic, process_time, sleep
from typing import Any

from PIL import Image, ImageDraw, ImageGrab
from pydantic import ValidationError

from uniover_agent.adapters.pc_direct_aiortc import (
    create_local_answer,
    load_aiortc,
    prepare_offer,
    remote_is_lan,
)
from uniover_agent.adapters.pc_screen_monitors import Monitor, cap_monitors, list_monitors
from uniover_agent.adapters.pc_screen_presence import (
    STOP_DELIVERED,
    STOP_OWNER,
    STOP_TRAY,
    TRAY_UNAVAILABLE,
    is_viewing_id,
    screen_indicator,
    tray_alive,
)
from uniover_agent.adapters.pc_screen_probes import (
    STATE_LOCKED,
    STATE_OK,
    STATE_STOPPED,
    read_cursor,
    read_state,
)
from uniover_agent.adapters.pc_windows import USER_DESKTOP
from uniover_agent.contracts.pc_screen_get_v1 import PcScreenGetV1Message
from uniover_agent.core.pc.absolute import layout_print
from uniover_agent.core.pc.lan import ExtraRanges, parse_extra_range
from uniover_agent.core.pc.unlock_exchange import UNLOCK_CODES, UNLOCK_KINDS
from uniover_agent.ports.pc_direct import SCREEN_MAX_LIFETIME_SECONDS

_log = logging.getLogger(__name__)

CHUNK_BYTES = 16 * 1024
FRAME_TIMEOUT = 10
MAX_OFFER_BYTES = 128 * 1024
MAX_MESSAGE_CHARS = 4096
MAX_INVALID = 30
MARKER_BITS = 16
MARKER_CELL = 8
MONITOR_RECHECK_FRAMES = 30
MONITOR_RETRY_INTERVAL = 1.0
CURSOR_INTERVAL = 1 / 30
STATE_INTERVAL = 0.25
STOP_INTERVAL = 0.2
# Os estados que o PC avisa e em seguida encerra a sessão.
CLOSING_STATES = frozenset({STATE_LOCKED, STATE_STOPPED})
# Identificador SCTP (RFC 8831) das mensagens binárias: neste canal, só os pedaços de quadro.
BINARY_PROTOCOL = 53
FRAME_MAGIC = b"UOSF"
FRAME_VERSION = 1
# Cabeçalho de 16 bytes: magic, versão, flags (reservado), largura, altura, sequência, tamanho.
FRAME_HEADER = struct.Struct(">4sBBHHHI")


def _integer(value: Any, minimum: int, maximum: int) -> int:
    if not isinstance(value, int) or isinstance(value, bool) or not minimum <= value <= maximum:
        raise ValueError("Valor numérico inválido.")
    return value


@dataclass(frozen=True)
class Offer:
    sdp: str
    token: str
    token_ttl: int
    lifetime: int
    # As faixas extras (CIDR) que o pai já validou, usadas na coleta e na checagem de endereços.
    extra_ranges: tuple[str, ...] = ()
    # A visualização que as renovações repetem (32 hexadecimais).
    viewing: str | None = None
    device_name: str | None = None

    @classmethod
    def parse(cls, line: bytes) -> Offer:
        data = json.loads(line)
        if not isinstance(data, dict):
            raise ValueError("Oferta inválida.")
        sdp, token = data.get("sdp"), data.get("token")
        if (
            not isinstance(sdp, str)
            or not isinstance(token, str)
            or not token
            or not token.isascii()
        ):
            raise ValueError("Oferta inválida.")
        raw_ranges = data.get("extraRanges", [])
        if not isinstance(raw_ranges, list) or not all(isinstance(r, str) for r in raw_ranges):
            raise ValueError("Oferta inválida.")
        viewing = data.get("viewing")
        device_name = data.get("deviceName")
        # Vai ao nome de um objeto do Windows: só o formato exato passa.
        if viewing is not None and not is_viewing_id(viewing):
            raise ValueError("Oferta inválida.")
        return cls(
            sdp,
            token,
            _integer(data.get("tokenTtlSeconds"), 1, SCREEN_MAX_LIFETIME_SECONDS),
            _integer(data.get("maxLifetimeSeconds"), 1, SCREEN_MAX_LIFETIME_SECONDS),
            tuple(raw_ranges),
            viewing,
            device_name if isinstance(device_name, str) else None,
        )


@dataclass(frozen=True)
class FrameRequest:
    width: int
    fps: int
    marker: int
    reset: bool
    # Id anunciado em `s.mon`; `None` é o monitor principal.
    monitor: int | None = None
    # Retângulo virtual (esquerda, topo, direita, base) resolvido pela sessão; fora do protocolo.
    area: tuple[int, int, int, int] | None = None

    @classmethod
    def parse(cls, message: dict[str, Any]) -> FrameRequest:
        """Valida o `s.get` contra o modelo gerado do contrato; o erro não carrega o conteúdo."""
        try:
            validated = PcScreenGetV1Message.model_validate(message)
        except ValidationError:
            raise ValueError("Pedido de quadro inválido.") from None
        monitor = validated.monitor
        return cls(
            validated.width,
            validated.fps,
            validated.marker,
            validated.reset,
            monitor if isinstance(monitor, int) else None,
        )


SECURE_CAPTURE_RETRY_SECONDS = 0.05
# Quanto uma recusa passageira do ajudante pode durar antes de a tela fechar como bloqueada. A troca
# do relógio para a senha na tela de bloqueio passa disso raramente; fechar custa uma reabertura
# inteira no celular. Bem abaixo do prazo de um quadro no celular (10 s).
SECURE_CAPTURE_PATIENCE_SECONDS = 2.0
# Com a trava ligada (ADR 0041), quanto o quadro espera a confirmação do dono: a liberação só
# alcança a tela se este processo ainda existe. Também abaixo do prazo de um quadro.
UNLOCK_PATIENCE_SECONDS = 6.0
UNLOCK_RETRY_SECONDS = 0.25
MAX_COMMAND_BYTES = 4096


class DesktopLockedError(RuntimeError):
    """O desktop de entrada deixou de ser o do usuário."""


class DesktopUnlockRequiredError(DesktopLockedError):
    """O ajudante responde, mas a trava espera a confirmação do dono. O contrato da tela não tem
    esse estado: o app recebe `locked`."""


@dataclass(frozen=True)
class Capture:
    """Um recorte já reduzido. `jpeg` é `None` quando o CRC32 é igual ao do quadro anterior."""

    crc: int
    width: int
    height: int
    jpeg: bytes | None


def frame_header(capture: Capture, sequence: int) -> bytes:
    if capture.jpeg is None:
        raise ValueError("Quadro sem imagem.")
    return FRAME_HEADER.pack(
        FRAME_MAGIC,
        FRAME_VERSION,
        0,
        capture.width,
        capture.height,
        sequence & 0xFFFF,
        len(capture.jpeg),
    )


def encode_frame(
    image: Image.Image, request: FrameRequest, previous_crc: int | None = None
) -> Capture:
    image = image.convert("RGB")
    if image.width > request.width:
        height = max(1, round(image.height * request.width / image.width))
        image = image.resize((request.width, height), Image.Resampling.BOX)
    # O CRC cobre só o recorte, antes da marca de medição, que muda a cada pedido.
    # As dimensões entram na semente: os mesmos bytes em 1920x1080 e 1080x1920 diferem.
    crc = zlib.crc32(image.tobytes(), zlib.crc32(struct.pack(">HH", image.width, image.height)))
    if request.marker == 0 and not request.reset and crc == previous_crc:
        return Capture(crc, image.width, image.height, None)
    if request.marker:
        marker = ImageDraw.Draw(image)
        for bit in range(MARKER_BITS):
            x = bit * MARKER_CELL
            tone = 255 if request.marker & (1 << bit) else 0
            marker.rectangle((x, 0, x + MARKER_CELL - 1, MARKER_CELL - 1), fill=(tone, tone, tone))
    with BytesIO() as output:
        image.save(output, format="JPEG", quality=60)
        return Capture(crc, image.width, image.height, output.getvalue())


def capture_frame(request: FrameRequest, previous_crc: int | None = None) -> Capture:
    if not _on_user_desktop():
        return _capture_secure(request, previous_crc)
    try:
        return _capture_local(request, previous_crc)
    except OSError:
        # Bloqueio ou UAC entre a leitura do desktop e a captura: o quadro vem do ajudante.
        if _on_user_desktop():
            raise
        return _capture_secure(request, previous_crc)


def _on_user_desktop() -> bool:
    from uniover_agent.adapters.pc_windows import _input_desktop_name  # noqa: PLC0415

    desktop = _input_desktop_name()
    return desktop is not None and desktop.lower() == USER_DESKTOP


def _capture_local(request: FrameRequest, previous_crc: int | None = None) -> Capture:
    # O modo DPI do processo fornece pixels físicos.
    if request.area is not None:
        # Com `all_screens`, o recorte usa o retângulo virtual: monitores à esquerda ou acima do
        # principal têm origem negativa.
        with ImageGrab.grab(bbox=request.area, all_screens=True) as image:
            return encode_frame(image, request, previous_crc)
    # O monitor principal sempre começa em (0, 0).
    metrics = ctypes.windll.user32.GetSystemMetrics
    with ImageGrab.grab(bbox=(0, 0, metrics(0), metrics(1))) as image:
        return encode_frame(image, request, previous_crc)


def _capture_secure(  # noqa: PLR0913 - pontos de troca para os testes
    request: FrameRequest,
    previous_crc: int | None,
    client: Callable[[], Any] | None = None,
    pause: Callable[[float], None] = sleep,
    local: Callable[[FrameRequest, int | None], Capture] | None = None,
    *,
    clock: Callable[[], float] = monotonic,
    patience: float = SECURE_CAPTURE_PATIENCE_SECONDS,
) -> Capture:
    """Tela de bloqueio, UAC ou Ctrl+Alt+Del: o quadro vem do ajudante do serviço do desktop seguro
    (ADR 0036). Sem ele, `DesktopLockedError`, como antes. Uma recusa passageira do ajudante (limite
    de taxa, captura falha na troca de desktop) é tentada de novo por até `patience` segundos, para
    não fechar a tela à toa: fechar obriga o celular a reabrir a tela, um travamento visível."""
    from uniover_agent.adapters import secure_desktop_client  # noqa: PLC0415

    broker = (client or secure_desktop_client.shared_client)()
    if broker is None:
        raise DesktopLockedError
    if request.area is not None:
        left, top, right, bottom = request.area
    else:
        metrics = ctypes.windll.user32.GetSystemMetrics
        left, top, right, bottom = 0, 0, metrics(0), metrics(1)
    shot = None
    local_error: OSError | None = None
    started = clock()
    deadline = started + patience
    while True:
        try:
            shot = broker.capture((left, top, right, bottom))
            break
        except secure_desktop_client.BrokerUserDesktopError:
            # Desbloqueado entre a leitura do desktop e o pedido: o agente captura sozinho. Se o
            # desktop voltou a ser o seguro nesse meio-tempo, a captura local falha: tenta de novo.
            try:
                return (local or _capture_local)(request, previous_crc)
            except OSError as exc:
                local_error = exc
                _log.info(
                    "captura local falhou após o ajudante apontar o desktop do usuário (%s)",
                    type(exc).__name__,
                )
        except secure_desktop_client.BrokerBusyError:
            pass
        except secure_desktop_client.BrokerUnlockRequiredError:
            if clock() >= started + UNLOCK_PATIENCE_SECONDS:
                raise DesktopUnlockRequiredError from None
            pause(UNLOCK_RETRY_SECONDS)
            deadline = clock() + patience  # liberada, uma recusa passageira ainda tem a folga dela
            continue
        if clock() >= deadline:
            # A última falha da captura local fica como causa: o log não é o único rastro dela.
            raise DesktopLockedError from local_error
        pause(SECURE_CAPTURE_RETRY_SECONDS)
    if shot is None:
        raise DesktopLockedError
    width, height, pixels = shot
    image = Image.frombytes("RGB", (width, height), pixels)
    return encode_frame(image, request, previous_crc)


class _MemoryCounters(ctypes.Structure):
    _fields_ = [
        ("cb", wintypes.DWORD),
        ("faults", wintypes.DWORD),
        ("sizes", ctypes.c_size_t * 8),
        ("private_usage", ctypes.c_size_t),
    ]


def private_bytes() -> int:
    kernel = ctypes.windll.kernel32
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    read = ctypes.windll.psapi.GetProcessMemoryInfo
    read.argtypes = (wintypes.HANDLE, ctypes.POINTER(_MemoryCounters), wintypes.DWORD)
    counters = _MemoryCounters()
    counters.cb = ctypes.sizeof(counters)
    if not read(kernel.GetCurrentProcess(), ctypes.byref(counters), counters.cb):
        raise OSError("Falha ao medir a memória privada.")
    return int(counters.private_usage)


# A sinalização à bandeja: entrega a consulta "por que a visualização tem de parar?" (`STOP_OWNER`
# quando o dono mandou, `STOP_TRAY` quando o ícone sumiu, `None` enquanto segue; o contexto entrega
# `None` se não há o que consultar).
Viewing = Callable[[], AbstractAsyncContextManager[Callable[[], str | None] | None]]


class ScreenIndicatorError(RuntimeError):
    """Falha ao ativar o indicador obrigatório de visualização."""


@dataclass(frozen=True)
class Probes:
    """Leituras opcionais do desktop; sem elas a sessão só envia quadros."""

    monitors: Callable[[], list[Monitor]] | None = None
    cursor: Callable[[], tuple[int, int] | None] | None = None
    state: Callable[[], str] | None = None


def monitors_message(monitors: list[Monitor]) -> dict[str, Any]:
    return {
        "k": "s.mon",
        "monitors": [
            {
                "id": m.id,
                "width": m.width,
                "height": m.height,
                "primary": m.primary,
                "x": m.left,
                "y": m.top,
            }
            for m in monitors
        ],
        # A impressão do arranjo, que o toque na imagem devolve (`l`): o agente confere na
        # hora do toque que os monitores ainda são estes.
        "layout": layout_print(monitors),
    }


def stat_message(size: int, cpu_seconds: float, elapsed: float, peak: int) -> dict[str, Any]:
    return {
        "k": "s.stat",
        "bytes": size,
        "cpu": 100 * cpu_seconds / elapsed if elapsed > 0 else None,
        "privateMB": peak / 1_000_000,
    }


def drop_waiting_frames(channel: Any) -> bool:
    """Descarta os pedaços de quadro que o canal ainda não entregou; os textos ficam na fila.

    O `aiortc` não oferece isto, então a função lê as filas internas dele. O pedaço que já começou
    a sair é abandonado (RFC 3758): não é retransmitido, e o outro lado o pula e recebe o que vem
    depois. Devolve `False`, sem garantia de descarte, se a biblioteca mudar ou se o outro lado não
    souber pular.
    """
    try:
        sctp = channel.transport
        queue = sctp._data_channel_queue
        waiting = [item for item in queue if item[0] is channel and item[1] == BINARY_PROTOCOL]
        started = [
            chunk
            for chunk in chain(sctp._sent_queue, sctp._outbound_queue)
            if chunk.stream_id == channel.id and chunk.protocol == BINARY_PROTOCOL
        ]
        if started and not sctp._remote_partial_reliability:
            return False
        for item in waiting:
            queue.remove(item)
            channel._addBufferedAmount(-len(item[2]))
        for chunk in started:
            chunk._abandoned = True
            chunk._retransmit = False
            sctp._flight_size_decrease(chunk)
        if started:
            # O próximo envio (o aviso) leva junto a ordem de pular.
            sctp._update_advanced_peer_ack_point()
    except Exception as exc:
        _log.warning("não consegui descartar os quadros em espera: %s", type(exc).__name__)
        return False
    return True


class ScreenSession:
    def __init__(self, offer: Offer) -> None:
        started = monotonic()
        self.token = offer.token
        self.auth_deadline = started + offer.token_ttl
        self.deadline = started + offer.lifetime
        # Revalida cada faixa recebida do pai (defesa em profundidade): o que não passa na regra
        # estrita não abre nada aqui, mesmo que a mensagem diga o contrário.
        self.extra_ranges: ExtraRanges = tuple(
            net for net in map(parse_extra_range, offer.extra_ranges) if net is not None
        )
        self.authorized = False
        self.invalid = 0
        self.peer: Any = None
        self.channel: Any = None
        self.closed = asyncio.Event()
        self.tray_failure: dict[str, str] | None = None
        # O aviso `stopped` do dono saiu para o app (o agente então solta o pedido de parar).
        self.stop_delivered = False
        self.ready = asyncio.Event()
        self.buffer_low = asyncio.Event()
        self.requests: asyncio.Queue[FrameRequest] = asyncio.Queue(maxsize=1)
        self.crc: int | None = None
        self.sequence = 0
        self.state = STATE_OK
        # O aviso de um estado que encerra a sessão já saiu (ou desistiu de sair).
        self.closing_notice = asyncio.Event()
        # O aviso de encerramento saiu da fila de envio do canal.
        self.closing_sent = False
        self.monitors: list[Monitor] = []
        self.read_monitors: Callable[[], list[Monitor]] | None = None
        self.frames_since_refresh = 0
        self.monitor_retry_at: float | None = None

    async def answer(self, sdp: str) -> str:
        prepared = prepare_offer(sdp, self.extra_ranges)
        aiortc = await load_aiortc()
        peer = aiortc.RTCPeerConnection(aiortc.RTCConfiguration(iceServers=[]))
        self.peer = peer
        peer.on("connectionstatechange", self.on_state)
        peer.on("datachannel", self.adopt)
        await peer.setRemoteDescription(aiortc.RTCSessionDescription(sdp=prepared, type="offer"))
        return await create_local_answer(peer, self.extra_ranges)

    def on_state(self) -> None:
        if self.peer.connectionState in {"closed", "failed", "disconnected"} or (
            self.peer.connectionState == "connected"
            and not remote_is_lan(self.peer, self.extra_ranges)
        ):
            self.closed.set()

    def adopt(self, channel: Any) -> None:
        if (
            self.channel is not None
            or channel.label != "screen"
            or not channel.ordered
            or channel.maxRetransmits is not None
            or channel.maxPacketLifeTime is not None
        ):
            channel.close()
            return
        self.channel = channel
        channel.on("message", self.on_message)
        channel.on("close", self.closed.set)
        channel.on("bufferedamountlow", self.buffer_low.set)

    def on_message(self, message: Any) -> None:
        if self.closed.is_set():
            return
        try:
            if not isinstance(message, str) or len(message) > MAX_MESSAGE_CHARS:
                raise ValueError
            data = json.loads(message)
            if not isinstance(data, dict):
                raise ValueError
            if not self.authorized:
                if data.get("k") == "auth":
                    self.authenticate(data.get("token"))
                    return
                raise ValueError
            request = FrameRequest.parse(data)
            self.requests.put_nowait(request)
        except ValueError, RecursionError, asyncio.QueueFull:
            self.reject_request()

    def authenticate(self, token: Any) -> None:
        if (
            self.peer.connectionState != "connected"
            or not remote_is_lan(self.peer, self.extra_ranges)
            or monotonic() >= self.auth_deadline
            or not isinstance(token, str)
            or not token.isascii()
            or not hmac.compare_digest(self.token, token)
        ):
            self.closed.set()
            return
        self.authorized = True
        self.token = ""
        self.ready.set()

    def send(self, data: str | bytes) -> bool:
        """Devolve se o dado foi entregue ao canal."""
        # O estado pode mudar antes de o evento de fechamento chegar.
        if self.channel.readyState == "open":
            self.channel.send(data)
            return True
        self.closed.set()
        return False

    def send_json(self, data: dict[str, Any]) -> bool:
        return self.send(json.dumps(data))

    async def stream(
        self,
        capture: Callable[[FrameRequest, int | None], Capture],
        memory: Callable[[], int],
        viewing: Viewing,
        probes: Probes | None = None,
    ) -> None:
        async with asyncio.timeout_at(min(self.auth_deadline, monotonic() + FRAME_TIMEOUT)):
            await self.ready.wait()
        if self.closed.is_set():
            return
        async with contextlib.AsyncExitStack() as stack:
            try:
                stop_requested = await stack.enter_async_context(viewing())
            except Exception as exc:
                raise ScreenIndicatorError("Não foi possível ativar o indicador da tela.") from exc
            if stop_requested is None:
                await self.send_frames(capture, memory, probes)
                return
            # A consulta vem antes do primeiro quadro: a renovação de uma visualização parada só
            # avisa o app.
            frames: asyncio.Task[None] | None = None
            try:
                while not self.closed.is_set():
                    try:
                        stop = stop_requested()
                    except Exception as exc:
                        self.tray_failure = _failure(TRAY_UNAVAILABLE, exc)
                        stop = STOP_TRAY
                    if stop == STOP_OWNER:
                        # Nenhum quadro sai depois do pedido do dono; o aviso sai e o canal fecha.
                        if frames is not None:
                            frames.cancel()
                            await asyncio.gather(frames, return_exceptions=True)
                        # Com o canal já fechando, nada sai: o pedido continua para a renovação.
                        self.stop_delivered = await self.report_state(STATE_STOPPED)
                        return
                    if stop:
                        self.closed.set()
                        return
                    if frames is None:
                        frames = asyncio.create_task(self.send_frames(capture, memory, probes))
                    done, _ = await asyncio.wait((frames,), timeout=STOP_INTERVAL)
                    if done:
                        frames.result()
                        return
            finally:
                if frames is not None:
                    frames.cancel()
                    await asyncio.gather(frames, return_exceptions=True)

    async def report_state(self, state: str) -> bool:
        """Avisa só quando o estado muda; o bloqueio e a parada pelo dono encerram a sessão depois
        do aviso sair.

        Devolve se o aviso de `state` foi entregue ao canal, nesta chamada ou, para um estado que
        encerra a sessão, na de outro chamador. O aviso de encerramento só conta após a
        drenagem do canal.

        Na parada pelo dono, os quadros ainda em espera são descartados antes do aviso. Se não der
        para descartar, a sessão fecha sem o aviso: o pedido continua para a renovação.
        """
        if state == STATE_STOPPED and self.sequence and not drop_waiting_frames(self.channel):
            self.closed.set()
            return False
        if state == self.state:
            if state in CLOSING_STATES:
                # Outro chamador já tentou o aviso: espera a drenagem dele terminar.
                await self.closing_notice.wait()
                return self.closing_sent
            return False
        if self.state in CLOSING_STATES:
            # A sessão já está fechando por outro motivo, que já foi avisado.
            await self.closing_notice.wait()
            return False
        self.state = state
        sent = False
        try:
            sent = self.send_json({"k": "s.state", "state": state})
            if state in CLOSING_STATES:
                if sent:
                    try:
                        async with asyncio.timeout(1):
                            await self.wait_buffer(0)
                    except TimeoutError:
                        sent = False
                self.closing_sent = sent
                self.closed.set()
        finally:
            if state in CLOSING_STATES:
                self.closing_notice.set()
        return sent

    async def watch_state(self, read: Callable[[], str]) -> None:
        while not self.closed.is_set():
            # Com o PC bloqueado, a leitura espera a tranca que a liberação segura no pipe.
            state = await _read_off_loop(read)
            if self.closed.is_set():
                return
            await self.report_state(state)
            await asyncio.sleep(STATE_INTERVAL)

    async def watch_cursor(self, read: Callable[[], tuple[int, int] | None]) -> None:
        last = None
        while not self.closed.is_set():
            position = read()
            # Com o canal cheio de quadro, a posição é descartada: a próxima leitura é mais nova.
            if (
                position is not None
                and position != last
                and self.channel.bufferedAmount <= 4 * CHUNK_BYTES
            ):
                last = position
                self.send_json({"k": "s.cur", "x": position[0], "y": position[1]})
            await asyncio.sleep(CURSOR_INTERVAL)

    async def send_frames(
        self,
        capture: Callable[[FrameRequest, int | None], Capture],
        memory: Callable[[], int],
        probes: Probes | None = None,
    ) -> None:
        probes = probes or Probes()
        # A lista é lida antes do primeiro quadro e relida de tempos em tempos (frame_loop).
        self.read_monitors = probes.monitors
        self.monitors = []
        await self.refresh_monitors()
        watchers = [
            asyncio.create_task(watcher)
            for watcher in (
                self.watch_monitors() if probes.monitors else None,
                self.watch_state(probes.state) if probes.state else None,
                self.watch_cursor(probes.cursor) if probes.cursor else None,
            )
            if watcher is not None
        ]
        try:
            await self.frame_loop(capture, memory)
        finally:
            for watcher in watchers:
                watcher.cancel()
            await asyncio.gather(*watchers, return_exceptions=True)

    async def watch_monitors(self) -> None:
        """Com a lista vazia, tenta de novo: o receptor só pede quadro depois do `s.mon`."""
        while not self.closed.is_set() and not self.monitors:
            await asyncio.sleep(MONITOR_RETRY_INTERVAL)
            await self.refresh_monitors()

    def announce_monitors(self) -> None:
        # O contrato exige de 1 a 16 monitores: sem nenhum, não há o que anunciar.
        monitors = cap_monitors(self.monitors)
        if not monitors:
            return
        self.send_json(monitors_message(monitors))

    async def refresh_monitors(self) -> None:
        """Relê o layout; se mudou, troca a lista e avisa o receptor."""
        if self.read_monitors is None:
            return
        if self.monitor_retry_at is not None and monotonic() < self.monitor_retry_at:
            return
        try:
            current = await asyncio.to_thread(self.read_monitors)
        except OSError:
            self.monitor_retry_at = monotonic() + MONITOR_RETRY_INTERVAL
            return
        current = cap_monitors(current)
        if not current:
            # Leitura vazia (monitores desligando, sessão trocando): mantém a lista anunciada.
            self.monitor_retry_at = monotonic() + MONITOR_RETRY_INTERVAL
            return
        self.monitor_retry_at = None
        self.frames_since_refresh = 0
        if current != self.monitors:
            self.monitors = current
            self.announce_monitors()

    def resolve_monitor(self, request: FrameRequest) -> FrameRequest | None:
        """Preenche o retângulo do monitor pedido; `None` se o id não foi anunciado.

        Sem monitor pedido a captura segue no caminho do monitor principal, sem área.
        """
        if request.monitor is None:
            return request
        chosen = next((m for m in self.monitors if m.id == request.monitor), None)
        return None if chosen is None else replace(request, area=chosen.area)

    def reject_request(self) -> None:
        self.invalid += 1
        if self.invalid >= MAX_INVALID:
            self.closed.set()

    async def frame_loop(
        self, capture: Callable[[FrameRequest, int | None], Capture], memory: Callable[[], int]
    ) -> None:
        start, cpu, peak = monotonic(), process_time(), 0
        last_capture = 0.0
        while not self.closed.is_set():
            async with asyncio.timeout(FRAME_TIMEOUT):
                request = await self.requests.get()
                self.frames_since_refresh += 1
                resolved = self.resolve_monitor(request)
                if resolved is None or self.frames_since_refresh >= MONITOR_RECHECK_FRAMES:
                    # Id desconhecido ou layout possivelmente antigo: relê antes de decidir.
                    await self.refresh_monitors()
                    resolved = self.resolve_monitor(request)
                if resolved is None:
                    self.reject_request()
                    continue
                request = resolved
                await asyncio.sleep(max(0, last_capture + 1 / request.fps - monotonic()))
                last_capture = monotonic()
                if request.reset:
                    start, cpu, peak = last_capture, process_time(), 0
                try:
                    shot = await asyncio.to_thread(capture, request, self.crc)
                except DesktopLockedError as exc:
                    if isinstance(exc, DesktopUnlockRequiredError):
                        _log.info("tela fechada: a trava espera a confirmação do dono")
                    await self.report_state(STATE_LOCKED)
                    return
                # Com marca, o receptor exibe pixels diferentes do recorte: não serve de base.
                self.crc = None if request.marker else shot.crc
                peak = max(peak, memory())
                if self.closed.is_set():
                    return
                if shot.jpeg is None:
                    self.send_json({"k": "s.same", "crc": shot.crc})
                    continue
                self.sequence += 1
                payload = frame_header(shot, self.sequence) + shot.jpeg
                if request.marker:
                    # Só a medição pede a marca; ela também recebe o custo do processo.
                    elapsed = monotonic() - start
                    self.send_json(stat_message(len(payload), process_time() - cpu, elapsed, peak))
                for offset in range(0, len(payload), CHUNK_BYTES):
                    await self.wait_buffer(4 * CHUNK_BYTES - 1)
                    if self.closed.is_set():
                        return
                    self.send(payload[offset : offset + CHUNK_BYTES])
                await self.wait_buffer(0)

    async def wait_buffer(self, threshold: int) -> None:
        self.channel.bufferedAmountLowThreshold = threshold
        if self.channel.bufferedAmount > threshold:
            self.buffer_low.clear()
            await self.buffer_low.wait()

    async def run(
        self,
        offer: Offer,
        pipe_closed: asyncio.Event,
        reply: Callable[[dict[str, str]], None],
        viewing: Viewing,
        probes: Probes | None = None,
    ) -> None:
        async def connect_and_stream() -> None:
            # Prazo para a negociação do SDP (handshake).
            try:
                async with asyncio.timeout_at(self.deadline):
                    reply({"sdp": await self.answer(offer.sdp)})
            except TimeoutError:
                # Prazo da sessão vencido durante a negociação do SDP: avisa o pai.
                reply(
                    {
                        "error": "Tempo limite da negociação de tela excedido.",
                        "code": "init_timeout",
                    }
                )
                return
            except Exception as exc:
                _log.error("falha ao processar oferta SDP: %s", type(exc).__name__)
                code = "sdp_syntax" if isinstance(exc, (ValueError, TypeError)) else "sdp_failed"
                reply({"error": "Não foi possível aceitar a oferta da tela.", "code": code})
                return

            # Prazo para a transmissão de quadros (streaming).
            try:
                async with asyncio.timeout_at(self.deadline):
                    probes_instance = (
                        Probes(list_monitors, read_cursor, read_state) if probes is None else probes
                    )
                    await self.stream(
                        capture_frame,
                        private_bytes,
                        viewing,
                        probes_instance,
                    )
            except TimeoutError:
                # Prazo da sessão vencido durante o streaming: fim normal, sem erro.
                return
            except ScreenIndicatorError as exc:
                reply(_failure(TRAY_UNAVAILABLE, exc))
            except Exception as exc:
                reply(_failure("capture_error", exc))
                self.closed.set()
                raise

        tasks = [
            asyncio.create_task(connect_and_stream()),
            asyncio.create_task(pipe_closed.wait()),
            asyncio.create_task(self.closed.wait()),
        ]
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                # Só falha real chega aqui: os prazos já foram tratados em `connect_and_stream`.
                task.result()
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            try:
                if self.tray_failure is not None:
                    reply(self.tray_failure)
                if self.stop_delivered:
                    reply({"k": STOP_DELIVERED})
            finally:
                if self.peer is not None:
                    await self.peer.close()


async def _read_off_loop(read: Callable[[], str]) -> str:
    """Numa thread daemon, não no executor do laço: o encerramento não espera uma leitura presa."""
    result: Future[str] = Future()

    def call() -> None:
        if not result.set_running_or_notify_cancel():
            return
        try:
            result.set_result(read())
        except Exception as exc:
            result.set_exception(exc)

    Thread(target=call, daemon=True).start()
    return await asyncio.wrap_future(result)


def _failure(code: str, exc: Exception) -> dict[str, str]:
    data = {
        "k": "error",
        "code": code,
        "error": "Falha no worker de tela.",
        "exception_type": type(exc).__name__,
    }
    frame = exc.__traceback__
    if frame is not None:
        while frame.tb_next is not None:
            frame = frame.tb_next
        data["file"] = ntpath.basename(frame.tb_frame.f_code.co_filename)
        data["line"] = str(frame.tb_lineno)
    return data


def answer_unlock(
    line: bytes,
    reply: Callable[[dict[str, Any]], None],
    client: Callable[[], Any] | None = None,
) -> None:
    """Um pedido do processo do agente sobre a liberação da tela de bloqueio: os códigos das
    conexões deste processo, ou as provas deles. Nada daqui vai para o registro."""
    from uniover_agent.adapters import secure_desktop_client  # noqa: PLC0415

    values: list[Any] = []
    try:
        data = json.loads(line)
        kind = data["k"]
        if kind not in UNLOCK_KINDS:
            return
        broker = (client or secure_desktop_client.shared_client)()
        if broker is not None and kind == UNLOCK_CODES:
            values = broker.unlock_codes(frames=True)
        elif broker is not None:
            values = broker.unlock_present(data["proofs"])
    except ValueError, TypeError, KeyError, RecursionError:
        return
    reply({"k": kind, "id": data.get("id"), "values": values})


def _read_pipe(
    loop: asyncio.AbstractEventLoop,
    offer: asyncio.Future[bytes],
    closed: asyncio.Event,
    command: Callable[[bytes], None] = lambda _line: None,
) -> None:
    # Leitura crua em thread daemon evita esperar pelo pai no encerramento do loop.
    buffer = bytearray()
    try:
        while len(buffer) <= MAX_OFFER_BYTES:
            chunk = os.read(sys.stdin.fileno(), 4096)
            if not chunk:
                break
            buffer.extend(chunk)
            newline = buffer.find(b"\n")
            if 0 <= newline <= MAX_OFFER_BYTES:
                loop.call_soon_threadsafe(offer.set_result, bytes(buffer[:newline]))
                # Depois da oferta vêm só os pedidos de liberação, um por linha; o EOF do pai
                # encerra a sessão.
                del buffer[: newline + 1]
                while chunk:
                    *lines, rest = buffer.split(b"\n")
                    buffer = rest if len(rest) <= MAX_COMMAND_BYTES else bytearray()
                    for line in lines:
                        command(bytes(line))
                    chunk = os.read(sys.stdin.fileno(), 4096)
                    buffer.extend(chunk)
                break
    except OSError:
        pass
    finally:
        if not loop.is_closed():
            loop.call_soon_threadsafe(closed.set)


def _post(
    loop: asyncio.AbstractEventLoop,
    reply: Callable[[dict[str, Any]], None],
    data: dict[str, Any],
) -> None:
    with contextlib.suppress(RuntimeError):  # o laço já fechou: ninguém espera a resposta
        loop.call_soon_threadsafe(reply, data)


async def _run_worker(reply: Callable[[dict[str, Any]], None]) -> None:
    loop = asyncio.get_running_loop()
    raw: asyncio.Future[bytes] = loop.create_future()
    closed = asyncio.Event()

    # A resposta sai pelo laço, como as outras: duas threads não misturam linhas na saída.
    def answer(line: bytes) -> None:
        answer_unlock(line, lambda data: _post(loop, reply, data))

    Thread(target=_read_pipe, args=(loop, raw, closed, answer), daemon=True).start()

    startup = asyncio.create_task(closed.wait())
    try:
        await asyncio.wait(
            (raw, startup), timeout=FRAME_TIMEOUT, return_when=asyncio.FIRST_COMPLETED
        )
        if not raw.done() or closed.is_set():
            return
        try:
            offer = Offer.parse(raw.result())
        except ValueError, RecursionError:
            reply({"error": "Oferta inválida.", "code": "invalid_offer"})
            return
        # Antes de responder o SDP: a recusa chega ao app como erro, não como um canal que cai.
        if not tray_alive():
            reply({"error": "O ícone do UniOver não está aberto.", "code": TRAY_UNAVAILABLE})
            return
        user = ctypes.windll.user32
        user.SetProcessDpiAwarenessContext.argtypes = (ctypes.c_void_p,)
        if not user.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4)):
            reply(
                {
                    "error": "Não foi possível habilitar as coordenadas físicas da tela.",
                    "code": "dpi_failed",
                }
            )
            return
        indicator = partial(screen_indicator, offer.viewing, device_name=offer.device_name)
        await ScreenSession(offer).run(offer, closed, reply, indicator)
    finally:
        startup.cancel()


async def main() -> None:
    reported_error = False

    def reply(data: dict[str, Any]) -> None:
        nonlocal reported_error
        print(json.dumps(data), flush=True)
        reported_error = reported_error or "error" in data

    try:
        await _run_worker(reply)
    except Exception as exc:
        if not reported_error:
            with contextlib.suppress(OSError):
                reply(_failure("unknown", exc))
        raise SystemExit(1) from None


if __name__ == "__main__":
    asyncio.run(main())
