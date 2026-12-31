r"""Ponte para o desktop seguro (#1036): protocolo, regras do ajudante e do serviço, sem Win32.

O serviço `UniOverDesktop` (LocalSystem) mantém um ajudante na sessão do console, no desktop de
entrada. O agente do usuário fala com ele por um pipe local (`\\.\pipe\UniOverDesktop-<sessão>`) só
quando o Windows recusa a entrada ou a captura porque o desktop de entrada não é o do usuário (tela
de bloqueio, UAC, Ctrl+Alt+Del). Aqui ficam as partes testáveis sem Windows:

- quadros: `u32 tamanho do JSON` + `u32 tamanho do corpo` + JSON UTF-8 + corpo binário;
- pedidos: `hello` (versão e segredo, sempre o primeiro), `state`, `input`, `capture` e, com a trava
  de confirmação (`unlock_gate`), `challenge` e `unlock`;
- `BrokerSession`: o que o ajudante faz com cada pedido (nunca age no desktop do usuário);
- `DesktopTracker`: troca a thread do ajudante para o desktop de entrada quando ele muda;
- `HelperSupervisor`: quando o serviço lança, mantém ou derruba o ajudante;
- `RateLimiter` e `AuditCounters`: limites por segundo e a contagem que vai para o log;
- `admit_peer`: quem pode usar o pipe, decidido antes de ler um byte.
"""

import hmac
import json
import math
import re
import struct
import threading
import time
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import AbstractContextManager, contextmanager
from dataclasses import dataclass, field
from functools import partial
from typing import Any, Final, Literal, Protocol, cast, get_args

from uniover_agent.core.pc.prelogon import SignInScreen
from uniover_agent.core.pc.unlock_gate import PROOF, UnlockGate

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

Op = Literal["hello", "state", "input", "capture", "challenge", "unlock"]
OPS: Final = frozenset(get_args(Op))
ERROR_PROTOCOL: Final = "protocol"
ERROR_AUTH: Final = "auth"
ERROR_VERSION: Final = "version"
ERROR_USER_DESKTOP: Final = "user_desktop"
ERROR_NO_DESKTOP: Final = "no_desktop"
ERROR_RATE: Final = "rate"
ERROR_FAILED: Final = "failed"
ERROR_UNLOCK_REQUIRED: Final = "unlock_required"
ERROR_UNLOCK_OFF: Final = "unlock_off"  # ajudante sem trava: `challenge` e `unlock` não se aplicam


ERROR_SIGNED_IN: Final = "signed_in"  # ajudante da tela de entrada: alguém entrou, ou há dúvida


class ProtocolError(Exception):
    """Quadro ou pedido fora do formato: a conexão é fechada."""


class UserDesktopError(Exception):
    """O desktop de entrada é o do usuário (ou voltou a ser antes de o ajudante agir)."""


class OtherDesktopError(Exception):
    """O desktop de entrada não está na lista de permitidos (`SECURE_DESKTOPS`)."""


class UnlockRequiredError(Exception):
    """A trava fechou com o pedido já na fila da thread do desktop: ele não age."""


# Conferida na thread do desktop logo antes de agir; `None` (sem trava) não confere.
Ready = Callable[[], bool] | None
# A autorização presa durante o envio: levanta `UnlockRequiredError` se ela já não vale.
Hold = Callable[[], AbstractContextManager[None]] | None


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
    secret: bytes = field(repr=False)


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


@dataclass(frozen=True)
class ChallengeRequest:
    pass


@dataclass(frozen=True)
class UnlockRequest:
    proof: bytes = field(repr=False)


Request = Hello | StateRequest | InputRequest | CaptureRequest | ChallengeRequest | UnlockRequest


def challenge_message() -> dict[str, Any]:
    return {"op": "challenge"}


def unlock_message(proof: bytes) -> dict[str, Any]:
    return {"op": "unlock", "proof": proof.hex()}


