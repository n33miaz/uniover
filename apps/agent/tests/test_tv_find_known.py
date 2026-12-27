"""`tv-find` keeps one record per TV this PC drove, and finds a known TV again by itself.

`agent.toml` has a single `tv_*` slot: pointing the PC at a new TV used to erase everything about
the previous one, and a network with two TVs made `tv-find` give up without a terminal even when
one of them was the TV this PC already drove.
"""

import json
import stat
import tomllib
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import tv_nearby
from uniover_agent.adapters.known_tvs import current_tv, load_known_tvs, name_of, remember_tvs
from uniover_agent.adapters.tv_discovery import DiscoveredTv
from uniover_agent.composition.system import EXIT_FAILURE, EXIT_OK
from uniover_agent.composition.tv import tv_find

ROKU_TOML = (
    'api_url = "https://a.test"\n'
    'tv_kind = "roku"\n'
    'tv_host = "192.168.18.3"\n'
    'tv_id_hint = "X00400FY4JAY"\n'
    'tv_mac = "20:EF:BD:F6:8F:1D"\n'
)
RAPHAEL = DiscoveredTv(
    "192.168.0.12",
    "samsung",
    ("12ce8c0c-730b-4300-84e7-3ae19e12e536", "74:6D:FA:5D:52:08"),
    "[TV] Samsung 5 Series (32)",
)
NEIGHBOUR = DiscoveredTv("192.168.0.30", "samsung", ("duid-other", "AA:BB:CC:DD:EE:30"))


def finder(*tvs: DiscoveredTv) -> Any:
    async def find(kind: str | None) -> list[DiscoveredTv]:
        return [tv for tv in tvs if kind is None or tv.kind == kind]

    return find


def seed(path: Path, text: str = ROKU_TOML) -> None:
    path.write_text(text, encoding="utf-8")


def saved(path: Path) -> dict[str, Any]:
    return tomllib.loads(path.read_text(encoding="utf-8"))


def known(isolated_env: Path) -> dict[str, dict[str, Any]]:
    path = isolated_env.with_name("tvs.json")
    items = json.loads(path.read_text(encoding="utf-8"))["tvs"]
    return {item["tv_id_hint"]: item for item in items}


async def test_pointing_the_pc_at_another_tv_keeps_the_previous_tv(isolated_env: Path) -> None:
    seed(isolated_env)
    assert await tv_find(find=finder(RAPHAEL)) == EXIT_OK
    records = known(isolated_env)
    assert records["X00400FY4JAY"] == {
        "tv_kind": "roku",
        "tv_host": "192.168.18.3",
        "tv_id_hint": "X00400FY4JAY",
        "tv_mac": "20:EF:BD:F6:8F:1D",
        "tv_name": "tv",
    }
    assert records[RAPHAEL.id_hint or ""]["tv_host"] == "192.168.0.12"
    # The single slot still names the TV the agent drives now.
    assert saved(isolated_env)["tv_kind"] == "samsung"


async def test_without_a_terminal_a_known_tv_is_chosen_among_several(isolated_env: Path) -> None:
    seed(isolated_env)
    assert await tv_find(find=finder(RAPHAEL)) == EXIT_OK
    seed(isolated_env)
    moved = DiscoveredTv("192.168.0.55", RAPHAEL.kind, RAPHAEL.ids, RAPHAEL.name)

    async def ask(prompt: str) -> str:
        raise AssertionError("a known TV needs no question")

    code = await tv_find(find=finder(NEIGHBOUR, moved), ask=ask, interactive=False)
    assert code == EXIT_OK
    slot = saved(isolated_env)
    assert (slot["tv_host"], slot["tv_id_hint"]) == ("192.168.0.55", RAPHAEL.id_hint)


