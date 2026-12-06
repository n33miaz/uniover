"""Acordar outro aparelho da mesma rede local (`net.wake.v1`).

A API pede a este agente que mande o pacote mágico ao MAC de um vizinho desligado (outro PC da
casa, por exemplo). O corpo traz só o MAC: o destino é sempre a difusão das redes locais deste
agente, nunca um endereço vindo de fora. O MAC precisa ser de um aparelho (nem difusão, nem
multicast, nem zerado), os envios têm teto por hora para todos os MACs juntos, e o registro nunca
leva o MAC completo.
"""

import logging
import re
from collections import deque
from collections.abc import Awaitable, Callable
from typing import Final

from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.handle_command import Handler

_log = logging.getLogger(__name__)

NET_WAKE_TYPE: Final = "net.wake.v1"
# Declarada no `agent.hello.v1` só depois de a API listá-la em `features`.
NET_WAKE_CAPABILITY: Final = "net.wake.v1"
WINDOW_SECONDS: Final = 3600.0

INVALID_MAC: Final = "invalid_mac"
RATE_LIMITED: Final = "wake_rate_limited"
NO_LOCAL_NETWORK: Final = "no_local_network"
WAKE_FAILED: Final = "wake_failed"

_MAC: Final = re.compile(r"[0-9a-f]{2}(?::[0-9a-f]{2}){5}")

# Manda o pacote mágico; devolve em quantas redes locais ele saiu (0: nenhuma). Levanta `OSError`.
SendWake = Callable[[str], Awaitable[int]]


def device_mac(raw: object) -> str | None:
    """O MAC normalizado (`aa:bb:cc:dd:ee:ff`) se for de um aparelho; `None` se não serve."""
    if not isinstance(raw, str):
        return None
    mac = raw.strip().lower().replace("-", ":")
    if not _MAC.fullmatch(mac):
        return None
    # Bit de grupo ligado é multicast (e a difusão FF:FF...); tudo zero não é placa nenhuma.
    if int(mac[:2], 16) & 1 or mac == "00:00:00:00:00:00":
        return None
    return mac


def masked_mac(mac: str) -> str:
    """Só o último byte, para o registro distinguir os alvos sem guardar o MAC."""
    return "**:**:**:**:**:" + mac[-2:]


class HourlyLimit:
    """Teto de envios numa janela deslizante de uma hora, para todos os MACs juntos."""

    def __init__(
        self,
        per_hour: int,
        monotonic: Callable[[], float],
        window_seconds: float = WINDOW_SECONDS,
    ) -> None:
        self._per_hour = max(0, per_hour)
        self._monotonic = monotonic
        self._window = window_seconds
        self._sent: deque[float] = deque()

    def take(self) -> bool:
        """Reserva um envio; `False` quando o teto da janela já foi usado."""
        now = self._monotonic()
        while self._sent and now - self._sent[0] >= self._window:
            self._sent.popleft()
        if len(self._sent) >= self._per_hour:
            return False
        self._sent.append(now)
        return True


def net_wake_capabilities(*, enabled: bool, api_supports: Callable[[str], bool]) -> tuple[str, ...]:
    """A capacidade vai ao `hello` só com a opção ligada e a API listando-a em `features`."""
    return (NET_WAKE_CAPABILITY,) if enabled and api_supports(NET_WAKE_CAPABILITY) else ()


def net_wake_handler(send: SendWake, limit: HourlyLimit) -> Handler:
    """`net.wake.v1`: valida o MAC, respeita o teto e manda o pacote às redes locais."""

    async def handle(command: Command) -> CommandResult:
        mac = device_mac(command.body.get("mac"))
        if mac is None:
            _log.info("pedido de Wake-on-LAN recusado: MAC inválido")
            return CommandResult(command.id, ResultStatus.REJECTED, "MAC inválido", INVALID_MAC)
        target = masked_mac(mac)
        if not limit.take():
            _log.info("pedido de Wake-on-LAN para %s recusado: teto por hora", target)
            return CommandResult(
                command.id, ResultStatus.REJECTED, "limite de pedidos por hora", RATE_LIMITED
            )
        try:
            networks = await send(mac)
        except OSError as exc:
            _log.warning("Wake-on-LAN para %s não saiu (%s)", target, type(exc).__name__)
            return CommandResult(command.id, ResultStatus.FAILED, "o envio falhou", WAKE_FAILED)
        if networks == 0:
            _log.info("Wake-on-LAN para %s sem rede local", target)
            return CommandResult(
                command.id, ResultStatus.FAILED, "sem rede local", NO_LOCAL_NETWORK
            )
        _log.info("Wake-on-LAN para %s enviado em %d rede(s)", target, networks)
        return CommandResult(command.id, ResultStatus.OK)

    return handle
