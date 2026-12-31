"""A peça de rede do acesso antes do logon (ADR 0046): o que ela aceita, de quem e até quando.

Roda como `LocalService`, com credencial e canal próprios. Recebe da API a oferta do celular, pede
um código ao ajudante da tela de entrada, entrega a ele a prova assinada e só então deixa passar a
tela e a digitação, pelo canal direto. Quem decide é sempre o ajudante: aqui nada abre sozinho.

- sem credencial, sem ajudante ou sem rede, espera e tenta de novo (o Wi-Fi pode subir depois);
- uma conexão por vez; ela fecha quando alguém entra no Windows, quando o canal da API cai (é por
  ele que chega a revogação), no fim do prazo ou quando o ajudante deixa de aceitar;
- o texto digitado só passa por `PhoneSession.send`: nunca vai para registro, erro ou mensagem.

Este módulo não conhece WebRTC, WebSocket nem Windows: recebe as portas prontas.
"""

import asyncio
import contextlib
import hmac
import logging
import random
import time
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from typing import Any, Final, Literal, Protocol

from uniover_agent.core.envelope_gate import EnvelopeGate, Rejected
from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.core.pc.lan import ExtraRanges
from uniover_agent.core.pc.prelogon import MonitorRow, StartLog
from uniover_agent.core.pc.secure_desktop import MAX_EVENTS, InputEvent, RateLimiter
from uniover_agent.core.pc.unlock_gate import MAX_PROOF_SECONDS, PROOF
from uniover_agent.ports.transport import (
    ConnectionReplaced,
    CredentialRejected,
    PolicyViolation,
    Transport,
    TransportError,
)

_log = logging.getLogger(__name__)

OFFER_TYPE: Final = "prelogon.offer.v1"
PROOF_TYPE: Final = "prelogon.proof.v1"

ClosedReason = Literal["off", "lock_invalid", "signed_in", "unknown", "unavailable"]
Refusal = Literal["not_ready", "busy", "proof", "failed"]
# O que o ajudante respondeu a uma entrada: `ok`, `rate` (nada entrou, tente de novo), `failed` (o
# Windows não aceitou tudo: repetir duplicaria o que entrou) ou uma recusa.
SendOutcome = Literal["ok", "rate", "failed", "refused"]

# Depois de uma recusa passageira do ajudante, quanto esperar para perguntar de novo.
CONFIRM_RETRY_SECONDS: Final = 0.02

# Por que uma conexão terminou; vai ao registro e, na despedida, ao celular.
END_SIGNED_IN: Final = "signed_in"
END_CHANNEL: Final = "api_lost"
END_LIFETIME: Final = "lifetime"
END_TOKEN: Final = "auth"  # noqa: S105 - o motivo, não o segredo
END_PROOF: Final = "proof"
END_HELPER: Final = "helper"
END_PEER: Final = "peer"
END_STOP: Final = "shutdown"


class SettingsUnavailable(Exception):  # noqa: N818 - lê-se como fato
    """A configuração ou a credencial falta, ou o arquivo delas não é confiável."""


class HelperGone(Exception):  # noqa: N818 - lê-se como fato
    """Sem conversa com o ajudante; `signed_in`: porque alguém entrou no Windows."""

    def __init__(self, *, signed_in: bool = False) -> None:
        super().__init__("signed_in" if signed_in else "sem ajudante")
        self.signed_in = signed_in


class ApiRefused(TransportError):  # noqa: N818 - lê-se como fato
    """A API respondeu e não abriu o canal (o acesso antes do logon desligado nela, por exemplo)."""


@dataclass(frozen=True, slots=True)
class PrelogonSettings:
    api_url: str
    agent_id: str
    credential: str = field(repr=False)
    extra_ranges: ExtraRanges = ()


