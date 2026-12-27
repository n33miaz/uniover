"""`tv.select.v1`: the app picks any TV this PC found on its network, not only the one it drives.

The agent searches again, finds the TV by its opaque id, writes it as this PC's TV in `agent.toml`
(keeping the previous one in `tvs.json`) and asks the supervisor to restart so the new TV is used.
Nothing of the TV's address or MAC goes back to the API.
"""

import asyncio
import json
import tomllib
from collections.abc import Awaitable, Callable
from pathlib import Path

import pytest

from uniover_agent.adapters.tv_discovery import DiscoveredTv
from uniover_agent.adapters.tv_nearby import (
    PendingSwitch,
    SharedSearch,
    ambiguous_ids,
    build_finder,
    build_selector,
    opaque_id,
)
from uniover_agent.core.domain import Command, ResultStatus
from uniover_agent.core.tv.discovery import (
    SELECT_FAILED,
    TV_NOT_FOUND,
    SelectOutcome,
    TvSelector,
    tv_select_handler,
)
from uniover_agent.core.tv.locator import TvKnown

CURRENT = DiscoveredTv("192.168.0.50", "samsung", ("duid-sala",), "Sala")
OTHER = DiscoveredTv("192.168.0.77", "android", ("serial-quarto", "AA:BB:CC:00:00:77"), "Quarto")

NETWORKS = [("192.168.0.5", 24)]


@pytest.fixture
def config(tmp_path: Path) -> Path:
    path = tmp_path / "agent.toml"
    path.write_text(
        'agent_id = "pc-1"\ntv_kind = "samsung"\ntv_host = "192.168.0.50"\n'
        'tv_id_hint = "duid-sala"\ntv_cleanup_keep = ["a"]\n',
        encoding="utf-8",
    )
    return path


@pytest.fixture
def network(monkeypatch: pytest.MonkeyPatch) -> None:
    async def scan() -> list[DiscoveredTv]:
        return [CURRENT, OTHER]

    monkeypatch.setattr("uniover_agent.adapters.tv_nearby.find_tvs", scan)


def _text(path: Path) -> str:
    return path.read_text(encoding="utf-8")


async def _listed() -> SharedSearch:
    """The search of a PC whose app was just shown the TVs on its network."""
    search = SharedSearch()
    await build_finder(CURRENT.host, TvKnown("duid-sala", None), networks=list, search=search)()
    return search


async def _selector(
    config: Path,
    restarts: list[str],
    networks: Callable[[], list[tuple[str, int]]] = lambda: NETWORKS,
) -> TvSelector:
    return build_selector(
        CURRENT.host,
        TvKnown("duid-sala", None),
        config,
        lambda: restarts.append("restart"),
        networks=networks,
        search=await _listed(),
    )


@pytest.mark.usefixtures("network")
async def test_choosing_another_found_tv_points_the_pc_at_it_and_restarts(config: Path) -> None:
    restarts: list[str] = []

    assert await (await _selector(config, restarts))(opaque_id(OTHER)) == "switched"

    values = tomllib.loads(_text(config))
    assert values["tv_kind"] == "android"
    assert values["tv_host"] == "192.168.0.77"
    assert values["tv_id_hint"] == "serial-quarto"
    assert values["tv_mac"] == "AA:BB:CC:00:00:77"
    # Each TV gets its own pairing folder and Samsung token, so the old TV's keys are kept.
    assert values["tv_name"] == f"tv-{opaque_id(OTHER)}"
    assert values["agent_id"] == "pc-1"
    assert values["tv_cleanup_keep"] == ["a"]
    known = json.loads(_text(config.with_name("tvs.json")))["tvs"]
    assert {tv["tv_id_hint"] for tv in known} == {"duid-sala", "serial-quarto"}
    assert restarts == ["restart"]


@pytest.mark.usefixtures("network")
async def test_choosing_the_tv_already_driven_changes_nothing(config: Path) -> None:
    before = _text(config)
    restarts: list[str] = []

    assert await (await _selector(config, restarts))(opaque_id(CURRENT)) == "current"

    assert _text(config) == before
    assert restarts == []


