"""`tv.select.v1`: the app picks any TV this PC found on its network, not only the one it drives.

The agent searches again, finds the TV by its opaque id, writes it as this PC's TV in `agent.toml`
(keeping the previous one in `tvs.json`) and asks the supervisor to restart so the new TV is used.
Nothing of the TV's address or MAC goes back to the API.
"""

import json
import tomllib
from pathlib import Path

import pytest

from uniover_agent.adapters.tv_discovery import DiscoveredTv
from uniover_agent.adapters.tv_nearby import (
    PendingSwitch,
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


def _selector(config: Path, restarts: list[str]) -> TvSelector:
    return build_selector(
        CURRENT.host, TvKnown("duid-sala", None), config, lambda: restarts.append("restart")
    )


@pytest.mark.usefixtures("network")
async def test_choosing_another_found_tv_points_the_pc_at_it_and_restarts(config: Path) -> None:
    restarts: list[str] = []

    assert await _selector(config, restarts)(opaque_id(OTHER)) == "switched"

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

    assert await _selector(config, restarts)(opaque_id(CURRENT)) == "current"

    assert _text(config) == before
    assert restarts == []


@pytest.mark.usefixtures("network")
async def test_a_tv_no_longer_on_the_network_is_not_found(config: Path) -> None:
    before = _text(config)
    restarts: list[str] = []

    assert await _selector(config, restarts)("0" * 16) == "not_found"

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
    select = build_selector(CURRENT.host, known, config, lambda: None, pending=pending)
    find = build_finder(CURRENT.host, known, pending=pending, networks=list)

    assert len(await find()) == 2
    assert await select(opaque_id(OTHER)) == "switched"
    scans.clear()

    assert await find() == []
    assert scans == []
