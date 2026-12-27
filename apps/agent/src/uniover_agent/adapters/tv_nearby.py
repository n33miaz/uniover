"""As TVs achadas na rede local, no formato que o agente informa à API.

Usa a mesma varredura do `tv-find`. Nada de endereço ou MAC sai daqui: o `id` é um resumo do
identificador mais estável que a TV entregou (e, sem nenhum, do endereço), então não revela a rede
e continua igual a cada procura.
"""

import asyncio
import hashlib
import ipaddress
import logging
import socket
import tomllib
from collections import defaultdict
from collections.abc import Callable, Iterable
from pathlib import Path

from uniover_agent.adapters.known_tvs import (
    DEFAULT_TV_NAME,
    TV_FIELDS,
    current_tv,
    name_of,
    remember_tvs,
)
from uniover_agent.adapters.local_config import ConfigValue, update_config
from uniover_agent.adapters.tv_discovery import (
    DiscoveredTv,
    find_tvs,
    on_searched_network,
    same_tv,
    scan_targets,
)
from uniover_agent.core.pc.devices import clean_name
from uniover_agent.core.tv.discovery import FoundTv, SelectOutcome, TvFinder, TvSelector
from uniover_agent.core.tv.locator import TvKnown, normalize_id, normalize_mac

_ID_LENGTH = 16
# How long the last caller to give up waits for the sweep to close its sockets.
_SWEEP_CLOSE_SECONDS = 3.0
_log = logging.getLogger(__name__)


class PendingSwitch:
    """Set once this process pointed the PC at another TV and asked to restart.

    From then on a search must not sweep the network: the process stops within seconds and its
    answer would never arrive, so the API would hold the app's request until the deadline.
    """

    def __init__(self) -> None:
        self.active = False


class SharedSearch:
    """One sweep of the network at a time: whoever asks while it runs waits for the same one.

    A caller that is cancelled leaves the sweep to the others; the last one to leave stops it. A
    finished sweep is never reused, so every answer is fresh. For a single event loop.
    """

    def __init__(self) -> None:
        self._sweep: asyncio.Task[list[DiscoveredTv]] | None = None
        self._waiting = 0
        # The address of each TV in the last list the app got, by opaque id. An id that named more
        # than one TV is left out: choosing it is a guess.
        self.shown: dict[str, str] = {}

    async def __call__(self) -> list[DiscoveredTv]:
        sweep = self._sweep
        if sweep is None:
            sweep = self._sweep = asyncio.create_task(find_tvs())
            self._waiting = 0
            sweep.add_done_callback(self._forget)
        self._waiting += 1
        try:
            await asyncio.wait({sweep})  # unlike awaiting it, never passes our cancellation on
        except asyncio.CancelledError:
            if self._sweep is sweep:
                self._waiting -= 1
                if self._waiting == 0:
                    self._sweep = None
                    sweep.cancel()
                    await asyncio.wait({sweep}, timeout=_SWEEP_CLOSE_SECONDS)
            raise
        return list(sweep.result())

    def _forget(self, sweep: asyncio.Task[list[DiscoveredTv]]) -> None:
        if self._sweep is sweep:
            self._sweep = None


def opaque_id(tv: DiscoveredTv) -> str:
    # `address:` comes before the kind, so an identifier with the text of an address is another id.
    basis = f"{tv.kind}:{tv.id_hint}" if tv.id_hint else f"address:{tv.kind}:{tv.host}"
    return hashlib.sha256(f"uniover-nearby:{basis}".encode()).hexdigest()[:_ID_LENGTH]


def ambiguous_ids(tvs: Iterable[DiscoveredTv]) -> frozenset[str]:
    """The opaque ids of the TVs whose id, identifier or MAC more than one address answers with.

    The kind does not matter; one address answering as two kinds is a single TV.
    """
    answers = [
        (tv, {("opaque", opaque_id(tv)), *(("known", normalize_id(known)) for known in tv.ids)})
        for tv in tvs
    ]
    hosts: defaultdict[tuple[str, str], set[str]] = defaultdict(set)
    for tv, ids in answers:
        for known in ids:
            hosts[known].add(tv.host)
    return frozenset(
        opaque_id(tv) for tv, ids in answers if any(len(hosts[known]) > 1 for known in ids)
    )


def _answers_as(tv: DiscoveredTv, known: TvKnown) -> bool:
    if known.hint and same_tv(tv, known.hint):
        return True
    return bool(known.mac and tv.mac and normalize_mac(tv.mac) == normalize_mac(known.mac))


def controlled_hosts(tvs: Iterable[DiscoveredTv], host: str | None, known: TvKnown) -> set[str]:
    """Os endereços da TV que este agente já controla: pelo identificador, o MAC ou o endereço.

    Quando mais de um endereço responde com o identificador ou o MAC gravado, só vale o do
    endereço configurado; sem ele entre eles, nenhum.
    """
    found = list(tvs)
    claimants = {tv.host for tv in found if _answers_as(tv, known)}
    if len(claimants) > 1:
        return {address for address in claimants if address == host}
    return claimants | {tv.host for tv in found if tv.host == host}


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


