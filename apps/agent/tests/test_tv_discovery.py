"""TV discovery: the subnet scan over fake networks (no real sweep)."""

import asyncio

import pytest

from uniover_agent.adapters import tv_discovery
from uniover_agent.adapters.local_networks import local_ipv4
from uniover_agent.adapters.tv_discovery import (
    ANDROID_REMOTE_PORT,
    SAMSUNG_REST_PORT,
    DiscoveredTv,
    find_tvs,
    same_tv,
    scan_hosts,
    subnet_hosts,
)

from .support_tv_discovery import SAMSUNG_INFO, FakeNetwork


async def test_finds_a_samsung_by_its_rest_answer() -> None:
    network = FakeNetwork({"192.168.0.20": {SAMSUNG_REST_PORT}}, {"192.168.0.20": SAMSUNG_INFO})
    found = await network.scan(["192.168.0.10", "192.168.0.20"])
    assert found == [
        DiscoveredTv(
            "192.168.0.20",
            "samsung",
            ("11111111-2222-3333-4444-555555555555", "AA:BB:CC:DD:EE:01"),
            "[TV] Sala",
        )
    ]
    assert found[0].id_hint == "11111111-2222-3333-4444-555555555555"


async def test_a_samsung_without_duid_falls_back_to_the_wifi_mac() -> None:
    info = {"device": {"type": "Samsung SmartTV", "wifiMac": "aa-bb-cc-dd-ee-02"}}
    network = FakeNetwork({"192.168.0.21": {SAMSUNG_REST_PORT}}, {"192.168.0.21": info})
    [tv] = await network.scan(["192.168.0.21"])
    assert (tv.ids, tv.name) == (("AA:BB:CC:DD:EE:02",), None)


@pytest.mark.parametrize(
    "duid",
    ["", "uuid:", "x" * 129, "a\x7fb", "a\nb", "a\x00b", "\ud800", 7, None],
    ids=["empty", "prefix", "long", "del", "newline", "nul", "surrogate", "number", "null"],
)
async def test_an_unusable_duid_is_ignored_and_the_mac_names_the_tv(duid: object) -> None:
    device = {"type": "Samsung SmartTV", "duid": duid, "wifiMac": "AA:BB:CC:DD:EE:02"}
    network = FakeNetwork(
        {"192.168.0.21": {SAMSUNG_REST_PORT}}, {"192.168.0.21": {"device": device}}
    )
    [tv] = await network.scan(["192.168.0.21"])
    assert tv.ids == ("AA:BB:CC:DD:EE:02",)


def test_an_unusable_roku_serial_is_ignored() -> None:
    info = {"serial-number": "x" * 129, "wifi-mac": "aa:bb:cc:dd:ee:03"}
    tv = tv_discovery.roku_found("192.168.0.22", info)
    assert tv is not None
    assert tv.ids == ("AA:BB:CC:DD:EE:03",)


async def test_other_devices_on_port_8001_are_not_samsung_tvs() -> None:
    network = FakeNetwork(
        {"192.168.0.30": {SAMSUNG_REST_PORT}, "192.168.0.31": {SAMSUNG_REST_PORT}},
        {"192.168.0.30": {"device": {"type": "Impressora"}}, "192.168.0.31": None},
    )
    assert await network.scan(["192.168.0.30", "192.168.0.31"]) == []


async def test_finds_an_android_tv_by_the_remote_port_and_reads_its_mac_from_arp() -> None:
    network = FakeNetwork(
        {"192.168.0.40": {ANDROID_REMOTE_PORT}}, arp={"192.168.0.40": "AA:BB:CC:00:00:09"}
    )
    assert await network.scan(["192.168.0.40"]) == [
        DiscoveredTv("192.168.0.40", "android", ("AA:BB:CC:00:00:09",))
    ]


async def test_an_android_tv_without_arp_has_no_id_hint() -> None:
    network = FakeNetwork({"192.168.0.41": {ANDROID_REMOTE_PORT}})
    [tv] = await network.scan(["192.168.0.41"])
    assert tv.id_hint is None


async def test_an_empty_network_finds_nothing() -> None:
    assert await FakeNetwork({}).scan(["192.168.0.1", "192.168.0.2"]) == []
    assert await FakeNetwork({}).scan([]) == []


async def test_several_tvs_come_back_ordered_by_address() -> None:
    network = FakeNetwork(
        {"192.168.0.9": {ANDROID_REMOTE_PORT}, "192.168.0.100": {SAMSUNG_REST_PORT}},
        {"192.168.0.100": SAMSUNG_INFO},
    )
    found = await network.scan(["192.168.0.100", "192.168.0.9"])
    assert [tv.host for tv in found] == ["192.168.0.9", "192.168.0.100"]


async def test_the_scan_gives_up_at_the_deadline_and_keeps_what_it_found() -> None:
    network = FakeNetwork({"192.168.0.50": {ANDROID_REMOTE_PORT}})
    original = network.connect

    async def slow(host: str, port: int) -> bool:
        if host == "192.168.0.99":
            await asyncio.sleep(30)
        return await original(host, port)

    found = await scan_hosts(
        ["192.168.0.50", "192.168.0.99"],
        connect=slow,
        fetch_json=network.fetch_json,
        lookup_mac=network.lookup_mac,
        deadline=0.3,
    )
    assert [tv.host for tv in found] == ["192.168.0.50"]


async def test_find_tvs_scans_the_other_253_hosts_and_filters_by_kind() -> None:
    network = FakeNetwork(
        {"10.1.2.20": {SAMSUNG_REST_PORT}, "10.1.2.21": {ANDROID_REMOTE_PORT}},
        {"10.1.2.20": SAMSUNG_INFO},
    )

    async def search(kind: str | None) -> list[DiscoveredTv]:
        return await find_tvs(
            kind,  # type: ignore[arg-type]
            local="10.1.2.5",
            connect=network.connect,
            fetch_json=network.fetch_json,
            lookup_mac=network.lookup_mac,
        )

    assert [tv.kind for tv in await search(None)] == ["samsung", "android"]
    assert [tv.host for tv in await search("android")] == ["10.1.2.21"]
    # 253 endereços x 3 portas (Samsung, Android TV e Roku) por varredura (o do PC fica de fora).
    assert network.connects == 2 * 3 * 253


async def test_find_tvs_without_a_route_finds_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(tv_discovery, "local_ipv4", lambda: None)
    assert await find_tvs() == []


def test_subnet_hosts_is_the_slash_24_without_the_pc_itself() -> None:
    hosts = subnet_hosts("192.168.7.33")
    assert len(hosts) == 253
    assert "192.168.7.33" not in hosts
    assert hosts[0] == "192.168.7.1"
    assert hosts[-1] == "192.168.7.254"


def test_subnet_hosts_treats_a_slash_32_as_a_slash_30_without_the_pc() -> None:
    assert subnet_hosts("192.168.7.33", prefix=32) == ["192.168.7.34"]


def test_local_ipv4_is_an_address_or_nothing() -> None:
    address = local_ipv4()
    assert address is None or address.count(".") == 3


def test_same_tv_matches_any_known_id_ignoring_case_and_prefix() -> None:
    tv = DiscoveredTv("1.2.3.4", "samsung", ("abc-123", "AA:BB:CC:DD:EE:01"))
    assert same_tv(tv, "ABC-123")
    assert same_tv(tv, "uuid:abc-123")
    assert same_tv(tv, "aa:bb:cc:dd:ee:01")
    assert not same_tv(tv, "outra")
    assert not same_tv(DiscoveredTv("1.2.3.5", "android"), "abc-123")
