"""A regra do acesso antes do primeiro logon (ADR 0046): quando o modo pode abrir.

Só abre com as três condições juntas: o modo ligado neste PC (o campo da trava e a partida da peça
de rede), a trava (`unlock.json`) válida e a certeza de que ninguém entrou no Windows. Dúvida fecha:
uma sessão que não deu para ler nunca conta como "ninguém", e uma sessão desconectada (troca de
usuário) conta como alguém logado.

Com ela aberta, o serviço lança o ajudante da tela de entrada, que só atende a peça de rede: o
serviço do Windows `UniOverPrelogon`, reconhecido pela identidade própria (`PRELOGON_SID`).
"""

import hashlib
import logging
import struct
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field
from enum import IntEnum, StrEnum
from typing import Final

_log = logging.getLogger(__name__)

PRELOGON_SERVICE: Final = "UniOverPrelogon"


def service_sid(name: str) -> str:
    """A identidade que o Windows dá ao serviço `name` (`NT SERVICE\\<name>`): o SHA-1 do nome em
    maiúsculas. É a conta feita pelo próprio Windows, não uma proteção daqui."""
    digest = hashlib.sha1(name.upper().encode("utf-16-le"), usedforsecurity=False).digest()
    return "S-1-5-80-" + "-".join(str(part) for part in struct.unpack("<5I", digest))


PRELOGON_SID: Final = service_sid(PRELOGON_SERVICE)

# Número, esquerda, topo, largura, altura e se é o principal, em pixels físicos.
MonitorRow = tuple[int, int, int, int, int, bool]


@dataclass(frozen=True)
class SignInScreen:
    """O que o ajudante da tela de entrada tem a mais. `alone`: é certo que ninguém entrou, lido na
    hora. `monitors`: a peça de rede roda em outra sessão e não os enxerga."""

    alone: Callable[[], bool]
    monitors: Callable[[], Sequence[MonitorRow]]


@dataclass
class StartLog:
    """Os passos da partida no registro, cada um uma vez, com o tempo desde que o PC ligou."""

    uptime: Callable[[], float]
    _seen: set[str] = field(init=False, default_factory=set, repr=False)

    def step(self, name: str) -> None:
        if name not in self._seen:
            self._seen.add(name)
            _log.info("partida: %s, %.1f s desde que o PC ligou", name, self.uptime())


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
        return "acesso antes do logon: aberto"
    return f"acesso antes do logon: fechado ({'; '.join(closed_by)})"
