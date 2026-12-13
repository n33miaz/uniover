r"""Ponte para o desktop seguro (ADR 0033): protocolo, regras do ajudante e do serviço, sem Win32.

O serviço `UniOverDesktop` (LocalSystem) mantém um ajudante na sessão do console, no desktop de
entrada. O agente do usuário fala com ele por um pipe local (`\\.\pipe\UniOverDesktop-<sessão>`) só
quando o Windows recusa a entrada ou a captura porque o desktop de entrada não é o do usuário (tela
de bloqueio, UAC, Ctrl+Alt+Del). Aqui ficam as partes testáveis sem Windows:

- quadros: `u32 tamanho do JSON` + `u32 tamanho do corpo` + JSON UTF-8 + corpo binário;
- pedidos: `hello` (versão e segredo, sempre o primeiro), `state`, `input` e `capture`;
- `BrokerSession`: o que o ajudante faz com cada pedido (nunca age no desktop do usuário);
- `DesktopTracker`: troca a thread do ajudante para o desktop de entrada quando ele muda;
- `HelperSupervisor`: quando o serviço lança, mantém ou derruba o ajudante;
- `RateLimiter` e `AuditCounters`: limites por segundo e a contagem que vai para o log.
"""

import json
import math
import re
import struct
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Final, Literal

PROTOCOL_VERSION: Final = 1
SECRET_BYTES: Final = 32
HEADER: Final = struct.Struct("<II")
MAX_JSON_BYTES: Final = 64 * 1024
# Um quadro bruto RGB de 7680x4320 cabe com folga.
MAX_BODY_BYTES: Final = 7680 * 4320 * 3
MAX_EVENTS: Final = 256
MAX_CAPTURE_SIDE: Final = 16384
COORD_LIMIT: Final = 1 << 20
USER_DESKTOP: Final = "default"
# Sessão "nenhuma" de `WTSGetActiveConsoleSessionId` (troca de usuário em andamento).
NO_SESSION: Final = 0xFFFFFFFF

# Flags que o `SendInput` do agente usa (`MOUSEEVENTF_*` e `KEYEVENTF_*`); o resto é recusado.
MOUSE_FLAGS: Final = 0x0001 | 0x0002 | 0x0004 | 0x0008 | 0x0010 | 0x0020 | 0x0040 | 0x0080
MOUSE_FLAGS_ALL: Final = MOUSE_FLAGS | 0x0100 | 0x0800 | 0x1000 | 0x2000 | 0x4000 | 0x8000
KEYBOARD_FLAGS: Final = 0x0001 | 0x0002 | 0x0004 | 0x0008

Op = Literal["hello", "state", "input", "capture"]
ERROR_PROTOCOL: Final = "protocol"
ERROR_AUTH: Final = "auth"
ERROR_VERSION: Final = "version"
ERROR_USER_DESKTOP: Final = "user_desktop"
ERROR_NO_DESKTOP: Final = "no_desktop"
ERROR_RATE: Final = "rate"
ERROR_FAILED: Final = "failed"


class ProtocolError(Exception):
    """Quadro ou pedido fora do formato: a conexão é fechada."""


class UserDesktopError(Exception):
    """O desktop de entrada voltou a ser o do usuário antes de o ajudante agir."""


# ---------------------------------------------------------------------------------------------
# Quadros
# ---------------------------------------------------------------------------------------------


def encode_message(header: Mapping[str, Any], body: bytes = b"") -> bytes:
    raw = json.dumps(header, separators=(",", ":"), ensure_ascii=True).encode("ascii")
    if len(raw) > MAX_JSON_BYTES or len(body) > MAX_BODY_BYTES:
        raise ProtocolError("mensagem grande demais")
    return HEADER.pack(len(raw), len(body)) + raw + body


