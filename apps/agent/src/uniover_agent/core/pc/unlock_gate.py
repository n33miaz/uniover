r"""Trava de confirmação para o controle no desktop seguro.

A ponte do desktop seguro (ADR 0036) deixa o agente digitar e capturar na tela de bloqueio
enquanto a sessão do usuário existe. Esta trava acrescenta a condição da segunda entrega do
desbloqueio de longe: quando ela está armada, o ajudante só age no desktop seguro enquanto uma
autorização recente está válida. A confirmação em si (passkey no aparelho do dono, verificada
pela API) acontece fora do PC; aqui ficam as regras que valem para qualquer formato de prova:

- `verify(proof)` devolve até quando a prova autoriza (na mesma base de tempo de `monotonic`),
  ou `None` quando não vale; o formato da prova é decidido pela montagem — o ajudante nunca
  fala com a rede nem escolhe política;
- sem autorização, ou com ela vencida, a trava fecha: o broker recusa `input` e `capture` com
  `unlock_required`, e `state` continua respondendo (o agente precisa saber que o PC está
  bloqueado para pedir a confirmação);
- a trava é opcional: broker sem trava (`gate=None`) mantém exatamente o comportamento do
  ADR 0036. Nem todo usuário tem passkey e ninguém é obrigado a ter;
- a autorização é da conexão do pipe que apresentou a prova (`holder`), não do ajudante: outra
  conexão do mesmo usuário continua recusada; uma prova nova, de outra conexão, a toma para si;
- `revoke()` fecha antes do vencimento: o broker a chama ao ver o desktop do usuário e o
  `DesktopWatch` sem depender de pedidos; a autorização vale para um bloqueio só;
- só abre com um `DesktopWatch` rodando (`arm()`); sem ele, toda prova é recusada;
- a janela nunca passa de `max_seconds`, mesmo que `verify` devolva um vencimento maior;
- erro ao consultar a trava, erro em `verify`, relógio ou vencimento não finitos: fechada;
- cada prova abre uma vez só enquanto vale (guarda-se o seu resumo até o vencimento dela); com
  `max_proofs` provas ainda vivas, a próxima é recusada em vez de esquecer uma antiga;
- `revoke()` durante `verify` vence: a prova conferida antes do desbloqueio não abre depois dele.

A trava tem tranca própria, e `verify` corre fora dela (pode ser lenta). Quem a consulta sob outra
tranca (o `BrokerSession`) pega sempre a dele primeiro; a trava nunca pega a de fora.

O formato de prova previsto (`SignedProofs`) responde a um desafio (`Challenges`): o ajudante dá um
código aleatório de uso único, quem confirma (a API, depois da passkey) assina código, PC, sessão e
janela com uma chave cuja parte pública o PC fixou. Uma prova vale uma vez, só para aquele código,
naquele PC e naquela sessão; `revoke()` descarta os códigos ainda abertos (um bloqueio, uma
aprovação). Ordem das trancas: `BrokerSession` → `UnlockGate` → `Challenges`.
"""

import hashlib
import math
import secrets
import struct
import threading
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import Final, Protocol

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

PROOF_VERSION: Final = 1
NONCE_BYTES: Final = 32
SIGNATURE_BYTES: Final = 64
MAX_DEVICE_BYTES: Final = 255
# Versão, código, janela em segundos e assinatura Ed25519: 99 bytes, sempre.
PROOF: Final = struct.Struct(f"<B{NONCE_BYTES}sH{SIGNATURE_BYTES}s")
PROOF_DOMAIN: Final = b"uniover-unlock-proof-v1\x00"
WTS_SESSION_LOCK: Final = 0x7  # `WM_WTSSESSION_CHANGE`: só este aviso mantém a autorização