@pytest.mark.usefixtures("network")
async def test_a_tv_no_longer_on_the_network_is_not_found(config: Path) -> None:
    before = _text(config)
    restarts: list[str] = []

    assert await (await _selector(config, restarts))("0" * 16) == "not_found"

    assert _text(config) == before
    assert restarts == []


async def test_handler_answers_ok_when_switched_or_current() -> None:
    chosen: list[str] = []

    async def select(tv_id: str) -> SelectOutcome:
        chosen.append(tv_id)
        return "switched"

    result = await tv_select_handler(select)(Command("c-1", "tv.select.v1", {"tvId": "ab" * 8}))

    assert result.status is ResultStatus.OK
    assert chosen == ["ab" * 8]


async def test_handler_says_when_the_tv_is_gone_or_the_switch_failed() -> None:
    async def gone(_tv_id: str) -> SelectOutcome:
        return "not_found"

    async def broken(_tv_id: str) -> SelectOutcome:
        raise OSError("disk full")

    command = Command("c-1", "tv.select.v1", {"tvId": "ab" * 8})
    missing = await tv_select_handler(gone)(command)
    failed = await tv_select_handler(broken)(command)

    assert (missing.status, missing.code) == (ResultStatus.FAILED, TV_NOT_FOUND)
    assert (failed.status, failed.code) == (ResultStatus.FAILED, SELECT_FAILED)


async def test_handler_refuses_a_malformed_id_without_searching() -> None:
    async def select(_tv_id: str) -> SelectOutcome:
        raise AssertionError("must not search")

    result = await tv_select_handler(select)(Command("c-1", "tv.select.v1", {"tvId": "10.0.0.1"}))

    assert result.status is ResultStatus.REJECTED


