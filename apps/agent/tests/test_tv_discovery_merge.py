"""TV discovery: mDNS announcements merged with the subnet scan."""

import asyncio
from typing import Any

import pytest

from uniover_agent.adapters import local_networks, tv_discovery
from uniover_agent.adapters.local_networks import LocalInterface
from uniover_agent.adapters.tv_discovery import (
    ANDROID_REMOTE_PORT,
    SAMSUNG_REST_PORT,
    DiscoveredTv,
    find_tvs,
)

from .support_tv_discovery import SAMSUNG_INFO, FakeNetwork, Journal


def _scan_network() -> FakeNetwork:
    return FakeNetwork(
        {"10.1.2.21": {ANDROID_REMOTE_PORT}, "10.1.2.40": {SAMSUNG_REST_PORT}},
        {"10.1.2.40": SAMSUNG_INFO},
    )


async def _find(
    kind: str | None, mdns: Any, network: FakeNetwork | None = None
) -> list[DiscoveredTv]:
    network = network or _scan_network()
    return await find_tvs(
        kind,  # type: ignore[arg-type]
        local="10.1.2.5",
        connect=network.connect,
        fetch_json=network.fetch_json,
        lookup_mac=network.lookup_mac,
        discover_mdns=mdns,
    )


async def test_find_tvs_adds_what_mdns_found_to_the_scan_without_duplicates() -> None:
    async def mdns(listen_seconds: float) -> list[DiscoveredTv]:
        return [
            DiscoveredTv("10.1.2.21", "android", name="Sala"),
            DiscoveredTv("10.1.2.77", "android", name="Só no anúncio"),
        ]

    found = await _find(None, mdns)
    assert [(tv.host, tv.kind, tv.name) for tv in found] == [
        ("10.1.2.21", "android", "Sala"),
        ("10.1.2.40", "samsung", "[TV] Sala"),
        ("10.1.2.77", "android", "Só no anúncio"),
    ]


@pytest.mark.parametrize(
    "address",
    [
        "10.9.9.20",  # a subnet this PC has no card on
        "8.8.8.8",
        "127.0.0.1",
        "224.0.0.251",
        "255.255.255.255",
        "0.0.0.0",  # noqa: S104 - an address to refuse, nothing listens on it
        "10.1.2.0",
        "10.1.2.255",
        "10.1.2.5",  # this PC
        "tv.local",
    ],
)
async def test_an_announced_address_outside_the_searched_networks_is_left_out(
    address: str,
) -> None:
    async def mdns(listen_seconds: float) -> list[DiscoveredTv]:
        return [DiscoveredTv(address, "android", name="Fora")]

    found = await _find(None, mdns)
    assert [tv.host for tv in found] == ["10.1.2.21", "10.1.2.40"]