def proof_message(device: str, session: int, nonce: bytes, seconds: int) -> bytes:
    """O que quem confirma assina: domínio, PC, sessão, código e janela (tamanhos fixos ou com
    prefixo, para dois pedidos diferentes nunca darem os mesmos bytes)."""
    name = device.encode()
    if not 0 < len(name) <= MAX_DEVICE_BYTES:
        raise ValueError("device fora do limite")
    if len(nonce) != NONCE_BYTES:
        raise ValueError("código fora do formato")
    where = struct.pack(f"<B{len(name)}sI", len(name), name, session)
    return PROOF_DOMAIN + where + nonce + struct.pack("<H", seconds)


def encode_proof(nonce: bytes, seconds: int, signature: bytes) -> bytes:
    return PROOF.pack(PROOF_VERSION, nonce, seconds, signature)


@dataclass
class Challenges:
    """Códigos de uso único: no máximo `max_open` abertos, cada um por `seconds`."""

    monotonic: Callable[[], float]
    seconds: float = 120.0
    max_open: int = 8
    random: Callable[[int], bytes] = secrets.token_bytes
    _open: dict[bytes, float] = field(init=False, default_factory=dict, repr=False)
    _lock: threading.Lock = field(init=False, default_factory=threading.Lock, repr=False)

    def issue(self) -> bytes | None:
        """Um código novo, ou `None` (cheio, relógio ou sorteio com falha): nunca esquece um
        aberto para dar lugar."""
        try:
            now = self.monotonic()
            nonce = self.random(NONCE_BYTES)
        except Exception:  # falha não emite
            return None
        if not math.isfinite(now) or len(nonce) != NONCE_BYTES:
            return None
        with self._lock:
            self._open = {key: until for key, until in self._open.items() if until > now}
            if len(self._open) >= self.max_open or nonce in self._open:
                return None
            self._open[nonce] = now + self.seconds
        return nonce

    def spend(self, nonce: bytes) -> float | None:
        """Gasta o código se ainda está aberto; devolve o instante em que foi gasto."""
        try:
            now = self.monotonic()
        except Exception:  # falha não gasta
            return None
        if not math.isfinite(now):
            return None
        with self._lock:
            until = self._open.get(nonce)
            if until is None or until <= now:
                return None
            del self._open[nonce]
        return now

    def drop(self) -> None:
        with self._lock:
            self._open.clear()


@dataclass
class SignedProofs:
    """`verify` da trava para provas assinadas: confere a assinatura com as chaves fixadas e só
    então gasta o código (uma prova forjada não queima o código de quem confirma de verdade)."""

    keys: Sequence[Ed25519PublicKey]
    device: str
    session: int
    challenges: Challenges

    def __post_init__(self) -> None:
        proof_message(self.device, self.session, bytes(NONCE_BYTES), 0)  # falha cedo se fora

    def __call__(self, proof: bytes) -> float | None:
        if len(proof) != PROOF.size:
            return None
        version, nonce, seconds, signature = PROOF.unpack(proof)
        if version != PROOF_VERSION or seconds <= 0:
            return None
        message = proof_message(self.device, self.session, nonce, seconds)
        if not any(_signed(key, signature, message) for key in self.keys):
            return None
        spent = self.challenges.spend(nonce)
        return None if spent is None else spent + seconds


def _signed(key: Ed25519PublicKey, signature: bytes, message: bytes) -> bool:
    try:
        key.verify(signature, message)
    except InvalidSignature:
        return False
    return True