def hello_message(secret: bytes) -> dict[str, Any]:
    return {"op": "hello", "v": PROTOCOL_VERSION, "secret": secret.hex()}


def input_message(events: Sequence[InputEvent]) -> dict[str, Any]:
    return {"op": "input", "events": [event.to_wire() for event in events]}


def capture_message(bbox: tuple[int, int, int, int]) -> dict[str, Any]:
    return {"op": "capture", "bbox": list(bbox)}


def parse_request(header: Mapping[str, Any]) -> Request:
    op = header.get("op")
    # Antes de qualquer ramo: um ramo novo fora de `Op` não chega a ser despachado.
    if not isinstance(op, str) or op not in OPS:
        raise ProtocolError("operação desconhecida")
    if op == "hello":
        version = _int(header.get("v"), 0, 0xFFFF)
        return Hello(version, _hex(header.get("secret"), SECRET_BYTES, "segredo"))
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
    if op == "challenge":
        return ChallengeRequest()
    if op == "unlock":
        return UnlockRequest(_hex(header.get("proof"), PROOF.size, "prova"))
    raise ProtocolError("operação desconhecida")


def _hex(value: object, size: int, what: str) -> bytes:
    """Exatamente `size` bytes em hexadecimal (o comprimento antes: nada de espaços no meio)."""
    if not isinstance(value, str) or len(value) != size * 2:
        raise ProtocolError(f"{what} fora do formato")
    try:
        decoded = bytes.fromhex(value)
    except ValueError as exc:
        raise ProtocolError(f"{what} fora do formato") from exc
    if len(decoded) != size:
        raise ProtocolError(f"{what} fora do formato")
    return decoded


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


@dataclass(frozen=True)
class BrokerLimits:
    """Parâmetros do ajudante (com padrão): eventos, capturas e `state` por segundo."""

    events_per_second: float = 2000.0
    events_burst: float = 4 * MAX_EVENTS
    captures_per_second: float = 30.0
    captures_burst: float = 30.0
    states_per_second: float = 10.0
    states_burst: float = 10.0


# Onde o ajudante age (tela de bloqueio, UAC, Ctrl+Alt+Del); qualquer outro desktop é recusado.
SECURE_DESKTOPS: Final = frozenset({"winlogon"})
ERROR_OTHER_DESKTOP: Final = "other_desktop"
MAX_AUDIT_DESKTOPS: Final = 16


def require_secure(name: str, allowed: frozenset[str] = SECURE_DESKTOPS) -> None:
    """A única regra de onde agir: vale na resposta do ajudante e de novo em cada thread."""
    desktop = name.lower()
    if desktop == USER_DESKTOP:
        raise UserDesktopError
    if desktop not in allowed:  # lista de permitidos: nunca age em outro
        raise OtherDesktopError


# ---------------------------------------------------------------------------------------------
# O ajudante: um pedido de cada vez, por conexão
# ---------------------------------------------------------------------------------------------


class DesktopPort(Protocol):
    """O que o ajudante faz no desktop de entrada. `current` e `send` correm numa thread presa ao
    desktop e `grab` noutra, também presa a ele: nunca se supõe uma thread única."""

    def current(self) -> str | None:
        """O nome do desktop de entrada (`None`: inacessível)."""
        ...

    def send(self, events: Sequence[InputEvent], *, ready: Ready = None) -> int:
        """Envia e devolve quantos o Windows aceitou; `ready()` falso na thread:
        `UnlockRequiredError`."""
        ...

    def grab(self, request: CaptureRequest, *, ready: Ready = None) -> tuple[int, int, bytes]:
        """Largura, altura e pixels RGB do recorte; `ready` como em `send`."""
        ...


class SignInDesktopPort(DesktopPort, Protocol):
    """O da tela de entrada: `hold` fica em volta só da chamada que envia."""

    def send(
        self, events: Sequence[InputEvent], *, ready: Ready = None, hold: Hold = None
    ) -> int: ...