async def test_a_tvs_json_that_cannot_be_written_never_loses_the_tv_found(
    isolated_env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(*_args: object) -> None:
        raise PermissionError("tvs.json is read-only")

    seed(isolated_env)
    monkeypatch.setattr(tv_nearby, "remember_tvs", refuse)
    assert await tv_find(find=finder(RAPHAEL)) == EXIT_OK
    assert saved(isolated_env)["tv_id_hint"] == RAPHAEL.id_hint


def test_a_leftover_temporary_file_does_not_block_the_record(tmp_path: Path) -> None:
    config = tmp_path / "agent.toml"
    leftover = tmp_path / "tvs.json.tmp"
    leftover.write_text("", encoding="utf-8")
    leftover.chmod(stat.S_IREAD)
    try:
        remember_tvs(config, {"tv_kind": "roku", "tv_id_hint": "X1"})
    finally:
        leftover.chmod(stat.S_IREAD | stat.S_IWRITE)
    assert [item["tv_id_hint"] for item in load_known_tvs(config)] == ["X1"]


def test_a_tv_remembered_by_mac_keeps_one_record_once_its_identifier_is_known(
    tmp_path: Path,
) -> None:
    config = tmp_path / "agent.toml"
    remember_tvs(config, {"tv_kind": "samsung", "tv_host": "h", "tv_mac": "AA:BB:CC:DD:EE:FF"})
    remember_tvs(
        config,
        {"tv_kind": "samsung", "tv_host": "h2", "tv_id_hint": "id", "tv_mac": "aa:bb:cc:dd:ee:ff"},
    )
    assert [item["tv_host"] for item in load_known_tvs(config)] == ["h2"]


def test_an_agent_toml_that_is_not_utf8_counts_as_unreadable(tmp_path: Path) -> None:
    config = tmp_path / "agent.toml"
    config.write_bytes(b'tv_kind = "\xff"\n')
    assert current_tv(config) == {}


def test_a_failed_write_leaves_no_temporary_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(*_args: object) -> None:
        raise PermissionError("tvs.json is locked")

    monkeypatch.setattr("uniover_agent.adapters.known_tvs.os.replace", refuse)
    with pytest.raises(PermissionError):
        remember_tvs(tmp_path / "agent.toml", {"tv_kind": "roku", "tv_id_hint": "X1"})
    assert list(tmp_path.iterdir()) == []


def test_a_mac_written_with_hyphens_is_the_same_tv(tmp_path: Path) -> None:
    config = tmp_path / "agent.toml"
    remember_tvs(config, {"tv_kind": "samsung", "tv_host": "h", "tv_mac": "AA-BB-CC-DD-EE-FF"})
    remember_tvs(config, {"tv_kind": "samsung", "tv_host": "h2", "tv_mac": "aa:bb:cc:dd:ee:ff"})
    assert [item["tv_host"] for item in load_known_tvs(config)] == ["h2"]


async def test_a_known_tv_saved_with_a_hyphen_mac_is_found_again(isolated_env: Path) -> None:
    seed(
        isolated_env,
        'api_url = "https://a.test"\ntv_kind = "samsung"\ntv_host = "192.168.0.12"\n'
        'tv_mac = "74-6D-FA-5D-52-08"\n',
    )
    moved = DiscoveredTv("192.168.0.55", RAPHAEL.kind, RAPHAEL.ids, RAPHAEL.name)
    assert await tv_find(find=finder(NEIGHBOUR, moved), interactive=False) == EXIT_OK
    assert saved(isolated_env)["tv_host"] == "192.168.0.55"


def test_partial_refresh_preserves_other_identifier(tmp_path: Path) -> None:
    """When a known TV is refreshed with only one identifier, the other is preserved."""
    config = tmp_path / "agent.toml"

    # Save a TV with both id_hint and mac
    remember_tvs(
        config,
        {
            "tv_kind": "samsung",
            "tv_host": "192.168.0.12",
            "tv_id_hint": "ABC123",
            "tv_mac": "AA:BB:CC:DD:EE:FF",
        },
    )
    known = load_known_tvs(config)
    assert known[0]["tv_id_hint"] == "ABC123"
    assert known[0]["tv_mac"] == "AA:BB:CC:DD:EE:FF"

    # Refresh with only id_hint (partial rediscovery) - should preserve mac
    remember_tvs(config, {"tv_kind": "samsung", "tv_host": "192.168.0.55", "tv_id_hint": "ABC123"})
    known = load_known_tvs(config)
    assert len(known) == 1
    assert known[0]["tv_host"] == "192.168.0.55"
    assert known[0]["tv_id_hint"] == "ABC123"
    assert known[0]["tv_mac"] == "AA:BB:CC:DD:EE:FF", "MAC should be preserved from previous record"


def test_partial_refresh_preserves_id_hint_when_only_mac_provided(tmp_path: Path) -> None:
    """When a known TV is refreshed with only MAC, the id_hint is preserved."""
    config = tmp_path / "agent.toml"

    # Save a TV with both id_hint and mac
    remember_tvs(
        config,
        {
            "tv_kind": "samsung",
            "tv_host": "192.168.0.12",
            "tv_id_hint": "ABC123",
            "tv_mac": "AA:BB:CC:DD:EE:FF",
        },
    )
    known = load_known_tvs(config)
    assert known[0]["tv_id_hint"] == "ABC123"
    assert known[0]["tv_mac"] == "AA:BB:CC:DD:EE:FF"

    # Refresh with only MAC (partial rediscovery) - should preserve id_hint
    remember_tvs(
        config, {"tv_kind": "samsung", "tv_host": "192.168.0.55", "tv_mac": "aa:bb:cc:dd:ee:ff"}
    )
    known = load_known_tvs(config)
    assert len(known) == 1
    assert known[0]["tv_host"] == "192.168.0.55"
    assert known[0]["tv_id_hint"] == "ABC123", "id_hint should be preserved from previous record"
    assert known[0]["tv_mac"] == "aa:bb:cc:dd:ee:ff"


def test_a_refresh_joining_two_records_leaves_one_and_keeps_others(tmp_path: Path) -> None:
    config = tmp_path / "agent.toml"
    other = {"tv_kind": "roku", "tv_host": "192.168.0.30", "tv_id_hint": "OTHER1"}
    remember_tvs(
        config,
        {"tv_kind": "samsung", "tv_host": "192.168.0.12", "tv_mac": "AA:BB:CC:DD:EE:FF"},
        other,
        {"tv_kind": "samsung", "tv_host": "192.168.0.13", "tv_id_hint": "ABC123"},
    )
    assert len(load_known_tvs(config)) == 3

    joined = {
        "tv_kind": "samsung",
        "tv_host": "192.168.0.55",
        "tv_id_hint": "ABC123",
        "tv_mac": "aa:bb:cc:dd:ee:ff",
    }
    remember_tvs(config, joined)

    assert load_known_tvs(config) == [other, joined]


SHARED_MAC = "02:00:5E:10:00:01"


def test_records_of_different_kinds_are_never_the_same_tv(tmp_path: Path) -> None:
    config = tmp_path / "agent.toml"
    roku = {"tv_kind": "roku", "tv_host": "h1", "tv_mac": SHARED_MAC, "tv_name": "sala"}
    samsung = {"tv_kind": "samsung", "tv_host": "h2", "tv_mac": SHARED_MAC}
    remember_tvs(config, roku)

    assert name_of(config, samsung) is None
    remember_tvs(config, samsung)

    assert load_known_tvs(config) == [roku, samsung]
    assert name_of(config, roku) == "sala"


def test_a_record_without_a_kind_still_matches_by_its_mac(tmp_path: Path) -> None:
    config = tmp_path / "agent.toml"
    remember_tvs(config, {"tv_host": "h1", "tv_mac": SHARED_MAC, "tv_name": "sala"})
    samsung = {"tv_kind": "samsung", "tv_host": "h2", "tv_mac": SHARED_MAC}

    assert name_of(config, samsung) == "sala"
    remember_tvs(config, samsung)

    assert load_known_tvs(config) == [{**samsung, "tv_name": "sala"}]


async def test_a_found_tv_of_another_kind_is_not_the_known_one(isolated_env: Path) -> None:
    seed(isolated_env)
    other = DiscoveredTv("192.168.18.9", "samsung", ("duid-new", "20:EF:BD:F6:8F:1D"))
    assert await tv_find(find=finder(NEIGHBOUR, other), interactive=False) == EXIT_FAILURE
    assert saved(isolated_env)["tv_host"] == "192.168.18.3"


async def test_a_known_tv_two_addresses_answer_for_is_not_chosen_alone(isolated_env: Path) -> None:
    seed(isolated_env)
    first = DiscoveredTv("192.168.18.3", "roku", ("X00400FY4JAY",))
    second = DiscoveredTv("192.168.18.9", "roku", ("X00400FY4JAY",))
    assert await tv_find(find=finder(second, first), interactive=False) == EXIT_FAILURE
    assert saved(isolated_env)["tv_host"] == "192.168.18.3"


async def test_a_known_tv_answering_by_two_protocols_at_one_address_is_found(
    isolated_env: Path,
) -> None:
    seed(
        isolated_env,
        'tv_kind = "samsung"\ntv_host = "192.168.0.12"\n'
        f'tv_id_hint = "duid-1"\ntv_mac = "{SHARED_MAC}"\n',
    )
    android = DiscoveredTv("192.168.0.55", "android", (SHARED_MAC,))
    samsung = DiscoveredTv("192.168.0.55", "samsung", ("duid-1", SHARED_MAC))
    assert await tv_find(find=finder(android, samsung), interactive=False) == EXIT_OK
    slot = saved(isolated_env)
    assert (slot["tv_kind"], slot["tv_host"]) == ("samsung", "192.168.0.55")


BY_ID = DiscoveredTv("192.168.18.3", "roku", ("X00400FY4JAY",))
BY_MAC = DiscoveredTv("192.168.18.9", "roku", ("20:EF:BD:F6:8F:1D",))


@pytest.mark.parametrize("found", [(BY_ID, BY_MAC), (BY_MAC, BY_ID)], ids=["id-first", "mac-first"])
async def test_a_known_tv_matched_by_two_unrelated_addresses_is_not_chosen_alone(
    isolated_env: Path, found: tuple[DiscoveredTv, ...]
) -> None:
    """One has its identifier, the other its MAC; the next known TV is not taken instead."""
    seed(isolated_env)
    remember_tvs(
        isolated_env,
        {"tv_kind": "samsung", "tv_host": RAPHAEL.host, "tv_id_hint": RAPHAEL.ids[0]},
    )
    before = saved(isolated_env)
    assert await tv_find(find=finder(*found, RAPHAEL), interactive=False) == EXIT_FAILURE
    assert saved(isolated_env) == before


async def test_a_known_tv_without_a_kind_matched_twice_at_one_address_is_found(
    isolated_env: Path,
) -> None:
    seed(
        isolated_env,
        f'tv_host = "192.168.0.12"\ntv_id_hint = "duid-1"\ntv_mac = "{SHARED_MAC}"\n',
    )
    android = DiscoveredTv("192.168.0.55", "android", (SHARED_MAC,))
    samsung = DiscoveredTv("192.168.0.55", "samsung", ("duid-1",))
    found = finder(NEIGHBOUR, android, samsung)
    assert await tv_find(find=found, interactive=False) == EXIT_OK
    assert saved(isolated_env)["tv_host"] == "192.168.0.55"
