"""Tipos da sessão da TV: estados, desfechos, o erro e seus códigos."""

from dataclasses import dataclass
from enum import StrEnum
from typing import Final

from uniover_agent.ports import TvChannel

TV_UNREACHABLE: Final = "tv_unreachable"
TV_NOT_PAIRED: Final = "tv_not_paired"
# A TV não reconhece mais o UniOver (permissão revogada): o agente não insiste, a pessoa a pede.
TV_PERMISSION_NEEDED: Final = "tv_permission_needed"


class SessionState(StrEnum):
    HIBERNATING = "hibernating"
    WARMING = "warming"
    HOT = "hot"
    # Reservado ao vigia: ele entra e sai por `mark_repairing` e `clear_repairing`.
    REPAIRING = "repairing"


class PowerOffResult(StrEnum):
    """Desfecho de `power_off`. O valor viaja como código de erro no `command.result.v1`."""

    OFF = "off"
    ALREADY_OFF = "already_off"
    # Não deu para ler ou confirmar o estado. Nada de novo é enviado: repetir pode ligar a TV.
    UNCERTAIN = "uncertain"
    OFFLINE = "offline"
    FAILED = "failed"


class PowerOnResult(StrEnum):
    """Desfecho de `power_on`; o que não coube aqui é falha (`TvSessionError`). Fora de `ON`, o
    valor viaja como código de erro no `command.result.v1`."""

    ON = "on"
    ALREADY_ON = "already_on"
    # A TV está ligando pela rede (o Wake-on-LAN saiu); ninguém esperou por ela.
    WAKING = "waking"
    # Não deu para ler ou confirmar o estado. Nada de novo é enviado: repetir pode desligar a TV.
    UNCERTAIN = "uncertain"


class TvSessionError(Exception):
    """A TV não pôde executar o comando; `code` vai para a API e `message` para o dono.

    `may_have_sent`: alguma tentativa caiu já dentro do envio (`TvSendUncertain`), então o efeito
    pode ter chegado à TV. Falso: toda tentativa falhou antes de enviar."""

    def __init__(self, code: str, message: str, *, may_have_sent: bool = False) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.may_have_sent = may_have_sent


@dataclass(frozen=True, slots=True)
class _SleepScreen:
    """O Modo Dormir que o agente abriu e as condições para continuar valendo."""

    package: str
    power_sent_at: float | None
    until: float | None


@dataclass(slots=True)
class OpeningFailures:
    """As aberturas da sessão de uma TV que falharam, e até quando esperar por elas."""

    certificate_refusals: int = 0
    last_certificate_refusal_at: float | None = None
    # Offline: desde quando, quantas aberturas falharam em seguida e quando pode tentar de novo.
    offline_since: float | None = None
    count: int = 0
    next_attempt_at: float = 0.0
    last_attempt_at: float | None = None
    last_summary: float | None = None


@dataclass(slots=True)
class _Registered:
    channel: TvChannel
    required: bool
    connect_on_warm: bool = True