@dataclass
class BrokerSession:
    """Uma conexão já aceita pelo ajudante (ACL do pipe e dono do processo conferidos antes).

    O primeiro pedido tem de ser `hello` com a versão e o segredo certos; depois, `state`, `input` e
    `capture` só agem quando o desktop de entrada não é o do usuário (no desktop do usuário o agente
    dele envia e captura sozinho; o ajudante, como SYSTEM, nunca age ali)."""

    secret: bytes = field(repr=False)
    desktop: DesktopPort
    audit: AuditCounters
    events: RateLimiter
    captures: RateLimiter
    # Os três limites são do ajudante, não da conexão: reconectar não ganha fichas novas.
    states: RateLimiter
    authenticated: bool = False
    secure_desktops: frozenset[str] = SECURE_DESKTOPS
    # Trava de confirmação opcional (`unlock_gate`); `None` mantém o comportamento de antes.
    gate: UnlockGate | None = None
    # Só no ajudante da tela de entrada (ADR 0046); com ele, a trava é sempre obrigatória.
    sign_in: SignInScreen | None = None
    # As confirmações de uma conexão liberada, uma por saída de até 16 KiB; sem prova, não serve.
    confirms: RateLimiter = field(default_factory=lambda: RateLimiter(1000, 1000, time.monotonic))
    # Se o outro lado ainda está no pipe; só vale na tela de entrada, onde desligar é revogar.
    connected: Callable[[], bool] = lambda: True
    # Identidade desta conexão para a trava; nunca vem do pipe, então outra conexão não a imita.
    connection: object = field(init=False, default_factory=object, repr=False)
    # O último código que esta conexão pediu, o único que vale; só a thread dela o toca.
    _nonce: bytes | None = field(init=False, default=None, repr=False)
    # O pedido que as threads do desktop podem atender agora; `None`: nenhum. Na tela de entrada, um
    # trabalho que passou do prazo na fila encontra outro aqui e não age nem consulta o pipe.
    _current: object | None = field(init=False, default=None, repr=False)
    # Guarda só as contagens e os limites, divididos entre as conexões. O trabalho no desktop corre
    # fora dela: a entrada de uma conexão não espera a captura de outra.
    lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    def handle(  # noqa: PLR0911, PLR0912 - uma resposta por pedido
        self, header: Mapping[str, Any]
    ) -> tuple[dict[str, Any], bytes, bool]:
        """Resposta, corpo e se a conexão continua."""
        try:
            request = parse_request(header)
        except ProtocolError:
            return self._refuse(ERROR_PROTOCOL, keep=False)
        if not self.authenticated:
            return self._hello(request)
        if isinstance(request, Hello):
            return self._refuse(ERROR_PROTOCOL, keep=False)
        if self.sign_in is not None and not self.sign_in.alone():
            return self._signed_in()
        # `challenge` e `unlock` dividem o limite de `state`: o do ajudante, não o da conexão.
        light = StateRequest | ChallengeRequest | UnlockRequest
        # Na tela de entrada, uma conexão liberada consulta o estado antes de cada saída: tem
        # cota própria, sem gastar a do teclado nem a de quem ainda não provou nada.
        asks = isinstance(request, StateRequest) and self.sign_in is not None and self._gate_open()
        if isinstance(request, light) and not self._take(self.confirms if asks else self.states):
            return self._refuse(ERROR_RATE)
        try:
            name = self.desktop.current()
        except Exception:
            return self._refuse(ERROR_FAILED)
        if not name:
            return self._refuse(ERROR_NO_DESKTOP)
        desktop = name.lower()
        with self.lock:
            if len(self.audit.desktops) < MAX_AUDIT_DESKTOPS:
                self.audit.desktops.add(desktop)
            if self.gate is not None and desktop == USER_DESKTOP:
                self.gate.revoke()  # desbloqueado: o próximo bloqueio pede nova confirmação
        if isinstance(request, StateRequest):
            if self.sign_in is None:
                return {"ok": True, "desktop": desktop}, b"", True
            if asks and desktop in self.secure_desktops:
                rows = self._monitors()
                if self._gate_open():  # conferida de novo depois de lê-los
                    state = {"ok": True, "desktop": desktop, "monitors": rows, "authorized": True}
                    return state, b"", True
            if not self.sign_in.alone():
                return self._signed_in()  # entrou durante o pedido: o motivo é esse
        try:
            require_secure(desktop, self.secure_desktops)
            if isinstance(request, StateRequest):
                return {"ok": True}, b"", True  # sem prova, só que a tela de entrada está aí
            if isinstance(request, ChallengeRequest | UnlockRequest):
                return self._unlock(request)  # só no desktop seguro: nada de autorizar antes
            if self._gated() and not self._gate_open():
                return self._refuse(ERROR_UNLOCK_REQUIRED)
            if isinstance(request, InputRequest):
                return self._input(request)
            if isinstance(request, CaptureRequest):
                return self._capture(request)
        except UserDesktopError:
            if self.gate is not None:
                self.gate.revoke()  # desbloqueou durante o pedido: idem
            return self._refuse(ERROR_USER_DESKTOP)
        except UnlockRequiredError:  # revogada com o pedido na fila: conferida de novo na thread
            return self._refuse(ERROR_UNLOCK_REQUIRED)
        except OtherDesktopError:
            return self._refuse(ERROR_OTHER_DESKTOP)
        return {"ok": False, "error": ERROR_PROTOCOL}, b"", False

    def close(self) -> None:
        """A conexão acabou: a autorização dela não fica para trás."""
        if self.gate is not None:
            self.gate.release(self.connection)

    def may_deliver(self) -> bool:
        """Logo antes de a resposta sair: na tela de entrada, a imagem de uma conexão que perdeu a
        liberação não sai."""
        return self.sign_in is None or self._gate_open()

    def _take(self, limiter: RateLimiter, amount: float = 1.0) -> bool:
        with self.lock:
            return limiter.take(amount)

    def _gated(self) -> bool:
        return self.gate is not None or self.sign_in is not None

    def _gate_open(self) -> bool:
        """Também na thread do desktop, logo antes de agir: na tela de entrada, um pedido que já
        estava na fila quando alguém entrou não é atendido."""
        if self.sign_in is not None and not (self.connected() and self.sign_in.alone()):
            return False
        with self.lock:
            return self.gate is not None and self.gate.open(self.connection)

    @contextmanager
    def _serving(self) -> Iterator[tuple[Callable[[], bool], Callable[[], bool]]]:
        """Enquanto o pedido espera pela thread do desktop: se ele ainda é o atual e, só então, se
        a conexão pode agir."""
        request = self._current = object()

        def mine() -> bool:
            return self._current is request

        try:
            yield mine, lambda: mine() and self._gate_open()
        finally:
            self._current = None

    @contextmanager
    def _acting(self, mine: Callable[[], bool]) -> Iterator[None]:
        """Na tela de entrada, em volta do envio: uma revogação que terminou nunca é seguida de um
        lote, e uma que chega durante o envio espera por ele. Só a trava é consultada aqui: ler as
        sessões do Windows pode demorar, e já foi feito logo antes."""
        if self.gate is None:
            raise UnlockRequiredError
        with self.gate.held(self.connection) as allowed:
            if not (allowed and mine()):
                raise UnlockRequiredError
            yield

    def _signed_in(self) -> tuple[dict[str, Any], bytes, bool]:
        if self.gate is not None:
            self.gate.revoke()
        return self._refuse(ERROR_SIGNED_IN, keep=False)

    def _monitors(self) -> list[list[Any]]:
        try:
            return [list(row) for row in self.sign_in.monitors()] if self.sign_in else []
        except Exception:  # sem a lista não há o que capturar, e o estado ainda responde
            return []

    def _refuse(self, error: str, *, keep: bool = True) -> tuple[dict[str, Any], bytes, bool]:
        with self.lock:
            self.audit.reject(error)
        return {"ok": False, "error": error}, b"", keep

    def _hello(self, request: Request) -> tuple[dict[str, Any], bytes, bool]:
        if not isinstance(request, Hello):
            return self._refuse(ERROR_AUTH, keep=False)
        if request.version != PROTOCOL_VERSION:
            with self.lock:
                self.audit.reject(ERROR_VERSION)
            return {"ok": False, "error": ERROR_VERSION, "v": PROTOCOL_VERSION}, b"", False
        if not hmac.compare_digest(request.secret, self.secret):
            return self._refuse(ERROR_AUTH, keep=False)
        self.authenticated = True
        # O que a trava carregou de fato: sem o campo, nenhuma prova abre este ajudante.
        keys = self.gate.key_ids if self.gate is not None else ()
        loaded = {"keyIds": list(keys)} if keys else {}
        return {"ok": True, "v": PROTOCOL_VERSION, **loaded}, b"", True

    def _unlock(
        self, request: ChallengeRequest | UnlockRequest
    ) -> tuple[dict[str, Any], bytes, bool]:
        """`challenge` dá um código desta conexão, no lugar do anterior dela; `unlock` apresenta a
        prova assinada dele. Uma prova recusada não gasta o código; a aceita o gasta em
        `Challenges` (vale uma vez)."""
        gate = self.gate
        if gate is None:
            return self._refuse(ERROR_UNLOCK_OFF)
        if isinstance(request, ChallengeRequest):
            nonce = gate.challenge(self._nonce)
            if nonce is None:
                return self._refuse(ERROR_RATE)
            self._nonce = nonce
            return {"ok": True, "nonce": nonce.hex()}, b"", True
        nonce = PROOF.unpack(request.proof)[1]
        known = self._nonce is not None and hmac.compare_digest(nonce, self._nonce)
        if not known or not gate.authorize(request.proof, self.connection):
            return self._refuse(ERROR_UNLOCK_REQUIRED)
        return {"ok": True}, b"", True

    def _input(self, request: InputRequest) -> tuple[dict[str, Any], bytes, bool]:
        if not self._take(self.events, len(request.events)):
            return self._refuse(ERROR_RATE)
        try:
            if self.sign_in is not None:
                desktop = cast(SignInDesktopPort, self.desktop)
                with self._serving() as (mine, ready):
                    hold = partial(self._acting, mine)
                    sent = desktop.send(request.events, ready=ready, hold=hold)
            elif self.gate is not None:
                sent = self.desktop.send(request.events, ready=self._gate_open)
            else:
                sent = self.desktop.send(request.events)
        except UserDesktopError, OtherDesktopError, UnlockRequiredError:
            raise
        except Exception:
            return self._refuse(ERROR_FAILED)
        with self.lock:
            self.audit.input_batches += 1
            self.audit.input_events += sent
        return {"ok": True, "sent": sent}, b"", True

    def _capture(self, request: CaptureRequest) -> tuple[dict[str, Any], bytes, bool]:
        if not self._take(self.captures):
            return self._refuse(ERROR_RATE)
        try:
            if self.sign_in is not None:
                with self._serving() as (_, ready):
                    width, height, pixels = self.desktop.grab(request, ready=ready)
            elif self.gate is not None:
                width, height, pixels = self.desktop.grab(request, ready=self._gate_open)
            else:
                width, height, pixels = self.desktop.grab(request)
        except UserDesktopError, OtherDesktopError, UnlockRequiredError:
            raise
        except Exception:
            return self._refuse(ERROR_FAILED)
        sides_ok = 0 < width <= MAX_CAPTURE_SIDE and 0 < height <= MAX_CAPTURE_SIDE
        if not sides_ok or len(pixels) != width * height * 3 or len(pixels) > MAX_BODY_BYTES:
            return self._refuse(ERROR_FAILED)
        if self.sign_in is not None and not self.sign_in.alone():
            return self._signed_in()  # entrou durante a cópia: a imagem não sai
        if not self.may_deliver():
            return self._refuse(ERROR_UNLOCK_REQUIRED)  # nem a de uma liberação revogada
        with self.lock:
            self.audit.captures += 1
        return {"ok": True, "w": width, "h": height}, pixels, True