def build_finder(  # noqa: PLR0913 - all optional by name, injected by the tests
    host: str | None,
    known: TvKnown,
    *,
    pc_name: str | None = None,
    networks: Callable[[], list[tuple[str, int]]] = scan_targets,
    pending: PendingSwitch | None = None,
    search: SharedSearch | None = None,
) -> TvFinder:
    pc = pc_name or socket.gethostname()
    sweep = search or SharedSearch()

    async def find() -> list[FoundTv]:
        if pending is not None and pending.active:
            # The restart for the chosen TV is on its way: the next process answers the next search.
            _log.info(
                "procura de TVs pedida pelo app: reiniciando para a TV escolhida; sem varredura"
            )
            return []
        return await _search(host, known, pc, networks, sweep)

    return find


async def _search(
    host: str | None,
    known: TvKnown,
    pc: str,
    networks: Callable[[], list[tuple[str, int]]],
    search: SharedSearch,
) -> list[FoundTv]:
    tvs = await search()
    unclear = ambiguous_ids(tvs)
    search.shown = {tv_id: tv.host for tv in tvs if (tv_id := opaque_id(tv)) not in unclear}
    mine = controlled_hosts(tvs, host, known)
    # A TV declares its name as free text: one that cannot be encoded would lose the whole list.
    found = [
        FoundTv(
            opaque_id(tv),
            tv.kind,
            clean_name(tv.name, fallback="") or None,
            tv.host in mine,
        )
        for tv in tvs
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


def point_at(config: Path, chosen: DiscoveredTv, new_name: str | None = None) -> None:
    """Writes `chosen` as this PC's TV in `agent.toml`; the previous one stays in `tvs.json`.

    A TV this PC drove before comes back under the name it had, where its pairing and permission
    are; any other gets `new_name` (without one, the name in the file stays).
    """
    previous = current_tv(config)
    slot: dict[str, ConfigValue] = {
        "tv_kind": chosen.kind,
        "tv_host": chosen.host,
        "tv_id_hint": chosen.id_hint,
        "tv_mac": chosen.mac,
    }
    record = {key: value for key, value in slot.items() if isinstance(value, str)}
    record["tv_name"] = (
        name_of(config, record) or new_name or previous.get("tv_name", DEFAULT_TV_NAME)
    )
    if record["tv_name"] != previous.get("tv_name", DEFAULT_TV_NAME):
        slot["tv_name"] = record["tv_name"]
    # The previous TV keeps its record: pointing this PC back at it needs no new search or accept.
    try:
        remember_tvs(config, previous, record)
    except OSError as exc:
        _log.warning("não consegui gravar a lista de TVs (%s)", type(exc).__name__)
    update_config(config, slot)


def _saved_slot(config: Path) -> dict[str, ConfigValue]:
    """What `point_at` replaces, as it is in the file now (`None`: the key is absent)."""
    values = tomllib.loads(config.read_text(encoding="utf-8")) if config.exists() else {}
    return {key: values.get(key) for key in TV_FIELDS}


def build_selector(  # noqa: PLR0913 - the TV driven now, where to write and the shared pieces
    host: str | None,
    known: TvKnown,
    config: Path,
    restart: Callable[[], None],
    *,
    search: SharedSearch,
    pending: PendingSwitch | None = None,
    networks: Callable[[], list[tuple[str, int]]] = scan_targets,
) -> TvSelector:
    """`tv.select.v1`: searches again, points this PC at the TV with that opaque id and restarts.

    `search` is the one of the finder: a TV is taken only at the address its last list had when the
    choice arrived. One that moved, or was not in it, needs a new search.
    Each TV keeps its own `tv_name`, so its pairing folder and Samsung token never overwrite those
    of the TV driven before. Selections run one at a time, in the order they arrived.
    """
    switch = pending or PendingSwitch()
    turn = asyncio.Lock()

    def driven(tv: DiscoveredTv, tvs: list[DiscoveredTv]) -> bool:
        if not switch.active:
            return tv.host in controlled_hosts(tvs, host, known)
        # Already switched and about to restart: the file, not this process, names the TV.
        saved = current_tv(config)
        slot = TvKnown(saved.get("tv_id_hint"), saved.get("tv_mac"))
        return tv.host in controlled_hosts(tvs, saved.get("tv_host"), slot)

    async def select(tv_id: str) -> SelectOutcome:
        # Read before waiting: a search that ends meanwhile is not the list the choice was made on.
        shown_at = search.shown.get(tv_id)
        async with turn:
            return await switch_to(tv_id, shown_at)

    async def switch_to(tv_id: str, shown_at: str | None) -> SelectOutcome:
        tvs = await search()
        if tv_id in ambiguous_ids(tvs):
            _log.warning("troca de TV pedida pelo app: mais de uma TV com o mesmo identificador")
            return "not_found"
        chosen = next((tv for tv in tvs if opaque_id(tv) == tv_id), None)
        if chosen is None:
            _log.info("troca de TV pedida pelo app: a TV não está na rede")
            return "not_found"
        if driven(chosen, tvs):
            return "current"
        if chosen.host != shown_at:
            _log.warning("troca de TV pedida pelo app: a TV não está no endereço da última procura")
            return "not_found"
        # Read again: the PC may have changed networks while the search ran.
        if not on_searched_network(chosen.host, networks()):
            _log.info("troca de TV pedida pelo app: a TV não está numa rede deste PC")
            return "not_found"
        previous = _saved_slot(config)
        point_at(config, chosen, f"tv-{tv_id}")
        try:
            restart()
        except Exception:
            # No restart is coming: the file names the TV in use again and the app may retry.
            update_config(config, previous)
            raise
        switch.active = True
        _log.info("troca de TV pedida pelo app: tipo=%s; reiniciando para usá-la", chosen.kind)
        return "switched"

    return select
