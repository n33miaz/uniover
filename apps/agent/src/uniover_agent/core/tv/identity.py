"""Identidade da TV: identificadores estáveis, MAC e o que o agente já sabe da dele."""

import re
from dataclasses import dataclass

_MAC = re.compile(r"(?:[0-9A-Fa-f]{2}[-:]){5}[0-9A-Fa-f]{2}")


def normalize_mac(raw: str) -> str:
    return raw.strip().upper().replace("-", ":")


def normalize_id(raw: str) -> str:
    """Forma comparável de um identificador (`duid` sem o prefixo `uuid:`, MAC com dois-pontos)."""
    cleaned = raw.strip().removeprefix("uuid:").removeprefix("UUID:")
    return normalize_mac(cleaned) if _MAC.fullmatch(cleaned) else cleaned.upper()


@dataclass(frozen=True, slots=True)
class TvIdentity:
    """O que uma TV diz de si mesma: identificadores estáveis e o MAC (quando o entrega)."""

    ids: tuple[str, ...] = ()
    mac: str | None = None


@dataclass(slots=True)
class TvKnown:
    """O que o agente já sabe da TV dele: a dica de identificador e o MAC (gravados no arquivo).

    Aprende o que faltar na primeira vez que a TV se identifica (a instalação antiga só tem a
    dica; o MAC vem do REST na primeira conexão).
    """

    hint: str | None = None
    mac: str | None = None

    @property
    def macs(self) -> tuple[str, ...]:
        """Os MACs conhecidos: o gravado e a dica, quando a dica é um MAC (Android)."""
        found: list[str] = []
        for value in (self.mac, self.hint):
            if value and _MAC.fullmatch(value.strip()):
                mac = normalize_mac(value)
                if mac not in found:
                    found.append(mac)
        return tuple(found)

    @property
    def can_identify(self) -> bool:
        return bool(self.hint or self.mac)

    def matches(self, identity: TvIdentity) -> bool:
        wanted = {normalize_id(value) for value in (self.hint, self.mac) if value}
        offered = {normalize_id(value) for value in identity.ids}
        if identity.mac:
            offered.add(normalize_id(identity.mac))
        return bool(wanted & offered)

    def conflicts(self, identity: TvIdentity) -> bool:
        """A TV disse quem é, e não é a nossa (o endereço virou de outro aparelho)."""
        return (
            self.can_identify and bool(identity.ids or identity.mac) and not self.matches(identity)
        )

    def learn(self, identity: TvIdentity) -> bool:
        """Completa o que faltava; devolve se aprendeu algo (para gravar no arquivo)."""
        changed = False
        if self.mac is None and identity.mac:
            self.mac = normalize_mac(identity.mac)
            changed = True
        if self.hint is None and identity.ids:
            self.hint = identity.ids[0]
            changed = True
        return changed
