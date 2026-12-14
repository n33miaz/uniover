"""`tv-find` keeps one record per TV this PC drove, and finds a known TV again by itself.

`agent.toml` has a single `tv_*` slot: pointing the PC at a new TV used to erase everything about
the previous one, and a network with two TVs made `tv-find` give up without a terminal even when
one of them was the TV this PC already drove.
"""

import json
import tomllib
from pathlib import Path
from typing import Any

from uniover_agent.adapters.tv_discovery import DiscoveredTv
from uniover_agent.composition.system import EXIT_OK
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


def seed(path: Path) -> None:
    path.write_text(ROKU_TOML, encoding="utf-8")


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
