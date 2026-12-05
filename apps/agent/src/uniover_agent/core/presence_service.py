"""Serviço de presença (ADR 0025): ler o estado do PC e contá-lo à API, sem receber nada.

O serviço roda antes do logon, como LocalService, e só diz três coisas: desde quando o PC está
ligado, se há sessão do usuário (nenhuma, aberta ou bloqueada) e se o agente da sessão está no ar.
A API nunca manda nada por este canal; o que chegar é ignorado.
"""

import asyncio
import contextlib
import logging
import random
import threading
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.ports import (
    ConnectionReplaced,
    CredentialRejected,
    PolicyViolation,
    Transport,
    TransportError,
)
from uniover_agent.ports.presence import (
    AgentState,
    ElevationResult,
    Elevator,
    HandoffSealer,
    HandoffStore,
    PcProbe,
    PresenceApiError,
    PresenceTokenApi,
    SessionState,
    UserSession,
)

_log = logging.getLogger(__name__)

# O teto do contrato (dez anos): um relógio de subida absurdo não derruba a mensagem.
MAX_UPTIME_SECONDS = 315_360_000


@dataclass(frozen=True, slots=True)
class PresenceState:
    session: SessionState
    agent: AgentState
    uptime_seconds: int


def summarize_session(sessions: Sequence[UserSession]) -> SessionState:
    """`open` só com uma sessão na tela e desbloqueada. Sessão desconectada (troca de usuário, RDP
    desconectado) ou com bloqueio desconhecido conta como `locked`: há alguém entrado, mas ninguém
    pode usar o PC sem desbloquear."""
    if not sessions:
        return "none"
    if any(s.active and s.locked is False for s in sessions):
        return "open"
    return "locked"


def summarize_agent(
    sessions: Sequence[UserSession], running: Callable[[int], bool | None]
) -> AgentState:
    """`running` se o agente está no ar em alguma sessão; `unknown` se alguma não deu para saber;
    `stopped` no resto (sem sessão não há agente: ele só roda com alguém entrado)."""
    unknown = False
    for session in sessions:
        answer = running(session.session_id)
        if answer is True:
            return "running"
        if answer is None:
            unknown = True
    return "unknown" if unknown else "stopped"


def read_state(probe: PcProbe) -> PresenceState:
    sessions = probe.user_sessions()
    uptime = min(max(0, probe.uptime_seconds()), MAX_UPTIME_SECONDS)
    return PresenceState(
        session=summarize_session(sessions),
        agent=summarize_agent(sessions, probe.agent_running),
        uptime_seconds=uptime,
    )


@dataclass(frozen=True, slots=True)
class PresenceTimings:
    """Ritmos do serviço, todos com padrão. `report_seconds`: o relato sai mesmo sem mudança (é o
    batimento que mantém o canal vivo nos proxies). `poll_seconds`: de quanto em quanto se olha o
    PC. `rejected_seconds`: a espera depois de a API recusar o token (uma reinstalação pode trazer
    outro). `replaced_seconds`: a espera depois de outra conexão do mesmo agente tomar o lugar
    (4409). `refused_seconds`: a espera depois de a API fechar por política (1008), recusa que se
    repete igual a cada conexão até o serviço ser atualizado. `stable_seconds`: quanto uma conexão
    precisa durar para a espera crescente voltar ao começo. `max_backoff_seconds`: o teto da espera
    crescente entre tentativas. `duplicate_window_seconds`: a janela em que substituições seguidas
    querem dizer outra instância viva com a mesma identidade."""

    report_seconds: float = 25.0
    poll_seconds: float = 5.0
    rejected_seconds: float = 900.0
    replaced_seconds: float = 60.0
    refused_seconds: float = 900.0
    stable_seconds: float = 60.0
    max_backoff_seconds: float = 60.0
    duplicate_window_seconds: float = 600.0


# Por que `PresenceReporter.run` voltou sem `stop`: outra instância disputa a conexão.
STOP_DUPLICATE = "duplicate"


async def _wait_or_stop(stop: asyncio.Event, seconds: float) -> None:
    with contextlib.suppress(TimeoutError):
        await asyncio.wait_for(stop.wait(), timeout=max(0.0, seconds))


Pause = Callable[[asyncio.Event, float], Awaitable[None]]


