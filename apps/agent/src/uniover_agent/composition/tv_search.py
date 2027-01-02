"""Finding TVs on the network and choosing one, from the app or the `tv-find` command."""

import asyncio
import sys
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass

from uniover_agent.adapters.known_tvs import (
    TvRecord,
    current_tv,
    load_known_tvs,
    tv_ids,
)
from uniover_agent.adapters.maintenance_signals import RuntimeFlagSignals
from uniover_agent.adapters.tv_discovery import DiscoveredTv, TvKindName
from uniover_agent.adapters.tv_nearby import (
    PendingSwitch,
    SharedSearch,
    ambiguous_ids,
    build_finder,
    build_selector,
    opaque_id,
    point_at,
)
from uniover_agent.composition.samsung_phone import driven_ids
from uniover_agent.composition.system import EXIT_FAILURE, EXIT_OK
from uniover_agent.composition.tv_parked import ParkedTvs, power_on_the_named_tv
from uniover_agent.composition.tv_parked_off import ParkedPowerOff, power_off_the_named_tv
from uniover_agent.composition.tv_setup import TvSetup
from uniover_agent.config import Settings, config_path
from uniover_agent.core import (
    DISCOVERY_CAPABILITY,
    EnvelopeFactory,
    Handler,
    TvKnown,
    tv_discover_handler,
)
from uniover_agent.core.tv.discovery import SELECT_CAPABILITY, tv_select_handler
from uniover_agent.core.tv.locator import normalize_id
from uniover_agent.core.tv.question_target import (
    POWER_OFF_TARGET_CAPABILITY,
    POWER_ON_TARGET_CAPABILITY,
    TARGET_CAPABILITY,
    only_for_this_tv,
)
from uniover_agent.ports import Clock, SecretStore, Transport


@dataclass(frozen=True, slots=True)
class TvSearch:
    """The search for TVs and the choice of one: all a PC with no TV set answers about TVs."""

    handlers: dict[str, Handler]
    capabilities: tuple[str, ...]
    background_commands: frozenset[str]
    # Another TV was chosen and this process is about to restart for it.
    switching: Callable[[], bool] = lambda: False
    # The address each TV had in the last search, by opaque id.
    shown: Callable[[], Mapping[str, str]] = dict


def build_search(
    host: str | None, known: TvKnown, transport: Transport, envelopes: EnvelopeFactory
) -> TvSearch:
    """`tv.discover.v1` and `tv.select.v1`; `host` and `known` are the TV driven now, if any.

    The network is searched only when one of the two commands arrives.
    """
    pending = PendingSwitch()
    search = SharedSearch()
    finder = build_finder(host, known, pending=pending, search=search)
    # Any found TV can be chosen from the app: the agent points at it and restarts to use it.
    selector = build_selector(
        host,
        known,
        config_path(),
        RuntimeFlagSignals().request_restart,
        pending=pending,
        search=search,
    )
    handlers = {
        "tv.discover.v1": tv_discover_handler(finder, transport, envelopes),
        "tv.select.v1": tv_select_handler(selector),
    }
    return TvSearch(
        handlers,
        (DISCOVERY_CAPABILITY, SELECT_CAPABILITY),
        frozenset(handlers),
        lambda: pending.active,
        lambda: search.shown,
    )