class HelperLink(Protocol):
    """Uma conexão com o ajudante, com a própria liberação. As chamadas bloqueiam (rodam em thread)
    e levantam `HelperGone` quando a conexão acabou."""

    session: int
    key_ids: tuple[str, ...]

    def challenge(self) -> str | None: ...
    def present(self, proof: str) -> bool: ...

    def authorized(self) -> bool | None:
        """Se esta conexão ainda pode agir, pelo ajudante; `None`: recusa passageira."""
        ...

    def monitors(self) -> list[MonitorRow]: ...
    def send(self, events: Sequence[InputEvent]) -> SendOutcome: ...

    def capture(self, area: tuple[int, int, int, int]) -> tuple[int, int, bytes] | None:
        """Largura, altura e RGB; `None`: recusa passageira."""
        ...

    def close(self) -> None: ...


class SignInHelper(Protocol):
    def look(self) -> ClosedReason | None:
        """Por que a tela de entrada não pode ser atendida agora; `None`: pode."""
        ...

    def open(self) -> HelperLink: ...
    def close(self) -> None: ...


class PhonePeer(Protocol):
    async def accept_offer(self, sdp: str) -> str: ...

    async def close(self, reason: str) -> None:
        """Despede-se com `reason`, se der, e fecha."""
        ...


@dataclass(frozen=True)
class ApiLink:
    """O canal com a API, montado para uma configuração."""

    transport: Transport
    envelopes: PrelogonEnvelopes
    gate: EnvelopeGate
    peers: Callable[[PhoneSession], PhonePeer]


@dataclass(frozen=True, slots=True)
class PrelogonTimings:
    """Ritmos da peça de rede. `retry_seconds`: sem credencial, de quanto em quanto se olha de novo.
    `max_backoff_seconds`: o teto da espera crescente sem rede, baixo porque é ela que atrasa o PC
    recém-ligado. `refused_seconds`: a API respondeu e recusou. `stable_seconds`: quanto uma conexão
    dura para a espera recomeçar do início. `inbound_per_second` e `inbound_burst`: quantas
    mensagens da API são lidas; o resto é descartado sem ser conferido."""

    report_seconds: float = 25.0
    poll_seconds: float = 1.0
    retry_seconds: float = 10.0
    max_backoff_seconds: float = 10.0
    refused_seconds: float = 60.0
    rejected_seconds: float = 300.0
    stable_seconds: float = 60.0
    accept_seconds: float = 12.0
    inbound_per_second: float = 10.0
    inbound_burst: float = 20.0


class PrelogonEnvelopes(EnvelopeFactory):
    """As mensagens `prelogon.*` que saem daqui, conferidas pelo contrato antes de sair."""

    def prelogon_state(
        self, state: Literal["ready", "connected", "closed"], reason: str | None, version: str
    ) -> dict[str, Any]:
        body = {"state": state, "serviceVersion": version}
        if reason is not None:
            body["reason"] = reason
        return self._build("prelogon.state.v1", body, None)

    def prelogon_answer(self, offer_id: str, session_id: str, sdp: str) -> dict[str, Any]:
        return self._build("prelogon.answer.v1", {"sessionId": session_id, "sdp": sdp}, offer_id)

    def prelogon_challenge(
        self, offer_id: str, session_id: str, link: HelperLink, code: str
    ) -> dict[str, Any]:
        body = {
            "sessionId": session_id,
            "windowsSession": link.session,
            "keyIds": list(link.key_ids),
            "code": code,
        }
        return self._build("prelogon.challenge.v1", body, offer_id)

    def prelogon_result(
        self, reply_to: str, session_id: str, refusal: Refusal | None
    ) -> dict[str, Any]:
        body: dict[str, Any] = {"sessionId": session_id, "accepted": refusal is None}
        if refusal is not None:
            body["reason"] = refusal
        return self._build("prelogon.result.v1", body, reply_to)