@dataclass
class UnlockGate:
    """Se o desktop seguro pode ser operado agora."""

    verify: Callable[[bytes], float | None]
    monotonic: Callable[[], float]
    max_seconds: float = 120.0
    max_proofs: int = 64
    # Desafios que `verify` gasta; `revoke()` os descarta. Sem eles, `challenge()` dá `None`.
    challenges: Challenges | None = None
    _until: float = field(init=False, default=0.0)
    armed: bool = field(init=False, default=False)  # só o `DesktopWatch` liga e desliga
    _epoch: int = field(init=False, default=0)
    # A conexão que apresentou a prova: só ela age. Guardar a referência impede que outro objeto
    # receba a mesma identidade enquanto a autorização existe.
    _holder: object | None = field(init=False, default=None, repr=False)
    _used: dict[bytes, float] = field(init=False, default_factory=dict, repr=False)
    _lock: threading.Lock = field(init=False, default_factory=threading.Lock, repr=False)

    def authorize(self, proof: bytes, holder: object) -> bool:
        """Abre para `holder` (a conexão que apresentou a prova) com uma prova válida, nova e
        ainda não vencida; a autorização anterior, de qualquer conexão, deixa de valer. Recusada,
        nada muda."""
        digest = hashlib.sha256(proof).digest()
        with self._lock:
            epoch, armed = self._epoch, self.armed
        if not armed:
            return False  # sem vigia, não gasta o código de quem confirma
        try:
            expiry = self.verify(proof)
            now = self.monotonic()
        except Exception:  # falha fecha a trava
            return False
        if expiry is None or not (math.isfinite(expiry) and math.isfinite(now)) or expiry <= now:
            return False
        with self._lock:
            self._used = {key: until for key, until in self._used.items() if until > now}
            if epoch != self._epoch or digest in self._used:
                return False  # revogada (ou vigia parada) durante `verify`, ou prova repetida
            if len(self._used) >= self.max_proofs:
                return False
            self._used[digest] = expiry
            self._until = min(expiry, now + self.max_seconds)
            self._holder = holder
            return True

    def open(self, holder: object) -> bool:
        """`holder` tem autorização válida neste instante? Erro ao consultar: fechada."""
        with self._lock:
            if self._holder is None or holder is not self._holder:
                return False
            try:
                return self.monotonic() < self._until
            except Exception:  # falha fecha a trava
                return False

    def challenge(self) -> bytes | None:
        """Um código para quem vai confirmar; `None` sem desafios configurados ou se recusado."""
        return None if self.challenges is None else self.challenges.issue()

    def arm(self) -> None:
        with self._lock:
            self.armed = True

    def disarm(self) -> None:
        with self._lock:
            self.armed = False
        self.revoke()

    def revoke(self) -> None:
        with self._lock:
            self._epoch += 1
            self._until = 0.0
            self._holder = None
            if self.challenges is not None:
                self.challenges.drop()  # sob a tranca: nenhum código de antes sobra para depois


class SessionNotices(Protocol):
    """`WTSRegisterSessionNotification`: `start` registra (`False` se falhou) e chama `changed`."""

    def start(self, changed: Callable[[int], None]) -> bool: ...
    def alive(self) -> bool: ...
    def stop(self) -> None: ...


@dataclass
class DesktopWatch:
    """Revoga a cada aviso de sessão que não seja bloqueio e quando o desktop sai da lista segura,
    haja pedido ou não; erro ou avisos parados: fechada. `current` corre na thread presa ao
    desktop que atende os pedidos; a trava só aceita prova enquanto `run` vigia, depois de registrar
    os avisos e conferir o desktop; `poll` dá `False` se os avisos pararam."""

    gate: UnlockGate
    current: Callable[[], str | None]
    secure: frozenset[str]
    notices: SessionNotices
    seconds: float = 0.25

    def changed(self, event: int) -> None:
        if event != WTS_SESSION_LOCK:
            self.gate.revoke()

    def poll(self) -> bool:
        try:
            name = self.current()
            alive = self.notices.alive()
        except Exception:  # sem leitura: revoga
            name, alive = None, False
        if not name or name.lower() not in self.secure:
            self.gate.revoke()
        return alive

    def run(self, stop: threading.Event) -> None:
        try:
            if not self.notices.start(self.changed):
                return
            while self.poll():
                self.gate.arm()
                if stop.wait(self.seconds):
                    break
        finally:
            self.gate.disarm()
            self.notices.stop()
