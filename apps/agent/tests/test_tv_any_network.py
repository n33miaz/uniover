"""The TV on another range than the PC: where the search goes, and what the failure says.

Networks, cards and TVs are all fake: nothing leaves the machine."""

from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import local_networks, tv_discovery, tv_locate
from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.adapters.local_networks import (
    MAX_SWEEP_NETWORKS,
    LocalInterface,
    neighbour_blocks,
    on_other_network,
    sweep_networks,
)
from uniover_agent.adapters.tv_discovery import find_tvs
from uniover_agent.composition.connection import build_relocator
from uniover_agent.composition.tv import attach_failure_cause, build_tv
from uniover_agent.config import Settings
from uniover_agent.core import Command, CommandResult, EnvelopeFactory, EnvelopeGate, ResultStatus
from uniover_agent.core.handle_command import Handler
from uniover_agent.core.tv.failure_cause import TV_OTHER_NETWORK, name_other_network

from .test_tv_relocator import DUID, TV_INFO, Lan, read_saved

PC = LocalInterface("192.168.1.10", 24)
WIDE_PC = LocalInterface("192.168.5.10", 22)  # 192.168.4.0 to 192.168.7.255
OLD_HOST = "192.168.50.20"
NEW_HOST = "192.168.50.77"


def _blocks(items: Any) -> list[str]:
    return [str(item.network) for item in items]


def _cards(
    monkeypatch: pytest.MonkeyPatch, cards: list[LocalInterface] | None, source: str | None
) -> None:
    """`source`: the address the system would leave by to reach the TV (`None`: no route)."""
    monkeypatch.setattr(local_networks, "local_interfaces", lambda: cards)
    monkeypatch.setattr(tv_locate, "local_interfaces", lambda: cards)
    monkeypatch.setattr(tv_locate, "local_address_for", lambda host: source)


async def _search(monkeypatch: pytest.MonkeyPatch, lan: Lan, host: str = OLD_HOST) -> str | None:
    relocator = build_relocator(
        Settings(tv_host=host, tv_kind="samsung", tv_id_hint=DUID), FakeClock(), lambda: False
    )
    assert relocator is not None
    found = None
    for _ in range(3):
        found = await relocator.step()
    return found


# --- the blocks of a network wider than /24 ----------


def test_the_neighbour_blocks_are_the_nearest_ones_inside_the_real_prefix() -> None:
    assert _blocks(neighbour_blocks(WIDE_PC, 9)) == [
        "192.168.4.0/24",
        "192.168.6.0/24",
        "192.168.7.0/24",
    ]


@pytest.mark.parametrize("limit", [0, 1, 3])
def test_the_number_of_neighbour_blocks_is_a_parameter(limit: int) -> None:
    assert len(neighbour_blocks(LocalInterface("10.20.30.40", 8), limit)) == limit


@pytest.mark.parametrize("prefix", [24, 28, 32])
def test_a_network_up_to_a_slash_24_has_no_neighbours(prefix: int) -> None:
    assert neighbour_blocks(LocalInterface("192.168.1.10", prefix), 9) == []


def test_a_wrong_prefix_never_leads_out_of_the_private_ranges() -> None:
    blocks = neighbour_blocks(LocalInterface("192.168.255.10", 8), 3)
    assert _blocks(blocks) == ["192.168.254.0/24", "192.168.253.0/24", "192.168.252.0/24"]


def test_the_neighbours_come_last_and_the_total_keeps_its_limit() -> None:
    other = LocalInterface("10.0.0.2", 24)
    networks = sweep_networks(None, [WIDE_PC, other], neighbours=9)
    assert _blocks(networks) == [
        "192.168.5.0/24",
        "10.0.0.0/24",
        "192.168.4.0/24",
        "192.168.6.0/24",
    ]
    assert len(networks) == MAX_SWEEP_NETWORKS


# --- the last known address outside the ranges of the cards ----------


def test_the_old_network_counts_when_a_card_has_a_route_to_it() -> None:
    assert _blocks(sweep_networks(OLD_HOST, [PC], old_routed=True)) == [
        "192.168.1.0/24",
        "192.168.50.0/24",
    ]
    assert _blocks(sweep_networks(OLD_HOST, [PC])) == ["192.168.1.0/24"]


@pytest.mark.parametrize("host", ["8.8.8.8", "100.64.0.7", "169.254.3.4", "127.0.0.1"])
def test_an_old_address_that_is_not_private_is_never_searched(host: str) -> None:
    assert _blocks(sweep_networks(host, [PC], old_routed=True)) == ["192.168.1.0/24"]


async def test_a_tv_on_a_routed_range_is_found_again_and_saved(
    monkeypatch: pytest.MonkeyPatch, isolated_env: Path
) -> None:
    lan = Lan()
    lan.open = {(NEW_HOST, 8001): True}
    lan.rest = {NEW_HOST: TV_INFO}
    lan.install(monkeypatch)
    _cards(monkeypatch, [PC], PC.address)
    assert await _search(monkeypatch, lan) == NEW_HOST
    assert read_saved(isolated_env)["tv_host"] == NEW_HOST


@pytest.mark.parametrize("source", [None, "10.8.0.2"])
async def test_without_a_route_by_a_real_card_the_old_range_is_left_alone(
    monkeypatch: pytest.MonkeyPatch, isolated_env: Path, source: str | None
) -> None:
    """No route at all, or only the one of a VPN, whose card is never in the list."""
    lan = Lan()
    lan.install(monkeypatch)
    _cards(monkeypatch, [PC], source)
    assert await _search(monkeypatch, lan) is None
    assert {host for host in lan.contacted if host.startswith("192.168.50.")} == {OLD_HOST}