async def test_an_announced_tv_on_any_network_card_counts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Each card counts with its real size: only the sweep stops at a /24."""
    cards = [LocalInterface("192.168.0.5", 23), LocalInterface("10.1.2.5", 24)]
    monkeypatch.setattr(local_networks, "local_interfaces", lambda: cards)
    network = FakeNetwork({})

    async def mdns(listen_seconds: float) -> list[DiscoveredTv]:
        hosts = ("192.168.1.30", "10.1.2.31", "192.168.2.30")
        return [DiscoveredTv(host, "android") for host in hosts]

    found = await find_tvs(
        "android",
        connect=network.connect,
        fetch_json=network.fetch_json,
        lookup_mac=network.lookup_mac,
        discover_mdns=mdns,
    )
    assert [tv.host for tv in found] == ["10.1.2.31", "192.168.1.30"]


def test_another_address_of_this_pc_on_the_same_network_is_not_a_tv(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cards = [LocalInterface("192.168.0.5", 24), LocalInterface("192.168.0.6", 24)]
    monkeypatch.setattr(local_networks, "local_interfaces", lambda: cards)
    targets = tv_discovery.scan_targets()

    assert not tv_discovery.on_searched_network("192.168.0.6", targets)
    assert tv_discovery.on_searched_network("192.168.0.7", targets)


@pytest.mark.parametrize("local", [None, "10.1.2.5"])
async def test_many_announcements_cause_one_adapter_listing(
    monkeypatch: pytest.MonkeyPatch, local: str | None
) -> None:
    listings: list[str] = []

    def cards() -> list[LocalInterface]:
        listings.append("read")
        return [LocalInterface("10.1.2.5", 24), LocalInterface("10.1.2.6", 24)]

    monkeypatch.setattr(local_networks, "local_interfaces", cards)
    network = FakeNetwork({})

    async def mdns(listen_seconds: float) -> list[DiscoveredTv]:
        return [DiscoveredTv(f"10.1.2.{last}", "android") for last in range(1, 201)]

    found = await find_tvs(
        "android",
        local=local,
        connect=network.connect,
        fetch_json=network.fetch_json,
        lookup_mac=network.lookup_mac,
        discover_mdns=mdns,
    )
    assert len(found) == 198  # all but the two addresses of this PC
    assert listings == ["read"]


async def test_find_tvs_keeps_the_scan_result_when_mdns_fails() -> None:
    async def mdns(listen_seconds: float) -> list[DiscoveredTv]:
        raise RuntimeError("sem multicast")

    found = await _find("android", mdns)
    assert [tv.host for tv in found] == ["10.1.2.21"]


async def test_find_tvs_does_not_ask_mdns_for_a_samsung() -> None:
    asked: list[float] = []

    async def mdns(listen_seconds: float) -> list[DiscoveredTv]:
        asked.append(listen_seconds)
        return [DiscoveredTv("10.9.9.20", "android")]

    found = await _find("samsung", mdns)
    assert [tv.host for tv in found] == ["10.1.2.40"]
    assert asked == []


async def test_mdns_runs_beside_the_scan_not_after_it() -> None:
    started = asyncio.Event()
    seen: list[bool] = []

    async def mdns(listen_seconds: float) -> list[DiscoveredTv]:
        started.set()
        return []

    class Probing(FakeNetwork):
        async def connect(self, host: str, port: int) -> bool:
            await asyncio.sleep(0)
            seen.append(started.is_set())
            return await super().connect(host, port)

    await _find("android", mdns, Probing({}))
    assert seen
    assert all(seen)


async def test_find_tvs_cancelled_from_outside_cancels_and_awaits_the_mdns_task() -> None:
    journal = Journal()
    network = _scan_network()

    async def slow_connect(host: str, port: int) -> bool:
        await asyncio.sleep(30)
        return False

    async def mdns(listen_seconds: float) -> list[DiscoveredTv]:
        try:
            await asyncio.sleep(30)
        except asyncio.CancelledError:
            journal.events.append("mdns.cancelled")
            await asyncio.sleep(0.01)  # fechar os soquetes leva um instante
            journal.events.append("mdns.closed")
            raise
        return []

    task = asyncio.create_task(
        find_tvs(
            "android",
            local="10.1.2.5",
            connect=slow_connect,
            fetch_json=network.fetch_json,
            lookup_mac=network.lookup_mac,
            discover_mdns=mdns,
        )
    )
    await asyncio.sleep(0.05)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    # O cancelamento só volta a quem chamou depois de a escuta acabar de fechar.
    assert journal.events == ["mdns.cancelled", "mdns.closed"]


async def test_find_tvs_whose_scan_fails_cancels_and_awaits_the_mdns_task(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    journal = Journal()

    async def broken_scan(*args: Any, **kwargs: Any) -> list[DiscoveredTv]:
        await asyncio.sleep(0.02)
        raise RuntimeError("varredura quebrada")

    async def mdns(listen_seconds: float) -> list[DiscoveredTv]:
        try:
            await asyncio.sleep(30)
        finally:
            await asyncio.sleep(0.01)
            journal.events.append("mdns.closed")
        return []

    monkeypatch.setattr(tv_discovery, "scan_hosts", broken_scan)
    with pytest.raises(RuntimeError, match="varredura quebrada"):
        await find_tvs("android", local="10.1.2.5", discover_mdns=mdns)
    assert journal.events == ["mdns.closed"]
