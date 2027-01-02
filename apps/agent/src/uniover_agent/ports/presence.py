"""Portas do serviço de presença (ADR 0025): o que ele lê do PC e como pede elevação.

O serviço só informa estado. Nada aqui recebe entrada, captura tela ou executa comando.
"""

from dataclasses import dataclass
from pathlib import Path
from typing import Literal, Protocol

SessionState = Literal["none", "open", "locked"]
AgentState = Literal["running", "stopped", "unknown"]


@dataclass(frozen=True, slots=True)
class UserSession:
    """Uma sessão do Windows com usuário (a sessão 0, dos serviços, nunca entra).

    `active`: a sessão está na tela (console ou remota conectada); `False` é a sessão
    desconectada (troca rápida de usuário, RDP desconectado). `locked`: a tela está bloqueada;
    `None` quando o Windows não disse.
    """

    session_id: int
    active: bool
    locked: bool | None


class PcProbe(Protocol):
    """Leituras do PC, todas só de leitura e baratas (o serviço consulta a cada poucos segundos)."""

    def uptime_seconds(self) -> int:
        """Segundos desde que o Windows ligou."""
        ...

    def user_sessions(self) -> list[UserSession]:
        """As sessões com usuário neste instante."""
        ...

    def agent_running(self, session_id: int) -> bool | None:
        """O agente pareado está no ar nessa sessão? `None` quando não dá para saber."""
        ...


class PresenceApiError(Exception):
    """A API recusou ou não respondeu ao pedido do token de presença."""


class PrelogonCredentialInUseError(PresenceApiError):
    """A API já tem, em uso, uma credencial da tela de entrada deste PC e não emite outra."""


class PresenceTokenApi(Protocol):
    """O pedido e a retirada do token de presença, com o token de dispositivo do agente."""

    async def issue(self, device_token: str) -> str:
        """O token de presença novo. Levanta `PresenceApiError`."""
        ...

    async def revoke(self, device_token: str) -> None:
        """Tira o token de presença. Levanta `PresenceApiError`."""
        ...


ElevationOutcome = Literal["ok", "cancelled", "failed"]


@dataclass(frozen=True, slots=True)
class ElevationResult:
    """Como terminou o passo com elevação. `cancelled`: o dono recusou o UAC (nada mudou)."""

    outcome: ElevationOutcome
    exit_code: int | None = None


class Elevator(Protocol):
    """Roda um script do PowerShell com elevação (UAC), sem janela, e espera ele terminar."""

    def run(self, script: Path, arguments: list[str]) -> ElevationResult: ...


class HandoffSealer(Protocol):
    """Cifra o token de presença para o passo elevado (DPAPI de máquina): ele nunca vai para o
    disco, para um argumento ou para uma variável de ambiente em texto claro."""

    def seal(self, token: str) -> bytes: ...


class HandoffStore(Protocol):
    """A passagem do token cifrado: criada só para o usuário e desfeita por ele logo depois do passo
    elevado, deu certo ou não. O passo elevado recebe só o nome do pipe, nunca um arquivo."""

    def write(self, blob: bytes) -> Path: ...

    def discard(self, path: Path) -> None: ...