async def test_a_tv_on_the_next_block_of_a_wide_network_is_found_again(
    monkeypatch: pytest.MonkeyPatch, isolated_env: Path
) -> None:
    lan = Lan()
    lan.open = {("192.168.6.30", 8001): True}
    lan.rest = {"192.168.6.30": TV_INFO}
    lan.install(monkeypatch)
    _cards(monkeypatch, [WIDE_PC], WIDE_PC.address)
    assert await _search(monkeypatch, lan, "192.168.5.20") == "192.168.6.30"
    assert all(host.startswith("192.168.") for host in lan.contacted)
    assert {host.split(".")[2] for host in lan.contacted} == {"4", "5", "6", "7"}


@pytest.mark.parametrize(("neighbours", "found"), [(3, ["192.168.6.30"]), (0, [])])
async def test_adding_a_tv_also_looks_at_the_next_blocks(
    monkeypatch: pytest.MonkeyPatch, neighbours: int, found: list[str]
) -> None:
    monkeypatch.setattr(local_networks, "local_interfaces", lambda: [WIDE_PC])
    asked: set[str] = set()

    async def connect(host: str, port: int) -> bool:
        asked.add(host)
        return host == "192.168.6.30" and port == tv_discovery.ANDROID_REMOTE_PORT

    async def nothing(_: object) -> None:
        return None

    async def no_mdns(_: float) -> list[tv_discovery.DiscoveredTv]:
        return []

    tvs = await find_tvs(
        connect=connect,
        fetch_json=nothing,
        lookup_mac=nothing,
        discover_mdns=no_mdns,
        neighbours=neighbours,
    )
    assert [tv.host for tv in tvs] == found
    assert WIDE_PC.address not in asked
    assert len(asked) <= MAX_SWEEP_NETWORKS * 254


# --- the cause ----------


@pytest.mark.parametrize(
    ("host", "cards", "expected"),
    [
        (OLD_HOST, [PC], True),
        ("192.168.1.99", [PC], False),
        ("192.168.7.9", [WIDE_PC], False),  # another block of the same network
        ("192.168.1.99", [LocalInterface("10.0.0.2", 24), PC], False),
        ("living-room.local", [PC], False),
        ("8.8.8.8", [PC], False),
        (OLD_HOST, [], False),  # the PC has no network: nothing to compare with
        (OLD_HOST, None, False),  # the cards could not be read
    ],
)
def test_the_other_network_is_only_claimed_when_it_is_known(
    monkeypatch: pytest.MonkeyPatch, host: str, cards: list[LocalInterface] | None, expected: bool
) -> None:
    monkeypatch.setattr(local_networks, "local_interfaces", lambda: cards)
    assert on_other_network(host) is expected


def _answering(code: str | None) -> Handler:
    async def handle(command: Command) -> CommandResult:
        if code is None:
            return CommandResult(command.id, ResultStatus.OK)
        return CommandResult(command.id, ResultStatus.FAILED, "x", code)

    return handle


@pytest.mark.parametrize(
    ("code", "elsewhere", "expected"),
    [
        ("tv_unreachable", True, TV_OTHER_NETWORK),
        ("tv_unreachable", False, "tv_unreachable"),
        # The permission is never told as a matter of network.
        ("tv_permission_needed", True, "tv_permission_needed"),
        ("tv_not_paired", True, "tv_not_paired"),
        ("unsupported", True, "unsupported"),
    ],
)
async def test_only_a_tv_out_of_reach_gets_the_cause_of_the_network(
    code: str, elsewhere: bool, expected: str
) -> None:
    async def answer() -> bool:
        return elsewhere

    result = await name_other_network(_answering(code), answer)(Command("1", "tv.key.v3"))
    assert (result.command_id, result.status, result.code) == ("1", ResultStatus.FAILED, expected)


async def test_a_command_that_worked_or_a_broken_check_changes_nothing() -> None:
    async def broken() -> bool:
        raise OSError("cards")

    done = await name_other_network(_answering(None), broken)(Command("1", "tv.key.v3"))
    assert done.status is ResultStatus.OK
    failed = await name_other_network(_answering("tv_unreachable"), broken)(
        Command("1", "tv.key.v3")
    )
    assert failed.code == "tv_unreachable"


async def test_the_remote_says_the_other_network_and_the_pairing_keeps_its_codes(
    monkeypatch: pytest.MonkeyPatch, isolated_env: Path
) -> None:
    monkeypatch.setattr(local_networks, "local_interfaces", lambda: [PC])

    async def closed(host: str, port: int, wait: float = 1.0) -> bool:
        return False

    monkeypatch.setattr(tv_locate, "tcp_open", closed)
    clock = FakeClock()
    setup = build_tv(
        Settings(tv_kind="roku", tv_host=OLD_HOST),
        clock,
        FakeTransport(),
        EnvelopeFactory("pc", EnvelopeGate("pc"), clock),
    )
    assert setup is not None
    result = await setup.handlers["tv.key.v3"](Command("1", "tv.key.v3", {"key": "HOME"}))
    assert (result.status, result.code) == (ResultStatus.FAILED, TV_OTHER_NETWORK)

    handlers = {"tv.pair.v1": _answering("tv_unreachable")}
    attach_failure_cause(handlers, Settings(tv_kind="android", tv_host=OLD_HOST))
    assert (await handlers["tv.pair.v1"](Command("1", "tv.pair.v1"))).code == "tv_unreachable"
