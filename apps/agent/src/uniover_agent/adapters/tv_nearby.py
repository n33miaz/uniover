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
from pathlib import Path

from uniover_agent.adapters.known_tvs import current_tv, remember_tvs
from uniover_agent.adapters.local_config import ConfigValue, update_config
from uniover_agent.adapters.tv_discovery import DiscoveredTv, find_tvs, same_tv, scan_targets
from uniover_agent.core.tv.discovery import FoundTv, SelectOutcome, TvFinder, TvSelector
from uniover_agent.core.tv.locator import TvKnown, normalize_mac

_ID_LENGTH = 16
_log = logging.getLogger(__name__)


class PendingSwitch:
    """Set once this process pointed the PC at another TV and asked to restart.

    From then on a search must not sweep the network: the process stops within seconds and its
    answer would never arrive, so the API would hold the app's request until the deadline.
    """

    def __init__(self) -> None:
        self.active = False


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
    pending: PendingSwitch | None = None,
) -> TvFinder:
    pc = pc_name or socket.gethostname()

    async def find() -> list[FoundTv]:
        if pending is not None and pending.active:
            # The restart for the chosen TV is on its way: the next process answers the next search.
            _log.info(
                "procura de TVs pedida pelo app: reiniciando para a TV escolhida; sem varredura"
            )
            return []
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


def point_at(config: Path, chosen: DiscoveredTv, **extra: ConfigValue) -> None:
    """Writes `chosen` as this PC's TV in `agent.toml`; the previous one stays in `tvs.json`."""
    slot: dict[str, ConfigValue] = {
        "tv_kind": chosen.kind,
        "tv_host": chosen.host,
        "tv_id_hint": chosen.id_hint,
        "tv_mac": chosen.mac,
        **extra,
    }
    # The previous TV keeps its record: pointing this PC back at it needs no new search or accept.
    try:
        record = {key: value for key, value in slot.items() if isinstance(value, str)}
        remember_tvs(config, current_tv(config), record)
    except OSError as exc:
        _log.warning("não consegui gravar a lista de TVs (%s)", type(exc).__name__)
    update_config(config, slot)


def build_selector(
    host: str | None,
    known: TvKnown,
    config: Path,
    restart: Callable[[], None],
    *,
    pending: PendingSwitch | None = None,
) -> TvSelector:
    """`tv.select.v1`: searches again, points this PC at the TV with that opaque id and restarts.

    Each TV gets its own `tv_name`, so its pairing folder and Samsung token never overwrite those
    of the TV driven before.
    """

    async def select(tv_id: str) -> SelectOutcome:
        chosen = next((tv for tv in await find_tvs() if opaque_id(tv) == tv_id), None)
        if chosen is None:
            _log.info("troca de TV pedida pelo app: a TV não está na rede")
            return "not_found"
        if is_controlled(chosen, host, known):
            return "current"
        point_at(config, chosen, tv_name=f"tv-{tv_id}")
        _log.info("troca de TV pedida pelo app: tipo=%s; reiniciando para usá-la", chosen.kind)
        if pending is not None:
            pending.active = True
        restart()
        return "switched"

    return select