# ---------------------------------------------------------------------------------------------
# A thread do ajudante segue o desktop de entrada
# ---------------------------------------------------------------------------------------------


class DesktopApi(Protocol):
    def open_input(self) -> int | None:
        """`OpenInputDesktop`: o identificador, ou `None` se o Windows recusar."""
        ...

    def name(self, handle: int) -> str | None: ...

    def set_thread(self, handle: int) -> bool:
        """`SetThreadDesktop` na thread que chama."""
        ...

    def close(self, handle: int) -> None: ...


@dataclass
class DesktopTracker:
    """Mantém a thread presa ao desktop de entrada. Só a thread dedicada do ajudante o usa (o
    `SetThreadDesktop` falha numa thread com janelas, e cada troca vale só para a thread)."""

    api: DesktopApi
    _handle: int | None = None
    _name: str | None = None
    switches: int = 0

    def follow(self) -> str | None:
        """Troca de desktop se o de entrada mudou; devolve o nome atual (`None`: inacessível)."""
        handle = self.api.open_input()
        if handle is None:
            return None
        previous = self._handle
        try:
            name = self.api.name(handle)
            if not name:
                return None
            if previous is not None and name == self._name:
                return name
            if not self.api.set_thread(handle):
                return None
            # A thread já está no novo desktop: o estado passa a ele antes de fechar o antigo.
            self._handle, self._name, handle = handle, name, None
            self.switches += 1
        finally:
            if handle is not None:
                self.api.close(handle)
        if previous is not None:
            self.api.close(previous)
        return name

    def release(self) -> None:
        handle, self._handle, self._name = self._handle, None, None
        if handle is not None:
            self.api.close(handle)


