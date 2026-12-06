"""Porta da consulta do hotspot móvel do Windows (o PC compartilha a internet com a TV).

Só consulta (ADR 0032): nada aqui liga, desliga ou configura o hotspot. O resultado nunca traz o
nome da rede, a senha, o nome do perfil de rede nem o endereço dos aparelhos conectados.
"""

from dataclasses import dataclass
from typing import Final, Protocol

# O que o Windows diz do hotspot para a conexão de internet atual (`TetheringCapability`), mais
# `no_uplink` quando o PC não tem conexão com internet nenhuma.
CAPABILITY_ENABLED: Final = "enabled"
CAPABILITY_GROUP_POLICY: Final = "group_policy"
CAPABILITY_HARDWARE: Final = "hardware"
CAPABILITY_OPERATOR: Final = "operator"
CAPABILITY_EDITION: Final = "edition"
CAPABILITY_REQUIRED_APP: Final = "required_app"
CAPABILITY_SYSTEM: Final = "system"
CAPABILITY_UNKNOWN: Final = "unknown"
CAPABILITY_NO_UPLINK: Final = "no_uplink"

# Estado do hotspot (`TetheringOperationalState`); só é lido quando a capacidade é `enabled`.
STATE_ON: Final = "on"
STATE_OFF: Final = "off"
STATE_IN_TRANSITION: Final = "in_transition"
STATE_UNKNOWN: Final = "unknown"

# Por onde o PC chega à internet. `other` junta o cabo e os adaptadores virtuais (VPN, Hyper-V):
# o Windows informa os dois com o mesmo tipo de interface, então não dá para separá-los aqui.
UPLINK_WIFI: Final = "wifi"
UPLINK_CELLULAR: Final = "cellular"
UPLINK_OTHER: Final = "other"
UPLINK_NONE: Final = "none"

# Teto dos contadores de aparelhos: o Windows aceita 8 hoje; acima disto o valor é cortado.
MAX_HOTSPOT_CLIENTS: Final = 64


@dataclass(frozen=True, slots=True)
class HotspotStatus:
    """A capacidade e o estado do hotspot móvel, sem nenhum dado que identifique a rede."""

    capability: str
    state: str = STATE_UNKNOWN
    uplink: str = UPLINK_NONE
    # Conexão tarifada (custo fixo ou variável) ou em roaming: compartilhar gasta a franquia.
    metered: bool = False
    clients: int = 0
    max_clients: int = 0

    @property
    def available(self) -> bool:
        """O Windows permite o hotspot na conexão de internet atual."""
        return self.capability == CAPABILITY_ENABLED


class HotspotProbe(Protocol):
    """Lê o que o Windows permite e em que estado está o hotspot móvel. Nunca o liga, desliga nem
    configura."""

    def read(self) -> HotspotStatus:
        """A leitura atual. Bloqueia por algumas centenas de milissegundos: quem chama no laço de
        eventos usa `asyncio.to_thread`. Fora do Windows levanta `PcUnsupported`; se o Windows não
        respondeu no formato esperado, `OSError`."""
        ...
