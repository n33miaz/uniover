"""A regra do acesso antes do primeiro logon (ADR 0046): quando o modo pode abrir.

Só abre com as três condições juntas: o modo ligado neste PC, a trava (`unlock.json`) válida e a
certeza de que ninguém entrou no Windows. Dúvida fecha: uma sessão que não deu para ler nunca conta
como "ninguém", e uma sessão desconectada (troca de usuário) conta como alguém logado.

Por enquanto o serviço só registra a resposta: nada aqui lança ajudante, cria pipe ou abre rede.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from enum import IntEnum, StrEnum
from typing import Final


class SessionState(IntEnum):
    """Os estados de `WTS_CONNECTSTATE_CLASS` que a regra conhece; os outros são dúvida."""

    ACTIVE = 0
    CONNECTED = 1  # a tela de entrada
    CONNECT_QUERY = 2
    DISCONNECTED = 4
    IDLE = 5
    LISTENING = 6


_TAKEN: Final = frozenset({SessionState.ACTIVE, SessionState.DISCONNECTED})
_FREE: Final = frozenset(SessionState) - _TAKEN


@dataclass(frozen=True)
class SessionReading:
    """Uma sessão do Windows, sem o nome de ninguém. `has_user=None`: não deu para ler."""

    state: int
    has_user: bool | None


class LockFile(StrEnum):
    VALID = "valid"
    MISSING = "missing"
    INVALID = "invalid"


class Blocker(StrEnum):
    """Por que o modo não abre, no texto do registro."""

    OFF = "o modo está desligado"
    LOCK_MISSING = "falta o unlock.json"
    LOCK_INVALID = "o unlock.json não é válido"
    SIGNED_IN = "há alguém logado"
    SESSIONS_UNKNOWN = "não deu para ler todas as sessões"


def signed_in(readings: Iterable[SessionReading] | None) -> bool | None:
    """Se alguém entrou no Windows; `None` quando não há certeza (`readings=None`: sem a lista)."""
    if readings is None:
        return None
    answers = [_taken(reading) for reading in readings]
    if True in answers:
        return True
    return None if None in answers else False


def _taken(reading: SessionReading) -> bool | None:
    if reading.has_user or reading.state in _TAKEN:
        return True
    return False if reading.has_user is False and reading.state in _FREE else None


def blockers(*, enabled: bool, lock: LockFile, signed_in: bool | None) -> tuple[Blocker, ...]:
    """Tudo o que impede o modo de abrir; vazio só com as três condições."""
    found: list[Blocker] = []
    if not enabled:
        found.append(Blocker.OFF)
    if lock is not LockFile.VALID:
        found.append(Blocker.LOCK_MISSING if lock is LockFile.MISSING else Blocker.LOCK_INVALID)
    if signed_in is not False:
        found.append(Blocker.SIGNED_IN if signed_in else Blocker.SESSIONS_UNKNOWN)
    return tuple(found)


def describe(closed_by: tuple[Blocker, ...]) -> str:
    if not closed_by:
        return "acesso antes do logon: abriria agora"
    return f"acesso antes do logon: fechado ({'; '.join(closed_by)})"