def read_message(
    read_exact: Callable[[int], bytes],
    *,
    max_json: int = MAX_JSON_BYTES,
    max_body: int = 0,
) -> tuple[dict[str, Any], bytes]:
    """Lê um quadro. `read_exact(n)` devolve exatamente `n` bytes ou levanta `EOFError`.

    O corpo binário é recusado por padrão; quem espera um corpo passa `MAX_BODY_BYTES`.
    """
    json_len, body_len = HEADER.unpack(_exact(read_exact, HEADER.size))
    if json_len == 0 or json_len > max_json or body_len > max_body:
        raise ProtocolError("tamanho fora do limite")
    try:
        header = json.loads(_exact(read_exact, json_len).decode("utf-8"))
    except (UnicodeDecodeError, ValueError, RecursionError) as exc:
        raise ProtocolError("JSON inválido") from exc
    if not isinstance(header, dict):
        raise ProtocolError("JSON precisa ser um objeto")
    body = _exact(read_exact, body_len) if body_len else b""
    return header, body


def _exact(read_exact: Callable[[int], bytes], size: int) -> bytes:
    data = read_exact(size)
    if len(data) != size:
        raise EOFError
    return data


# ---------------------------------------------------------------------------------------------
# Pedidos
# ---------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class InputEvent:
    """Um evento de `SendInput`, como `adapters.pc_inputs.RawInput` (o ajudante converte)."""

    kind: Literal["mouse", "keyboard"]
    flags: int = 0
    dx: int = 0
    dy: int = 0
    data: int = 0
    vk: int = 0
    scan: int = 0

    def to_wire(self) -> list[int | str]:
        return [self.kind, self.flags, self.dx, self.dy, self.data, self.vk, self.scan]


def _int(value: object, low: int, high: int) -> int:
    if type(value) is not int or not low <= value <= high:
        raise ProtocolError("número fora do limite")
    return value


def parse_event(raw: object) -> InputEvent:
    if not isinstance(raw, list) or len(raw) != 7:  # noqa: PLR2004 - os sete campos do evento
        raise ProtocolError("evento fora do formato")
    kind = raw[0]
    if kind == "mouse":
        flags = _int(raw[1], 0, 0xFFFF)
        if flags & ~MOUSE_FLAGS_ALL:
            raise ProtocolError("flag de mouse desconhecida")
        return InputEvent(
            "mouse",
            flags,
            _int(raw[2], -COORD_LIMIT, COORD_LIMIT),
            _int(raw[3], -COORD_LIMIT, COORD_LIMIT),
            _int(raw[4], -(1 << 31), (1 << 31) - 1),
            _int(raw[5], 0, 0),
            _int(raw[6], 0, 0),
        )
    if kind == "keyboard":
        flags = _int(raw[1], 0, 0xFFFF)
        if flags & ~KEYBOARD_FLAGS:
            raise ProtocolError("flag de teclado desconhecida")
        return InputEvent(
            "keyboard",
            flags,
            _int(raw[2], 0, 0),
            _int(raw[3], 0, 0),
            _int(raw[4], 0, 0),
            _int(raw[5], 0, 0xFE),
            _int(raw[6], 0, 0xFFFF),
        )
    raise ProtocolError("tipo de evento desconhecido")


@dataclass(frozen=True)
class Hello:
    version: int
    secret: bytes


@dataclass(frozen=True)
class StateRequest:
    pass


@dataclass(frozen=True)
class InputRequest:
    events: tuple[InputEvent, ...]


@dataclass(frozen=True)
class CaptureRequest:
    left: int
    top: int
    right: int
    bottom: int


Request = Hello | StateRequest | InputRequest | CaptureRequest


def hello_message(secret: bytes) -> dict[str, Any]:
    return {"op": "hello", "v": PROTOCOL_VERSION, "secret": secret.hex()}


def input_message(events: Sequence[InputEvent]) -> dict[str, Any]:
    return {"op": "input", "events": [event.to_wire() for event in events]}


def capture_message(bbox: tuple[int, int, int, int]) -> dict[str, Any]:
    return {"op": "capture", "bbox": list(bbox)}


