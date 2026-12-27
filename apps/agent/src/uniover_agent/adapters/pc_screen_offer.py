"""A oferta que o agente entrega ao processo da tela."""

import json
from dataclasses import dataclass
from typing import Any

from uniover_agent.adapters.pc_screen_presence import is_viewing_id
from uniover_agent.ports.pc_direct import SCREEN_MAX_LIFETIME_SECONDS, SCREEN_PROCESS_MAX_SECONDS


def _integer(value: Any, minimum: int, maximum: int) -> int:
    if not isinstance(value, int) or isinstance(value, bool) or not minimum <= value <= maximum:
        raise ValueError("Valor numérico inválido.")
    return value


@dataclass(frozen=True)
class Offer:
    sdp: str
    token: str
    token_ttl: int
    lifetime: int
    # As faixas extras (CIDR) que o pai já validou, usadas na coleta e na checagem de endereços.
    extra_ranges: tuple[str, ...] = ()
    # A visualização que as renovações repetem (32 hexadecimais).
    viewing: str | None = None
    device_name: str | None = None

    @classmethod
    def parse(cls, line: bytes) -> Offer:
        data = json.loads(line)
        if not isinstance(data, dict):
            raise ValueError("Oferta inválida.")
        sdp, token = data.get("sdp"), data.get("token")
        if (
            not isinstance(sdp, str)
            or not isinstance(token, str)
            or not token
            or not token.isascii()
        ):
            raise ValueError("Oferta inválida.")
        raw_ranges = data.get("extraRanges", [])
        if not isinstance(raw_ranges, list) or not all(isinstance(r, str) for r in raw_ranges):
            raise ValueError("Oferta inválida.")
        viewing = data.get("viewing")
        device_name = data.get("deviceName")
        # Vai ao nome de um objeto do Windows: só o formato exato passa.
        if viewing is not None and not is_viewing_id(viewing):
            raise ValueError("Oferta inválida.")
        return cls(
            sdp,
            token,
            _integer(data.get("tokenTtlSeconds"), 1, SCREEN_MAX_LIFETIME_SECONDS),
            _integer(data.get("maxLifetimeSeconds"), 1, SCREEN_PROCESS_MAX_SECONDS),
            tuple(raw_ranges),
            viewing,
            device_name if isinstance(device_name, str) else None,
        )