class PhoneSession:
    """Uma conexão do celular: o que falta para ela agir e quando ela acaba. É a única passagem do
    canal direto para o ajudante."""

    def __init__(
        self,
        session_id: str,
        token: str,
        token_seconds: float,
        lifetime_seconds: float,
        monotonic: Callable[[], float],
    ) -> None:
        now = monotonic()
        self.id = session_id
        self._token = token.encode("utf-8")
        self._monotonic = monotonic
        self._auth_by = now + token_seconds
        self._prove_by = now + MAX_PROOF_SECONDS
        self._until = now + lifetime_seconds
        self._authenticated = False
        self._link: HelperLink | None = None
        self.accepted = asyncio.Event()
        self.ended = asyncio.Event()
        self.end_reason = ""

    @property
    def remaining(self) -> int:
        return max(1, int(self._until - self._monotonic()))

    def attach(self, link: HelperLink) -> None:
        self._link = link

    def authenticate(self, token: object) -> bool:
        """O token da oferta, na primeira mensagem de um canal; errado ou vencido, tudo acaba."""
        good = (
            isinstance(token, str)
            and not self.ended.is_set()
            and self._monotonic() < self._auth_by
            and hmac.compare_digest(token.encode("utf-8", "replace"), self._token)
        )
        if good:
            self._authenticated = True
        else:
            self.end(END_TOKEN)
        return good

    def may_act(self) -> bool:
        return (
            self._authenticated
            and self.accepted.is_set()
            and not self.ended.is_set()
            and self._monotonic() < self._until
        )

    def end(self, reason: str) -> None:
        if not self.ended.is_set():
            self.end_reason = reason
            self.ended.set()

    def check_deadlines(self) -> None:
        now = self._monotonic()
        if now >= self._until:
            self.end(END_LIFETIME)
        elif not self._authenticated and now >= self._auth_by:
            self.end(END_TOKEN)
        elif not self.accepted.is_set() and now >= self._prove_by:
            self.end(END_PROOF)

    async def present(self, proof: str) -> bool:
        """Entrega a prova ao ajudante; aceita, a conexão vale no máximo a janela assinada."""
        link = self._link
        if link is None or self.ended.is_set() or self.accepted.is_set():
            return False
        seconds = PROOF.unpack(bytes.fromhex(proof))[2]
        started = self._monotonic()
        if not await self._ask(link.present, proof) or self.ended.is_set():
            return False
        self._until = min(self._until, started + min(seconds, MAX_PROOF_SECONDS))
        self.accepted.set()
        return True

    async def monitors(self) -> list[MonitorRow]:
        link = self._link
        if link is None or not self.may_act():
            return []
        rows: list[MonitorRow] | None = await self._ask(link.monitors)
        return rows if rows and self.may_act() else []  # acabou durante a leitura: não sai

    async def send(self, events: Sequence[InputEvent]) -> SendOutcome:
        link = self._link
        if link is None or not self.may_act():
            return "refused"
        for start in range(0, len(events), MAX_EVENTS):
            if not self.may_act():
                return "refused"  # acabou entre dois lotes: o resto não é digitado
            batch = events[start : start + MAX_EVENTS]
            outcome: SendOutcome | None = await self._ask(link.send, batch)
            if outcome != "ok":
                if outcome == "refused":
                    self.end(END_HELPER)
                if outcome == "rate" and start:
                    return "failed"  # os lotes anteriores já entraram
                return outcome or "refused"
        return "ok"

    async def capture(self, area: tuple[int, int, int, int]) -> tuple[int, int, bytes] | None:
        link = self._link
        if link is None or not self.may_act():
            return None
        shot: tuple[int, int, bytes] | None = await self._ask(link.capture, area)
        return shot if self.may_act() else None  # acabou durante a cópia: a imagem não sai

    async def confirm(self) -> bool:
        """Logo antes de cada saída para o celular: a liberação desta conexão ainda vale no
        ajudante? Se não vale, a conexão acaba e o que faltava sair é descartado. A resposta que
        chega depois do fim também é descartada; sem espera depois dela, só a saída já confirmada
        pode cruzar com uma revogação."""
        link = self._link
        while link is not None and self.may_act():
            answer: bool | None = await self._ask(link.authorized)
            if answer:
                return self.may_act()
            if answer is False:
                self.end(END_HELPER)
            elif not self.ended.is_set():
                await asyncio.sleep(CONFIRM_RETRY_SECONDS)
        return False

    async def watch(self, seconds: float) -> None:
        """Com o celular quieto, quem nota que o ajudante já revogou: a vaga não espera o prazo."""
        await self.accepted.wait()
        link = self._link
        while link is not None and not self.ended.is_set():
            if await self._ask(link.authorized) is False:
                self.end(END_HELPER)
            await asyncio.sleep(seconds)

    async def _ask(self, call: Callable[..., Any], *args: Any) -> Any:
        try:
            return await asyncio.to_thread(call, *args)
        except HelperGone as exc:
            self.end(END_SIGNED_IN if exc.signed_in else END_HELPER)
        except Exception as exc:  # só o tipo: a mensagem poderia citar o que ia ser digitado
            _log.warning("pedido ao ajudante falhou (%s)", type(exc).__name__)
            self.end(END_HELPER)
        return None