def parse_request(header: Mapping[str, Any]) -> Request:
    op = header.get("op")
    if op == "hello":
        version = _int(header.get("v"), 0, 0xFFFF)
        secret = header.get("secret")
        if not isinstance(secret, str) or len(secret) != SECRET_BYTES * 2:
            raise ProtocolError("segredo fora do formato")
        try:
            decoded = bytes.fromhex(secret)
        except ValueError as exc:
            raise ProtocolError("segredo fora do formato") from exc
        if len(decoded) != SECRET_BYTES:
            raise ProtocolError("segredo fora do formato")
        return Hello(version, decoded)
    if op == "state":
        return StateRequest()
    if op == "input":
        events = header.get("events")
        if not isinstance(events, list) or not 0 < len(events) <= MAX_EVENTS:
            raise ProtocolError("lote de eventos fora do limite")
        return InputRequest(tuple(parse_event(event) for event in events))
    if op == "capture":
        bbox = header.get("bbox")
        if not isinstance(bbox, list) or len(bbox) != 4:  # noqa: PLR2004 - esquerda, topo, direita, base
            raise ProtocolError("recorte fora do formato")
        left, top, right, bottom = (_int(value, -COORD_LIMIT, COORD_LIMIT) for value in bbox)
        width, height = right - left, bottom - top
        if not (0 < width <= MAX_CAPTURE_SIDE and 0 < height <= MAX_CAPTURE_SIDE):
            raise ProtocolError("recorte fora do limite")
        # Antes de capturar: um recorte que não cabe na resposta nem chega a ser alocado.
        if width * height * 3 > MAX_BODY_BYTES:
            raise ProtocolError("recorte fora do limite")
        return CaptureRequest(left, top, right, bottom)
    raise ProtocolError("operação desconhecida")


# ---------------------------------------------------------------------------------------------
# Limites e auditoria
# ---------------------------------------------------------------------------------------------


@dataclass
class RateLimiter:
    """Balde de fichas: `rate` por segundo, até `burst` acumuladas."""

    rate: float
    burst: float
    monotonic: Callable[[], float]
    _tokens: float = field(init=False)
    _stamp: float = field(init=False)

    def __post_init__(self) -> None:
        self._tokens = self.burst
        self._stamp = self.monotonic()

    def take(self, amount: float = 1.0) -> bool:
        if not math.isfinite(amount) or amount <= 0:
            return False
        now = self.monotonic()
        elapsed = max(0.0, now - self._stamp)
        self._tokens = min(self.burst, self._tokens + elapsed * self.rate)
        self._stamp = now
        if amount > self._tokens:
            return False
        self._tokens -= amount
        return True


_UNSAFE_LOG_CHARS: Final = re.compile(r"[^A-Za-z0-9_.-]")


def _log_safe(name: str) -> str:
    """Nome de desktop em uma linha de log: sem controle, espaço nem delimitador."""
    return _UNSAFE_LOG_CHARS.sub("?", name)[:64]


@dataclass
class AuditCounters:
    """O que o log de auditoria registra: só contagens e nomes de desktop, nunca teclas."""

    connections: int = 0
    refused: int = 0
    input_batches: int = 0
    input_events: int = 0
    captures: int = 0
    rejected: dict[str, int] = field(default_factory=dict)
    desktops: set[str] = field(default_factory=set)

    def reject(self, reason: str) -> None:
        self.rejected[reason] = self.rejected.get(reason, 0) + 1

    def busy(self) -> bool:
        return bool(
            self.connections
            or self.refused
            or self.input_batches
            or self.input_events
            or self.captures
            or self.rejected
            or self.desktops
        )

    def summary(self) -> str:
        rejected = ",".join(f"{key}={value}" for key, value in sorted(self.rejected.items()))
        desktops = ",".join(sorted(_log_safe(name) for name in self.desktops)) or "-"
        return (
            f"conexões={self.connections} recusadas={self.refused} lotes={self.input_batches} "
            f"eventos={self.input_events} capturas={self.captures} rejeitados=[{rejected}] "
            f"desktops={desktops}"
        )

    def reset(self) -> None:
        self.connections = self.refused = self.input_batches = self.input_events = 0
        self.captures = 0
        self.rejected = {}
        self.desktops = set()
