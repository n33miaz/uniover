"""As TVs achadas na rede local, no formato que o agente informa à API.

Usa a mesma varredura do `tv-find`. Nada de endereço ou MAC sai daqui: o `id` é um resumo do
identificador mais estável que a TV entregou (e, sem nenhum, do endereço), então não revela a rede
e continua igual a cada procura.
"""

import hashlib
import ipaddress
import logging
import socket
from collections.abc import Callable

from uniover_agent.adapters.tv_discovery import DiscoveredTv, find_tvs, same_tv, scan_targets
from uniover_agent.core.tv.discovery import FoundTv, TvFinder
from uniover_agent.core.tv.locator import TvKnown, normalize_mac

_ID_LENGTH = 16
_log = logging.getLogger(__name__)


def opaque_id(tv: DiscoveredTv) -> str:
    basis = f"{tv.kind}:{tv.id_hint or tv.host}"
    return hashlib.sha256(f"uniover-nearby:{basis}".encode()).hexdigest()[:_ID_LENGTH]


def is_controlled(tv: DiscoveredTv, host: str | None, known: TvKnown) -> bool:
    """É a TV que este agente já controla? Pelo identificador gravado, o MAC ou o endereço."""
    if known.hint and same_tv(tv, known.hint):
        return True
    if known.mac and tv.mac is not None and normalize_mac(tv.mac) == normalize_mac(known.mac):
        return True
    return host is not None and tv.host == host


def private_subnets(targets: list[tuple[str, int]]) -> str:
    """The searched private subnets ("192.168.0.0/24"); a public or invalid address is left out."""
    found: list[str] = []
    for address, prefix in targets:
        try:
            network = ipaddress.IPv4Network(f"{address}/{prefix}", strict=False)
        except ValueError:
            continue
        if network.is_private and str(network) not in found:
            found.append(str(network))
    return ",".join(found) or "desconhecida"


def build_finder(
    host: str | None,
    known: TvKnown,
    *,
    pc_name: str | None = None,
    networks: Callable[[], list[tuple[str, int]]] = scan_targets,
) -> TvFinder:
    pc = pc_name or socket.gethostname()

    async def find() -> list[FoundTv]:
        return await _search(host, known, pc, networks)

    return find


async def _search(
    host: str | None,
    known: TvKnown,
    pc: str,
    networks: Callable[[], list[tuple[str, int]]],
) -> list[FoundTv]:
    found = [
        FoundTv(opaque_id(tv), tv.kind, tv.name, is_controlled(tv, host, known))
        for tv in await find_tvs()
    ]
    # One line per search the app asks for ("connect a new TV"): PC name, private subnet and
    # counts; never a TV name, a TV address, a MAC or a public address.
    kinds = ", ".join(
        f"{kind}={sum(tv.kind == kind for tv in found)}"
        for kind in sorted({tv.kind for tv in found})
    )
    _log.info(
        "procura de TVs pedida pelo app: pc=%s rede=%s, %d na rede (%s), controlada: %s",
        pc,
        private_subnets(networks()),
        len(found),
        kinds or "nenhuma",
        "sim" if any(tv.controlled for tv in found) else "nenhuma",
    )
    return found