def attach_discovery(
    setup: TvSetup, settings: Settings, clock: Clock, secrets: SecretStore | None = None
) -> None:
    """Acrescenta `tv.discover.v1`: ao adicionar uma TV, o app mostra as que estão na rede."""
    search = build_search(settings.tv_host, setup.known, setup.transport, setup.envelopes)
    setup.handlers.update(search.handlers)
    # By name: `scripts/check-registries.mjs` reads these lines.
    setup.background_commands.add("tv.discover.v1")
    setup.background_commands.add("tv.select.v1")
    setup.capabilities.extend(search.capabilities)
    host, kind, known = settings.tv_host, settings.tv_kind, setup.known

    def is_this_tv(tv_id: str) -> bool:
        if (address := search.shown().get(tv_id)) is not None:
            return address == host
        # No search since the start: the id comes from an identifier, or from the address.
        return host is not None and tv_id in driven_ids(host, kind, known)

    if setup.phone is not None:
        # A PC that is leaving this TV drives it no longer.
        setup.phone.is_this_tv = lambda tv_id: not search.switching() and is_this_tv(tv_id)

    parked = ParkedTvs(config_path(), settings, clock, leaving=search.switching)
    setup.closers.append(parked.aclose)
    if settings.tv_parked_check_seconds > 0:
        setup.background.append(parked.follow)
    if "tv.power.on.v1" in setup.handlers:
        setup.handlers["tv.power.on.v1"] = power_on_the_named_tv(
            setup.handlers["tv.power.on.v1"], parked, search.switching, is_this_tv
        )
        setup.capabilities.append(POWER_ON_TARGET_CAPABILITY)
    setup.handlers["tv.power.off.v1"] = power_off_the_named_tv(
        setup.handlers.get("tv.power.off.v1"),
        parked,
        ParkedPowerOff(parked, settings, clock, secrets),
        search.switching,
        is_this_tv,
    )
    setup.capabilities.append(POWER_OFF_TARGET_CAPABILITY)

    asking = [name for name in ("tv.permission.request.v1", "tv.pair.v1") if name in setup.handlers]
    for name in asking:
        setup.handlers[name] = only_for_this_tv(
            setup.handlers[name], search.switching, is_this_tv, parked.silent
        )
    if asking:
        setup.capabilities.append(TARGET_CAPABILITY)


async def ask_line(prompt: str) -> str:
    try:
        return await asyncio.to_thread(input, prompt)
    except EOFError:
        return ""


def _known_among(tvs: Sequence[DiscoveredTv], known: Sequence[TvRecord]) -> DiscoveredTv | None:
    """The first found TV this PC drove before, in `known` order (the current TV comes first).

    `None` when more than one address answers for it: which one it is, only a person can say.
    """
    for record in known:
        ids = tv_ids(record)
        found = [tv for tv in tvs if (record.get("tv_kind") or tv.kind) == tv.kind]
        matches = [tv for tv in found if ids & {normalize_id(i) for i in tv.ids}]
        if matches:
            alone = len({tv.host for tv in matches}) == 1
            return matches[0] if alone and opaque_id(matches[0]) not in ambiguous_ids(tvs) else None
    return None


def _describe(tv: DiscoveredTv) -> str:
    label = {"samsung": "Samsung", "roku": "Roku"}.get(tv.kind, "Android TV")
    return f"{label} {tv.name} em {tv.host}" if tv.name else f"{label} em {tv.host}"


async def search_and_save(
    kind: TvKindName | None,
    *,
    find: Callable[[TvKindName | None], Awaitable[list[DiscoveredTv]]],
    ask: Callable[[str], Awaitable[str]],
    interactive: bool | None,
) -> int:
    """Search, choose one TV (asking if there are several) and write it to the config."""
    print("Procurando a TV na rede (leva alguns segundos)...")
    tvs = await find(kind)
    if not tvs:
        print(
            "Não encontrei nenhuma TV. Confira se ela está ligada e no mesmo Wi-Fi deste PC.",
            file=sys.stderr,
        )
        return EXIT_FAILURE
    config = config_path()
    previous = current_tv(config)
    chosen = tvs[0]
    if len(tvs) > 1:
        if interactive is None:
            interactive = sys.stdin.isatty()
        # Without a terminal, a TV this PC drove before is the answer nobody is there to give.
        mine = None if interactive else _known_among(tvs, [previous, *load_known_tvs(config)])
        if mine is not None:
            chosen = mine
        elif not interactive:
            print(
                "Há mais de uma TV na rede; rode `uniover-agent tv-find` num terminal para "
                "escolher, ou informe o tipo com --kind.",
                file=sys.stderr,
            )
            return EXIT_FAILURE
        else:
            print("Encontrei mais de uma TV:")
            for number, tv in enumerate(tvs, start=1):
                print(f"  {number}) {_describe(tv)}")
            answer = (await ask(f"Qual é a sua? (1-{len(tvs)}): ")).strip()
            if not answer.isdigit() or not 1 <= int(answer) <= len(tvs):
                print("Escolha inválida.", file=sys.stderr)
                return EXIT_FAILURE
            chosen = tvs[int(answer) - 1]
    point_at(config, chosen)
    print(f"TV encontrada: {_describe(chosen)}.")
    if chosen.id_hint is None:
        print(
            "Aviso: esta TV não informa um identificador; se o endereço dela mudar, "
            "rode `uniover-agent tv-find` de novo."
        )
    return EXIT_OK