# ---------------------------------------------------------------------------------------------
# O serviço mantém um ajudante na sessão do console
# ---------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class SupervisorTimings:
    """Parâmetros do serviço (com padrão)."""

    poll_seconds: float = 2.0
    backoff_first: float = 2.0
    backoff_max: float = 120.0
    # Um ajudante que viveu isto zera a espera entre tentativas.
    healthy_after: float = 60.0


@dataclass(frozen=True)
class Launch:
    session: int
    user_sid: str


@dataclass(frozen=True)
class Stop:
    reason: str


@dataclass(frozen=True)
class Wait:
    pass


Action = Launch | Stop | Wait


@dataclass
class HelperSupervisor:
    """Decide, a cada volta do serviço, o que fazer com o ajudante.

    - sem sessão no console ou sem usuário logado nela (tela de logon antes de qualquer login): não
      há agente do usuário para atender; nenhum ajudante;
    - a sessão do console mudou (troca rápida de usuário) ou o dono dela mudou: o ajudante antigo
      sai e um novo entra na sessão certa;
    - o ajudante caiu: volta, com espera crescente até `backoff_max`."""

    timings: SupervisorTimings = field(default_factory=SupervisorTimings)
    running: Launch | None = None
    started_at: float = 0.0
    next_try: float = 0.0
    backoff: float = 0.0

    def decide(self, session: int, user_sid: str | None, alive: bool, now: float) -> Action:
        wanted = None if session == NO_SESSION or not user_sid else Launch(session, user_sid)
        if self.running is not None and (wanted != self.running):
            return Stop("sessão mudou" if wanted else "sem usuário no console")
        if self.running is not None and not alive:
            return Stop("ajudante saiu")
        if self.running is None and wanted is not None and now >= self.next_try:
            return wanted
        return Wait()

    def launched(self, launch: Launch, now: float) -> None:
        self.running, self.started_at = launch, now

    def launch_failed(self, now: float) -> None:
        self._back_off(now)

    def stopped(self, now: float, *, crashed: bool) -> None:
        lived = now - self.started_at
        self.running = None
        if crashed and lived < self.timings.healthy_after:
            self._back_off(now)
        else:
            self.backoff, self.next_try = 0.0, now

    def _back_off(self, now: float) -> None:
        self.backoff = min(
            self.timings.backoff_max, max(self.timings.backoff_first, self.backoff * 2)
        )
        self.next_try = now + self.backoff


