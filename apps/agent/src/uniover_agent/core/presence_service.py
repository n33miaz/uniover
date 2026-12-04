"""Serviço de presença (ADR 0025): ler o estado do PC e contá-lo à API, sem receber nada.

O serviço roda antes do logon, como LocalService, e só diz três coisas: desde quando o PC está
ligado, se há sessão do usuário (nenhuma, aberta ou bloqueada) e se o agente da sessão está no ar.
A API nunca manda nada por este canal; o que chegar é ignorado.
"""

import asyncio
import contextlib
import logging
import random
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.ports import CredentialRejected, Transport, TransportError
from uniover_agent.ports.presence import (
    AgentState,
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
    outro). `max_backoff_seconds`: o teto da espera crescente entre tentativas."""

    report_seconds: float = 25.0
    poll_seconds: float = 5.0
    rejected_seconds: float = 900.0
    max_backoff_seconds: float = 60.0


Sleep = Callable[[float], Awaitable[None]]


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

    async def run(self, stop: asyncio.Event) -> None:
        """Conecta e reconecta até `stop`. Sem limite de tentativas: o serviço vive o boot todo."""
        backoff = 1.0
        while not stop.is_set():
            wait: float
            try:
                await self.transport.connect()
            except CredentialRejected as exc:
                _log.warning("a API recusou o token de presença (%s); tento mais tarde", exc)
                wait = self.timings.rejected_seconds
            except TransportError as exc:
                _log.info("canal de presença indisponível (%s)", exc)
                wait = min(backoff, self.timings.max_backoff_seconds)
                backoff = min(backoff * 2, self.timings.max_backoff_seconds)
            else:
                backoff = 1.0
                wait = await self._serve(stop)
            await _wait_or_stop(stop, wait * (0.5 + self.jitter() / 2))

    async def _serve(self, stop: asyncio.Event) -> float:
        """Uma conexão: devolve quanto esperar antes da próxima tentativa."""
        _log.info("canal de presença aberto")
        reader = asyncio.create_task(self._drain())
        try:
            await self._report_loop(stop, reader)
        except CredentialRejected as exc:
            _log.warning("a API encerrou o canal de presença (%s)", exc)
            return self.timings.rejected_seconds
        except TransportError as exc:
            _log.info("o canal de presença caiu (%s)", exc)
            return 1.0
        finally:
            reader.cancel()
            with contextlib.suppress(asyncio.CancelledError, TransportError):
                await reader
            with contextlib.suppress(TransportError, OSError):
                await self.transport.close()
        return 1.0

    async def _drain(self) -> None:
        """A API não manda nada por aqui; ler serve só para perceber o fechamento."""
        async for _ in self.transport.incoming():
            _log.debug("mensagem ignorada no canal de presença")

    async def _report_loop(self, stop: asyncio.Event, reader: asyncio.Task[None]) -> None:
        last: PresenceState | None = None
        sent_at = 0.0
        while not stop.is_set():
            if reader.done():
                # Levanta o motivo da queda (revogação, fechamento) ou volta se fechou limpo.
                reader.result()
                raise TransportError("o canal de presença fechou")
            state = await asyncio.to_thread(read_state, self.probe)
            now = self.monotonic()
            if state != last or now - sent_at >= self.timings.report_seconds:
                await self.transport.send(
                    self.envelopes.presence_state(
                        uptime_seconds=state.uptime_seconds,
                        session=state.session,
                        agent=state.agent,
                        service_version=self.service_version,
                    )
                )
                if state != last:
                    _log.info("estado: sessão %s, agente %s", state.session, state.agent)
                last, sent_at = state, now
            pause = asyncio.create_task(_wait_or_stop(stop, self.timings.poll_seconds))
            try:
                await asyncio.wait([reader, pause], return_when=asyncio.FIRST_COMPLETED)
            finally:
                pause.cancel()


async def _wait_or_stop(stop: asyncio.Event, seconds: float) -> None:
    with contextlib.suppress(TimeoutError):
        await asyncio.wait_for(stop.wait(), timeout=max(0.0, seconds))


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
    try:
        result = await asyncio.to_thread(
            elevator.run, step.script, [*step.arguments, "-Handoff", str(path)]
        )
    finally:
        handoff.discard(path)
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