@dataclass
class PresenceReporter:
    """Mantém a conexão de presença e manda o estado ao conectar, quando muda e a cada intervalo."""

    transport: Transport
    envelopes: EnvelopeFactory
    probe: PcProbe
    service_version: str
    timings: PresenceTimings = field(default_factory=PresenceTimings)
    monotonic: Callable[[], float] = field(default=lambda: asyncio.get_running_loop().time())
    jitter: Callable[[], float] = field(default=random.random)
    pause: Pause = field(default=_wait_or_stop)
    # Quantas substituições na janela `duplicate_window_seconds` fazem o serviço parar.
    duplicate_replacements: int = 2
    stop_reason: str | None = field(default=None, init=False)
    _replaced_at: list[float] = field(default_factory=list, init=False, repr=False)

    async def run(self, stop: asyncio.Event) -> None:
        """Conecta e reconecta até `stop`. Sem limite de tentativas: o serviço vive o boot todo,
        salvo quando outra instância disputa a conexão (`stop_reason` diz por quê)."""
        backoff = 1.0
        while not stop.is_set():
            opened: float | None = None
            try:
                if not await self._open(stop):
                    continue
            except TransportError as exc:
                failure: TransportError | None = exc
            else:
                opened = self.monotonic()
                failure = await self._serve(stop)
            if failure is None:
                continue
            # Só uma conexão que durou zera a espera: uma API que aceita e logo fecha não vira
            # uma reconexão por segundo (o limite por IP é o mesmo do canal do agente).
            if opened is not None and self.monotonic() - opened >= self.timings.stable_seconds:
                backoff = 1.0
            wait = self._wait_after(failure, opened is not None)
            if wait is None:
                self.stop_reason = STOP_DUPLICATE
                return
            if wait == 0.0:
                wait = backoff
                backoff = min(backoff * 2, self.timings.max_backoff_seconds)
            await self.pause(stop, wait * (0.5 + self.jitter() / 2))

    async def _open(self, stop: asyncio.Event) -> bool:
        """Abre a conexão; `False` quando `stop` chega antes. Uma API que não termina o aperto de
        mão não segura a parada do serviço pelo prazo inteiro da abertura."""
        opening = asyncio.ensure_future(self.transport.connect())
        halt = asyncio.ensure_future(stop.wait())
        try:
            await asyncio.wait({opening, halt}, return_when=asyncio.FIRST_COMPLETED)
        finally:
            halt.cancel()
            if not opening.done():
                opening.cancel()
                with contextlib.suppress(asyncio.CancelledError, TransportError):
                    await opening
                with contextlib.suppress(TransportError, OSError):
                    await self.transport.close()
        if opening.cancelled():
            return False
        opening.result()
        return True

    def _wait_after(self, failure: TransportError, opened: bool) -> float | None:
        """A espera fixa depois de `failure`; `0.0` para a crescente e `None` para parar."""
        if isinstance(failure, CredentialRejected):
            _log.warning("a API recusou o token de presença (%s); tento mais tarde", failure)
            return self.timings.rejected_seconds
        if isinstance(failure, ConnectionReplaced):
            if self._duplicate_detected():
                _log.error(
                    "outra instância com a identidade deste PC tomou a conexão de presença %d "
                    "vezes em %.0f min; o serviço para em vez de disputar",
                    self.duplicate_replacements,
                    self.timings.duplicate_window_seconds / 60,
                )
                return None
            _log.warning("outra conexão de presença deste PC tomou o lugar; tento mais tarde")
            return self.timings.replaced_seconds
        if isinstance(failure, PolicyViolation):
            _log.warning("a API recusou o relato e fechou o canal (%s); tento mais tarde", failure)
            return self.timings.refused_seconds
        if opened:
            _log.info("o canal de presença caiu (%s)", failure)
        else:
            _log.info("canal de presença indisponível (%s)", failure)
        return 0.0

    def _duplicate_detected(self) -> bool:
        """Substituições seguidas em pouco tempo: reconectar só tiraria a outra do lugar, e ela
        faria o mesmo com esta (como o agente faz no canal dele)."""
        now = self.monotonic()
        window = self.timings.duplicate_window_seconds
        self._replaced_at = [moment for moment in self._replaced_at if now - moment < window]
        self._replaced_at.append(now)
        return len(self._replaced_at) >= self.duplicate_replacements

    async def _serve(self, stop: asyncio.Event) -> TransportError | None:
        """Uma conexão: devolve o motivo da queda, ou `None` se parou por `stop`."""
        _log.info("canal de presença aberto")
        reader = asyncio.create_task(self._drain())
        try:
            await self._report_loop(stop, reader)
        except TransportError as exc:
            return exc
        finally:
            reader.cancel()
            with contextlib.suppress(asyncio.CancelledError, TransportError):
                await reader
            with contextlib.suppress(TransportError, OSError):
                await self.transport.close()
        return None

    async def _drain(self) -> None:
        """A API não manda nada por aqui; ler serve só para perceber o fechamento."""
        async for _ in self.transport.incoming():
            _log.debug("mensagem ignorada no canal de presença")

    async def _report_loop(self, stop: asyncio.Event, reader: asyncio.Task[None]) -> None:
        # Só sessão e agente contam como mudança: o tempo ligado muda a cada leitura e segue no
        # relato do batimento.
        last: tuple[SessionState, AgentState] | None = None
        sent_at = 0.0
        failed_reads = 0
        while not stop.is_set():
            if reader.done():
                # Levanta o motivo da queda (revogação, fechamento) ou volta se fechou limpo.
                reader.result()
                raise TransportError("o canal de presença fechou")
            state: PresenceState | None
            try:
                state = await asyncio.to_thread(read_state, self.probe)
            except OSError as exc:
                # Uma leitura do Windows que falhou não derruba o canal nem inventa um estado: o
                # último relato segue valendo e a leitura é tentada de novo no próximo ciclo.
                state = None
                failed_reads += 1
                if failed_reads == 1:
                    _log.warning("não consegui ler o estado do PC (%s); tento de novo", exc)
            else:
                if failed_reads:
                    _log.info("a leitura do estado do PC voltou depois de %d falhas", failed_reads)
                    failed_reads = 0
            if state is not None:
                now = self.monotonic()
                current = (state.session, state.agent)
                if current != last or now - sent_at >= self.timings.report_seconds:
                    await self.transport.send(
                        self.envelopes.presence_state(
                            uptime_seconds=state.uptime_seconds,
                            session=state.session,
                            agent=state.agent,
                            service_version=self.service_version,
                        )
                    )
                    if current != last:
                        _log.info("estado: sessão %s, agente %s", state.session, state.agent)
                    last, sent_at = current, now
            pause = asyncio.create_task(_wait_or_stop(stop, self.timings.poll_seconds))
            try:
                await asyncio.wait([reader, pause], return_when=asyncio.FIRST_COMPLETED)
            finally:
                pause.cancel()