async def _wait_or_stop(stop: asyncio.Event, seconds: float) -> None:
    with contextlib.suppress(TimeoutError):
        await asyncio.wait_for(stop.wait(), timeout=max(0.0, seconds))


@dataclass
class PrelogonService:
    load: Callable[[], PrelogonSettings]
    connect: Callable[[PrelogonSettings], ApiLink]
    helper: SignInHelper
    version: str
    start: StartLog
    timings: PrelogonTimings = field(default_factory=PrelogonTimings)
    monotonic: Callable[[], float] = time.monotonic
    jitter: Callable[[], float] = random.random
    pause: Callable[[asyncio.Event, float], Awaitable[None]] = _wait_or_stop
    _phone: PhoneSession | None = field(default=None, init=False)
    _reaper: asyncio.Task[None] | None = field(default=None, init=False)
    _wake: asyncio.Event = field(default_factory=asyncio.Event, init=False)
    _told: str = field(default="", init=False)
    # Do serviço, não da conexão: reconectar não ganha fichas novas.
    _intake: RateLimiter = field(init=False)

    def __post_init__(self) -> None:
        rate, burst = self.timings.inbound_per_second, self.timings.inbound_burst
        self._intake = RateLimiter(rate, burst, self.monotonic)

    async def run(self, stop: asyncio.Event) -> None:
        """Conecta e reconecta até `stop`, sem limite de tentativas."""
        backoff = 1.0
        try:
            while not stop.is_set():
                try:
                    settings = await asyncio.to_thread(self.load)
                except SettingsUnavailable as exc:
                    self._tell(f"à espera da credencial: {exc}")
                    await self.pause(stop, self.timings.retry_seconds)
                    continue
                self.start.step("credencial lida")
                opened, failure = await self._connection(settings, stop)
                if stop.is_set():
                    return
                if opened is not None and self.monotonic() - opened >= self.timings.stable_seconds:
                    backoff = 1.0
                wait = self._wait_after(failure)
                if wait is None:
                    wait, backoff = backoff, min(backoff * 2, self.timings.max_backoff_seconds)
                await self.pause(stop, wait * (0.5 + self.jitter() / 2))
        finally:
            await asyncio.to_thread(self.helper.close)

    def _tell(self, text: str) -> None:
        """Uma linha por mudança: a mesma espera não se repete no registro."""
        if text != self._told:
            self._told = text
            _log.info("%s", text)

    def _wait_after(self, failure: TransportError) -> float | None:
        """A espera fixa depois de `failure`; `None`: a crescente."""
        self._tell(f"sem canal com a API: {failure}")
        if isinstance(failure, CredentialRejected):
            return self.timings.rejected_seconds
        if isinstance(failure, ApiRefused | ConnectionReplaced | PolicyViolation):
            return self.timings.refused_seconds
        return None

    async def _connection(
        self, settings: PrelogonSettings, stop: asyncio.Event
    ) -> tuple[float | None, TransportError]:
        """Uma conexão com a API: quando abriu (`None`: não abriu) e por que acabou."""
        api = await asyncio.to_thread(self.connect, settings)
        try:
            if not await self._open(api.transport, stop):
                return None, TransportError("parada pedida")
        except TransportError as exc:
            return None, exc
        opened = self.monotonic()
        self._tell("canal com a API aberto")
        self.start.step("canal com a API aberto")
        reader = asyncio.create_task(self._read(api))
        reports = asyncio.create_task(self._report(api))
        halt = asyncio.create_task(stop.wait())
        tasks = (reader, reports, halt)
        failure = TransportError("o canal fechou")
        try:
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for task in tasks:
                task.cancel()
            for outcome in await asyncio.gather(*tasks, return_exceptions=True):
                if isinstance(outcome, TransportError):
                    failure = outcome
                elif isinstance(outcome, Exception):  # defeito: reconecta em vez de parar
                    _log.error("conexão encerrada por um erro (%s)", type(outcome).__name__)
            # Sem o canal não se fica sabendo de uma revogação: a conexão do celular não continua.
            await self._drop(END_STOP if stop.is_set() else END_CHANNEL)
            with contextlib.suppress(TransportError, OSError):
                await api.transport.close()
        return opened, failure

    async def _open(self, transport: Transport, stop: asyncio.Event) -> bool:
        """Abre o canal; `False` se `stop` chega antes, sem esperar o prazo da abertura."""
        opening = asyncio.ensure_future(transport.connect())
        halt = asyncio.ensure_future(stop.wait())
        try:
            await asyncio.wait({opening, halt}, return_when=asyncio.FIRST_COMPLETED)
        finally:
            halt.cancel()
            if not opening.done():
                opening.cancel()
                with contextlib.suppress(asyncio.CancelledError, TransportError):
                    await opening
        if opening.cancelled():
            return False
        opening.result()
        return True

    async def _report(self, api: ApiLink) -> None:
        """O estado ao conectar, quando muda e a cada intervalo; e a vigia da conexão aberta."""
        last: tuple[str, str | None] | None = None
        sent_at = 0.0
        while True:
            self._wake.clear()
            reason = await asyncio.to_thread(self.helper.look)
            phone = self._phone
            if phone is not None:
                phone.check_deadlines()
                if reason is not None:
                    phone.end(END_SIGNED_IN if reason == "signed_in" else END_HELPER)
            state: Literal["ready", "connected", "closed"] = "closed"
            if reason is None:
                state = "ready" if self._phone is None else "connected"
            current = (state, reason)
            now = self.monotonic()
            if current != last or now - sent_at >= self.timings.report_seconds:
                await api.transport.send(api.envelopes.prelogon_state(state, reason, self.version))
                if current != last:
                    _log.info("estado: %s", " ".join(filter(None, current)))
                if state == "ready":
                    self.start.step("pronto para o celular")
                last, sent_at = current, now
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._wake.wait(), self.timings.poll_seconds)

    async def _read(self, api: ApiLink) -> None:
        async for raw in api.transport.incoming():
            if not self._intake.take():
                # Lida e descartada, nunca deixada na fila: o fechamento que revoga vem atrás dela.
                self._tell("mensagens da API acima do limite, descartadas")
                continue
            checked = api.gate.check_inbound(raw)
            if isinstance(checked, Rejected):
                _log.warning("mensagem recusada: %s %s", checked.reason, checked.detail)
                continue
            command = checked.command
            if command.type == OFFER_TYPE:
                refusal = await self._offer(api, command.id, command.body)
            elif command.type == PROOF_TYPE:
                refusal = await self._proof(command.body)
            else:
                _log.warning("mensagem fora deste canal: %s", command.type)
                continue
            if command.type == PROOF_TYPE or refusal is not None:
                session_id = str(command.body["sessionId"])
                _log.info("conexão %s: %s", session_id[:8], refusal or "aceita pelo ajudante")
                await api.transport.send(
                    api.envelopes.prelogon_result(command.id, session_id, refusal)
                )

    async def _offer(self, api: ApiLink, offer_id: str, body: dict[str, Any]) -> Refusal | None:
        """Prepara a conexão e manda a resposta e o código; nada passa por ela até a prova."""
        if self._phone is not None:
            return "busy"
        if await asyncio.to_thread(self.helper.look) is not None:
            return "not_ready"
        phone = PhoneSession(
            str(body["sessionId"]),
            str(body["token"]),
            float(body["tokenTtlSeconds"]),
            float(body["maxLifetimeSeconds"]),
            self.monotonic,
        )
        link: HelperLink | None = None
        peer: PhonePeer | None = None
        opening = asyncio.create_task(asyncio.to_thread(self.helper.open))
        try:
            link = await asyncio.shield(opening)
            code = await asyncio.to_thread(link.challenge)
            if code is None:
                raise HelperGone
            phone.attach(link)
            peer = api.peers(phone)
            async with asyncio.timeout(self.timings.accept_seconds):
                sdp = await peer.accept_offer(str(body["sdp"]))
            answer = api.envelopes.prelogon_answer(offer_id, phone.id, sdp)
            challenge = api.envelopes.prelogon_challenge(offer_id, phone.id, link, code)
        except BaseException as exc:
            phone.end(END_HELPER)
            if link is None:  # a parada não interrompe a thread que abre: o que ela abrir é fechado
                await asyncio.wait({opening})
                link = opening.result() if opening.exception() is None else None
            await self._dispose(phone, peer, link)
            if not isinstance(exc, Exception):
                raise
            _log.warning("a conexão do celular não abriu (%s)", type(exc).__name__)
            return "not_ready" if isinstance(exc, HelperGone) else "failed"
        self._phone = phone
        self._reaper = asyncio.create_task(self._reap(phone, peer, link))
        self._wake.set()
        await api.transport.send(answer)
        await api.transport.send(challenge)
        return None

    async def _proof(self, body: dict[str, Any]) -> Refusal | None:
        phone = self._phone
        if phone is None or phone.id != body["sessionId"]:
            return "proof"
        if await phone.present(str(body["proof"])):
            return None
        if not phone.accepted.is_set():
            phone.end(END_PROOF)
        return "proof"

    async def _reap(self, phone: PhoneSession, peer: PhonePeer, link: HelperLink) -> None:
        # À parte do `_report`: um ajudante lento não atrasa o estado nem os prazos.
        watching = asyncio.create_task(phone.watch(self.timings.poll_seconds))
        await phone.ended.wait()
        watching.cancel()
        _log.info("conexão %s encerrada: %s", phone.id[:8], phone.end_reason)
        try:
            await self._dispose(phone, peer, link)
        finally:
            self._phone = None
            self._wake.set()

    @staticmethod
    async def _dispose(
        phone: PhoneSession, peer: PhonePeer | None, link: HelperLink | None
    ) -> None:
        # O ajudante primeiro: sem a conexão com ele, a liberação já não existe.
        if link is not None:
            with contextlib.suppress(Exception):
                await asyncio.to_thread(link.close)
        if peer is not None:
            with contextlib.suppress(Exception):
                await peer.close(phone.end_reason)

    async def _drop(self, reason: str) -> None:
        phone, reaper = self._phone, self._reaper
        if phone is not None:
            phone.end(reason)
        if reaper is not None:
            await asyncio.gather(reaper, return_exceptions=True)
            self._reaper = None