async def test_a_search_after_switching_answers_at_once_without_scanning(
    config: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The app confirms the switch by searching again; a search that reaches this process after it
    chose the new TV must answer at once: the process is about to restart and will never answer a
    long sweep, so the API would hold the request until its deadline."""
    scans: list[str] = []

    async def scan() -> list[DiscoveredTv]:
        scans.append("scan")
        return [CURRENT, OTHER]

    monkeypatch.setattr("uniover_agent.adapters.tv_nearby.find_tvs", scan)
    pending = PendingSwitch()
    known = TvKnown("duid-sala", None)
    search = SharedSearch()
    select = build_selector(
        CURRENT.host,
        known,
        config,
        lambda: None,
        pending=pending,
        networks=lambda: NETWORKS,
        search=search,
    )
    find = build_finder(CURRENT.host, known, pending=pending, networks=list, search=search)

    assert len(await find()) == 2
    assert await select(opaque_id(OTHER)) == "switched"
    scans.clear()

    assert await find() == []
    assert scans == []


@pytest.mark.usefixtures("network")
async def test_a_tv_outside_the_current_networks_is_not_saved(config: Path) -> None:
    """The PC may have changed networks while the search ran."""
    before = _text(config)
    restarts: list[str] = []

    select = await _selector(config, restarts, lambda: [("10.1.2.5", 24)])

    assert await select(opaque_id(OTHER)) == "not_found"
    assert _text(config) == before
    assert restarts == []


class Sweeps:
    """A sweep that ends only when the test says so."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.started = 0
        self.cancelled = 0
        self.finish = asyncio.Event()
        monkeypatch.setattr("uniover_agent.adapters.tv_nearby.find_tvs", self.scan)

    async def scan(self) -> list[DiscoveredTv]:
        self.started += 1
        try:
            await self.finish.wait()
        except asyncio.CancelledError:
            self.cancelled += 1
            raise
        return [CURRENT, OTHER]


async def _settle() -> None:
    for _ in range(5):
        await asyncio.sleep(0)


async def test_a_search_and_a_selection_share_one_sweep(
    config: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    sweeps = Sweeps(monkeypatch)
    known = TvKnown("duid-sala", None)
    search = SharedSearch()
    find = build_finder(CURRENT.host, known, networks=list, search=search)
    select = build_selector(
        CURRENT.host, known, config, lambda: None, networks=lambda: NETWORKS, search=search
    )

    sweeps.finish.set()
    await find()
    sweeps.finish.clear()
    sweeps.started = 0

    searching = asyncio.ensure_future(find())
    selecting = asyncio.ensure_future(select(opaque_id(OTHER)))
    await _settle()
    assert sweeps.started == 1
    sweeps.finish.set()

    assert len(await searching) == 2
    assert await selecting == "switched"
    assert sweeps.started == 1
    # A finished sweep is never reused: the next search looks at the network again.
    await find()
    assert sweeps.started == 2


async def test_a_cancelled_caller_keeps_the_sweep_of_the_others(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sweeps = Sweeps(monkeypatch)
    search = SharedSearch()
    first, second = asyncio.ensure_future(search()), asyncio.ensure_future(search())
    await _settle()

    first.cancel()
    with pytest.raises(asyncio.CancelledError):
        await first
    assert sweeps.cancelled == 0
    sweeps.finish.set()

    assert await second == [CURRENT, OTHER]
    assert sweeps.started == 1


async def test_a_sweep_nobody_waits_for_stops_and_is_not_joined(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sweeps = Sweeps(monkeypatch)
    search = SharedSearch()
    only = asyncio.ensure_future(search())
    await _settle()

    only.cancel()
    with pytest.raises(asyncio.CancelledError):
        await only
    assert sweeps.cancelled == 1
    sweeps.finish.set()

    assert await search() == [CURRENT, OTHER]
    assert sweeps.started == 2


async def test_a_failed_sweep_fails_every_caller_and_the_next_one_starts_again(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def broken() -> list[DiscoveredTv]:
        await asyncio.sleep(0)
        raise OSError("no network")

    monkeypatch.setattr("uniover_agent.adapters.tv_nearby.find_tvs", broken)
    search = SharedSearch()

    results = await asyncio.gather(search(), search(), return_exceptions=True)
    assert [type(result) for result in results] == [OSError, OSError]

    sweeps = Sweeps(monkeypatch)
    sweeps.finish.set()
    assert await search() == [CURRENT, OTHER]


@pytest.mark.usefixtures("network")
async def test_selections_run_one_at_a_time_and_the_last_one_stays(config: Path) -> None:
    """Going back to the first TV before the restart must count as a change again."""
    restarts: list[str] = []
    select = await _selector(config, restarts)

    outcomes = await asyncio.gather(
        select(opaque_id(OTHER)), select(opaque_id(OTHER)), select(opaque_id(CURRENT))
    )

    assert list(outcomes) == ["switched", "current", "switched"]
    assert tomllib.loads(_text(config))["tv_host"] == CURRENT.host
    assert restarts == ["restart", "restart"]


async def test_a_second_selection_waits_for_the_first(
    config: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    running = 0
    most = 0

    class Counting(SharedSearch):
        async def __call__(self) -> list[DiscoveredTv]:
            nonlocal running, most
            running += 1
            most = max(most, running)
            await _settle()
            running -= 1
            return [CURRENT, OTHER]

    known = TvKnown("duid-sala", None)
    search = Counting()
    await build_finder(CURRENT.host, known, networks=list, search=search)()
    select = build_selector(
        CURRENT.host, known, config, lambda: None, networks=lambda: NETWORKS, search=search
    )
    await asyncio.gather(select(opaque_id(OTHER)), select(opaque_id(CURRENT)))

    assert most == 1


TWIN = DiscoveredTv("192.168.0.90", "android", OTHER.ids, "Cozinha")


async def _choose(
    config: Path,
    restarts: list[str],
    monkeypatch: pytest.MonkeyPatch,
    listed: list[DiscoveredTv],
    found: list[DiscoveredTv],
) -> SelectOutcome:
    """The app lists `listed`, then chooses `OTHER` when the network answers `found`."""
    answers = [listed, found]

    async def scan() -> list[DiscoveredTv]:
        return answers.pop(0)

    monkeypatch.setattr("uniover_agent.adapters.tv_nearby.find_tvs", scan)
    known = TvKnown("duid-sala", None)
    search = SharedSearch()
    find = build_finder(CURRENT.host, known, networks=list, search=search)
    select = build_selector(
        CURRENT.host,
        known,
        config,
        lambda: restarts.append("restart"),
        networks=lambda: NETWORKS,
        search=search,
    )
    await find()
    return await select(opaque_id(OTHER))


@pytest.mark.parametrize(
    ("listed", "found"),
    [
        ([CURRENT, OTHER, TWIN], [CURRENT, OTHER, TWIN]),
        ([CURRENT, OTHER], [CURRENT, TWIN, OTHER]),
        # Only one of the two shown answers now: which one was chosen is still unknown.
        ([CURRENT, OTHER, TWIN], [CURRENT, TWIN]),
    ],
)
async def test_two_hosts_with_one_identifier_are_refused(
    config: Path,
    monkeypatch: pytest.MonkeyPatch,
    listed: list[DiscoveredTv],
    found: list[DiscoveredTv],
) -> None:
    before = _text(config)
    restarts: list[str] = []

    assert await _choose(config, restarts, monkeypatch, listed, found) == "not_found"

    assert _text(config) == before
    assert restarts == []


@pytest.mark.parametrize("listed", [[CURRENT, TWIN], [CURRENT]], ids=["moved", "not-shown"])
async def test_a_tv_is_chosen_only_at_the_address_it_was_shown_at(
    config: Path, monkeypatch: pytest.MonkeyPatch, listed: list[DiscoveredTv]
) -> None:
    before = _text(config)
    restarts: list[str] = []

    outcome = await _choose(config, restarts, monkeypatch, listed, [CURRENT, OTHER])

    assert outcome == "not_found"
    assert (_text(config), restarts) == (before, [])


async def test_a_new_search_makes_a_tv_that_moved_available_again(
    config: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    answers = [[CURRENT, OTHER], [CURRENT, TWIN], [CURRENT, TWIN], [CURRENT, TWIN]]

    async def scan() -> list[DiscoveredTv]:
        return answers.pop(0)

    monkeypatch.setattr("uniover_agent.adapters.tv_nearby.find_tvs", scan)
    known = TvKnown("duid-sala", None)
    search = await _listed()
    select = build_selector(
        CURRENT.host, known, config, lambda: None, networks=lambda: NETWORKS, search=search
    )

    assert await select(opaque_id(OTHER)) == "not_found"
    await build_finder(CURRENT.host, known, networks=list, search=search)()
    assert await select(opaque_id(OTHER)) == "switched"
    assert tomllib.loads(_text(config))["tv_host"] == TWIN.host


async def test_a_search_still_running_does_not_change_the_address_already_shown(
    config: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The choice was made on the list before it, which had the TV at another address."""
    finish = asyncio.Event()
    answers = [[CURRENT, OTHER], [CURRENT, TWIN]]

    async def scan() -> list[DiscoveredTv]:
        found = answers.pop(0)
        if not answers:
            await finish.wait()
        return found

    monkeypatch.setattr("uniover_agent.adapters.tv_nearby.find_tvs", scan)
    before = _text(config)
    known = TvKnown("duid-sala", None)
    search = await _listed()
    find = build_finder(CURRENT.host, known, networks=list, search=search)
    select = build_selector(
        CURRENT.host, known, config, lambda: None, networks=lambda: NETWORKS, search=search
    )

    searching = asyncio.ensure_future(find())
    selecting = asyncio.ensure_future(select(opaque_id(OTHER)))
    await _settle()
    finish.set()

    assert len(await searching) == 2
    assert await selecting == "not_found"
    assert _text(config) == before


async def test_the_tv_already_driven_is_still_the_current_one_at_a_new_address(
    config: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    moved = DiscoveredTv("192.168.0.90", CURRENT.kind, CURRENT.ids, CURRENT.name)
    answers = [[CURRENT], [moved]]

    async def scan() -> list[DiscoveredTv]:
        return answers.pop(0)

    monkeypatch.setattr("uniover_agent.adapters.tv_nearby.find_tvs", scan)
    before = _text(config)

    assert await (await _selector(config, []))(opaque_id(CURRENT)) == "current"
    assert _text(config) == before


@pytest.mark.usefixtures("network")
async def test_a_failed_restart_request_can_be_repeated_and_the_search_still_answers(
    config: Path,
) -> None:
    before = tomllib.loads(_text(config))
    failures = [OSError("denied")]
    restarts: list[str] = []

    def restart() -> None:
        if failures:
            raise failures.pop()
        restarts.append("restart")

    pending = PendingSwitch()
    known = TvKnown("duid-sala", None)
    search = await _listed()
    find = build_finder(CURRENT.host, known, pending=pending, networks=list, search=search)
    select = build_selector(
        CURRENT.host,
        known,
        config,
        restart,
        pending=pending,
        networks=lambda: NETWORKS,
        search=search,
    )

    with pytest.raises(OSError, match="denied"):
        await select(opaque_id(OTHER))

    # The TV in use did not change, so neither may the file the next start reads.
    assert tomllib.loads(_text(config)) == before
    assert len(await find()) == 2
    assert await select(opaque_id(OTHER)) == "switched"
    assert restarts == ["restart"]


@pytest.mark.usefixtures("network")
async def test_a_second_switch_whose_request_fails_keeps_the_first_one(config: Path) -> None:
    calls: list[str] = []

    def restart() -> None:
        calls.append("restart")
        if len(calls) == 2:
            raise OSError("denied")

    select = build_selector(
        CURRENT.host,
        TvKnown("duid-sala", None),
        config,
        restart,
        networks=lambda: NETWORKS,
        search=await _listed(),
    )
    assert await select(opaque_id(OTHER)) == "switched"

    with pytest.raises(OSError, match="denied"):
        await select(opaque_id(CURRENT))

    # The first request still stands: the restart comes, and it uses the TV chosen first.
    assert tomllib.loads(_text(config))["tv_host"] == OTHER.host
    assert await select(opaque_id(OTHER)) == "current"


@pytest.mark.parametrize(
    "answer",
    [
        DiscoveredTv("192.168.0.90", "android", ("AA-BB-CC-00-00-77",)),  # the MAC, as identifier
        DiscoveredTv("192.168.0.90", "samsung", ("duid-new", "AA:BB:CC:00:00:77")),
        DiscoveredTv("192.168.0.90", "roku", ("SERIAL-QUARTO",)),
    ],
    ids=["same-kind", "other-kind", "identifier"],
)
async def test_an_identifier_or_mac_at_two_addresses_makes_every_answer_ambiguous(
    monkeypatch: pytest.MonkeyPatch, config: Path, answer: DiscoveredTv
) -> None:
    before = _text(config)
    restarts: list[str] = []

    async def scan() -> list[DiscoveredTv]:
        return [CURRENT, OTHER, answer]

    monkeypatch.setattr("uniover_agent.adapters.tv_nearby.find_tvs", scan)

    assert ambiguous_ids(await scan()) == {opaque_id(OTHER), opaque_id(answer)}
    for tv in (OTHER, answer):
        assert await (await _selector(config, restarts))(opaque_id(tv)) == "not_found"
    assert (_text(config), restarts) == (before, [])


async def test_one_tv_answering_by_two_protocols_at_one_address_can_be_chosen(
    monkeypatch: pytest.MonkeyPatch, config: Path
) -> None:
    twin = DiscoveredTv(OTHER.host, "samsung", ("duid-quarto", "AA:BB:CC:00:00:77"))

    async def scan() -> list[DiscoveredTv]:
        return [CURRENT, OTHER, twin]

    monkeypatch.setattr("uniover_agent.adapters.tv_nearby.find_tvs", scan)

    assert ambiguous_ids(await scan()) == frozenset()
    assert await (await _selector(config, []))(opaque_id(OTHER)) == "switched"


# A TV with no identifier, and one elsewhere whose identifier is the text of that address.
BARE = DiscoveredTv("192.168.0.77", "android", (), "Quarto")
NAMED = DiscoveredTv("192.168.0.90", "android", (BARE.host,), "Sala")
OTHER_ADDRESS = DiscoveredTv("192.168.0.91", "android")


def _scan_of(found: list[DiscoveredTv]) -> Callable[[], Awaitable[list[DiscoveredTv]]]:
    async def scan() -> list[DiscoveredTv]:
        return found

    return scan


@pytest.mark.parametrize("order", [(BARE, NAMED), (NAMED, BARE)], ids=["bare-first", "named-first"])
@pytest.mark.parametrize("chosen", [BARE, NAMED], ids=["bare", "named"])
async def test_an_identifier_with_the_text_of_an_address_is_another_tv(
    monkeypatch: pytest.MonkeyPatch,
    config: Path,
    order: tuple[DiscoveredTv, ...],
    chosen: DiscoveredTv,
) -> None:
    found = [CURRENT, *order]

    assert opaque_id(BARE) != opaque_id(NAMED)
    assert ambiguous_ids(found) == frozenset()
    monkeypatch.setattr("uniover_agent.adapters.tv_nearby.find_tvs", _scan_of(found))
    assert await (await _selector(config, []))(opaque_id(chosen)) == "switched"
    assert tomllib.loads(_text(config))["tv_host"] == chosen.host


def test_the_id_made_from_an_identifier_keeps_its_value() -> None:
    """Saved names (`tv-<id>`) carry it: another value would lose the pairing of the TV."""
    assert opaque_id(CURRENT) == "138b941b1d55c61e"
    assert opaque_id(OTHER) == "afdc495573bc6117"


async def test_one_opaque_id_at_two_addresses_is_ambiguous(
    monkeypatch: pytest.MonkeyPatch, config: Path
) -> None:
    monkeypatch.setattr("uniover_agent.adapters.tv_nearby._ID_LENGTH", 0)  # every id is the same
    before = _text(config)
    restarts: list[str] = []
    found = [BARE, OTHER_ADDRESS]

    assert ambiguous_ids(found) == {opaque_id(BARE)}
    monkeypatch.setattr("uniover_agent.adapters.tv_nearby.find_tvs", _scan_of(found))
    assert await (await _selector(config, restarts))(opaque_id(BARE)) == "not_found"
    assert (_text(config), restarts) == (before, [])


def test_one_opaque_id_from_two_kinds_at_one_address_is_a_single_tv(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("uniover_agent.adapters.tv_nearby._ID_LENGTH", 0)
    assert ambiguous_ids([BARE, DiscoveredTv(BARE.host, "samsung", ("duid-x",))]) == frozenset()


@pytest.mark.parametrize(
    ("hosts", "controlled"),
    [
        # Another device repeats the identifier of the TV at the configured address.
        ((CURRENT.host, "192.168.0.66"), [True, False]),
        # Both answer elsewhere: which one is ours is a guess.
        (("192.168.0.65", "192.168.0.66"), [False, False]),
    ],
)
async def test_only_one_of_two_tvs_with_the_same_identifier_can_be_the_controlled_one(
    hosts: tuple[str, str], controlled: list[bool], monkeypatch: pytest.MonkeyPatch
) -> None:
    async def scan() -> list[DiscoveredTv]:
        return [DiscoveredTv(host, "samsung", ("duid-sala",), "Sala") for host in hosts]

    monkeypatch.setattr("uniover_agent.adapters.tv_nearby.find_tvs", scan)
    found = await build_finder(CURRENT.host, TvKnown("duid-sala", None), networks=list)()

    assert [tv.controlled for tv in found] == controlled