# ---------------------------------------------------------------------------------------------
# Instalação e desinstalação (o processo do usuário, que pede a elevação)
# ---------------------------------------------------------------------------------------------

InstallOutcome = Literal["installed", "cancelled", "failed", "api_failed"]
UninstallOutcome = Literal["removed", "removed_api_pending", "cancelled", "failed"]


@dataclass(frozen=True, slots=True)
class ElevatedStep:
    """O script com elevação e os argumentos dele (nunca um segredo: o token vai cifrado num
    arquivo de passagem, e o argumento leva só o caminho)."""

    script: Path
    arguments: tuple[str, ...]


async def install_presence(  # noqa: PLR0913 - as portas do caso de uso, todas por nome
    *,
    device_token: str,
    step: ElevatedStep,
    api: PresenceTokenApi,
    sealer: HandoffSealer,
    handoff: HandoffStore,
    elevator: Elevator,
) -> InstallOutcome:
    """Pede o token de presença, entrega-o cifrado ao passo elevado e espera.

    O token novo nasce pendente na API: se o dono recusar o UAC, o serviço já instalado (se houver)
    segue com o token dele, e nada muda no PC."""
    try:
        token = await api.issue(device_token)
    except PresenceApiError as exc:
        _log.warning("a API não entregou o token de presença: %s", exc)
        return "api_failed"
    try:
        blob = sealer.seal(token)
        del token
        path = handoff.write(blob)
    except OSError as exc:
        # O token novo fica pendente na API e não vale até ser usado: nada a desfazer lá.
        _log.warning("não consegui preparar a passagem do token (%s)", type(exc).__name__)
        return "failed"
    # Quem apaga a passagem é quem espera o passo elevado: cancelada a espera (Ctrl+C), a thread
    # que já chamou o script segue até ele voltar, e só então a passagem sai. Se a thread nem
    # começou, ela não eleva mais e a passagem sai aqui.
    claim = threading.Lock()

    def elevate() -> ElevationResult | None:
        if not claim.acquire(blocking=False):
            return None
        try:
            return elevator.run(step.script, [*step.arguments, "-Handoff", str(path)])
        finally:
            handoff.discard(path)

    try:
        result = await asyncio.to_thread(elevate)
    except BaseException:
        if claim.acquire(blocking=False):
            handoff.discard(path)
        raise
    if result is None:
        return "cancelled"
    if result.outcome == "cancelled":
        return "cancelled"
    if result.outcome != "ok":
        _log.warning("o passo com elevação falhou (código %s)", result.exit_code)
        return "failed"
    return "installed"


async def uninstall_presence(
    *, device_token: str | None, step: ElevatedStep, api: PresenceTokenApi, elevator: Elevator
) -> UninstallOutcome:
    """Tira o serviço (com elevação) e depois o token de presença na API.

    Recusado o UAC, nada muda. Sem o token de dispositivo ou com a API fora do ar, o serviço sai do
    PC do mesmo jeito e o token de presença fica para ser tirado depois (ele morre também com a
    revogação do agente)."""
    result = await asyncio.to_thread(elevator.run, step.script, list(step.arguments))
    if result.outcome == "cancelled":
        return "cancelled"
    if result.outcome != "ok":
        _log.warning("o passo com elevação falhou (código %s)", result.exit_code)
        return "failed"
    if device_token is None:
        return "removed_api_pending"
    try:
        await api.revoke(device_token)
    except PresenceApiError as exc:
        _log.warning("a API não tirou o token de presença: %s", exc)
        return "removed_api_pending"
    return "removed"