INTEGRITY_MEDIUM: Final = 0x2000
INTEGRITY_HIGH: Final = 0x3000
# A conta da peça de rede e a sessão em que o Windows roda todos os serviços.
LOCAL_SERVICE_SID: Final = "S-1-5-19"
SERVICES_SESSION: Final = 0


def peer_refusal(
    *,
    client_session: int,
    client_sid: str | None,
    client_integrity: int | None,
    session: int,
    user_sid: str,
) -> str | None:
    """Por que o ajudante recusa um cliente do pipe (`None`: aceita).

    A ACL do pipe já barra outros usuários; aqui o ajudante confere de novo pelo processo do outro
    lado: o mesmo usuário, a mesma sessão e integridade média ou acima (um processo de integridade
    baixa ou de AppContainer do mesmo usuário não usa a ponte)."""
    if session == NO_SESSION or client_session != session:
        return "outra sessão"
    if not user_sid or client_sid != user_sid:
        return "outro usuário"
    if client_integrity is None or client_integrity < INTEGRITY_MEDIUM:
        return "integridade baixa"
    return None


REFUSED_BUSY: Final = "conexões demais"


@dataclass(frozen=True)
class PeerFacts:
    """O processo do outro lado do pipe, lido antes de qualquer byte (`None`: não deu para ler)."""

    pid: int
    session: int
    user_sid: str | None
    integrity: int | None
    # O token traz a identidade do serviço esperado (só lida no ajudante da tela de entrada).
    service: bool = False


def service_refusal(facts: PeerFacts) -> str | None:
    """Por que o ajudante da tela de entrada recusa um cliente do pipe (`None`: aceita). Só a peça
    de rede: `LocalService` sozinho não basta, porque outros serviços usam a mesma conta."""
    if facts.session != SERVICES_SESSION:
        return "outra sessão"
    if facts.user_sid != LOCAL_SERVICE_SID:
        return "outra conta"
    if not facts.service:
        return "outro serviço"
    if facts.integrity is None or facts.integrity < INTEGRITY_HIGH:
        return "integridade baixa"
    return None


class Closable(Protocol):
    def close(self) -> None: ...


def admit_peer(  # noqa: PLR0913 - quem conectou, o que o ajudante espera e o que ele divide
    channel: Closable,
    facts: PeerFacts,
    *,
    session: int,
    user_sid: str,
    slots: threading.BoundedSemaphore,
    audit: AuditCounters,
    shared: threading.Lock,
    refusal: Callable[[PeerFacts], str | None] | None = None,
) -> str | None:
    """Confere o processo cliente antes de ler qualquer quadro. Recusado: o canal é fechado sem
    leitura e a vaga fica livre. Aceito: a vaga é tomada (quem serve a conexão a devolve).
    `refusal`: outra regra no lugar da do usuário da sessão (`service_refusal`)."""
    reason = (
        refusal(facts)
        if refusal is not None
        else peer_refusal(
            client_session=facts.session,
            client_sid=facts.user_sid,
            client_integrity=facts.integrity,
            session=session,
            user_sid=user_sid,
        )
    )
    if reason is None and not slots.acquire(blocking=False):
        reason = REFUSED_BUSY
    with shared:
        if reason is None:
            audit.connections += 1
        else:
            audit.refused += 1
    if reason is not None:
        channel.close()
    return reason
