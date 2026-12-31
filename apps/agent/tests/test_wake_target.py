"""MAC for waking this PC over the network and the recovery lines of `status`."""

import sys
from dataclasses import replace

import pytest

from uniover_agent.adapters import local_networks
from uniover_agent.adapters.local_networks import (
    AdapterRow,
    WakeTarget,
    local_wake_target,
    wake_target,
)
from uniover_agent.composition.pairing import recovery_lines

WIRED = AdapterRow("192.168.1.2", 24, "Realtek PCIe GbE", "Ethernet", 6, True, "AA:BB:CC:00:00:01")
WIFI = AdapterRow("192.168.1.3", 24, "Intel Wi-Fi 6 AX201", "Wi-Fi", 71, True, "AA:BB:CC:00:00:02")
VIRTUAL = AdapterRow(
    "172.22.112.1",
    20,
    "Hyper-V Virtual Ethernet Adapter",
    "vEthernet",
    6,
    True,
    "00:15:5D:00:00:03",
)


def test_wired_card_wins_even_without_the_default_route() -> None:
    assert wake_target([WIFI, WIRED], "192.168.1.3") == WakeTarget("AA:BB:CC:00:00:01", wired=True)


@pytest.mark.parametrize("reverse", [False, True], ids=["listed", "reversed"])
@pytest.mark.parametrize("default", [0, 1], ids=["first-card", "second-card"])
def test_default_route_tie_breaker_ignores_input_order(default: int, reverse: bool) -> None:
    cards = [WIRED, replace(WIRED, address="10.0.0.2", mac="AA:BB:CC:00:00:04")]
    rows = cards[::-1] if reverse else cards
    expected = WakeTarget(cards[default].mac, wired=True)
    assert wake_target(rows, cards[default].address) == expected


def test_wifi_only_is_reported_as_not_wired() -> None:
    assert wake_target([WIFI], "192.168.1.3") == WakeTarget("AA:BB:CC:00:00:02", wired=False)


@pytest.mark.parametrize(
    "row",
    [
        VIRTUAL,
        AdapterRow(
            "192.168.1.2", 24, "Realtek PCIe GbE", "Ethernet", 6, False, "AA:BB:CC:00:00:01"
        ),
        AdapterRow("192.168.1.2", 24, "Realtek PCIe GbE", "Ethernet", 6, True),
        AdapterRow("192.168.1.2", 24, "Loopback", "Loopback", 24, True, "AA:BB:CC:00:00:05"),
    ],
)
def test_virtual_down_unknown_or_non_physical_cards_are_skipped(row: AdapterRow) -> None:
    assert wake_target([row], "192.168.1.2") is None


@pytest.mark.parametrize(
    "mac",
    [
        pytest.param("00:00:00:00:00:00", id="zeroed"),
        pytest.param("01:00:5E:00:00:01", id="multicast"),
        pytest.param("FF:FF:FF:FF:FF:FF", id="broadcast"),
        pytest.param("AA:BB:CC:00:00", id="malformed"),
    ],
)
def test_wired_card_with_an_unusable_mac_does_not_hide_the_wifi(mac: str) -> None:
    broken = replace(WIRED, mac=mac)
    assert wake_target([broken, WIFI], broken.address) == WakeTarget(WIFI.mac, wired=False)
    assert wake_target([broken], broken.address) is None


def test_outside_windows_there_is_no_target(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    assert local_wake_target() is None


def test_failed_read_gives_no_target(monkeypatch: pytest.MonkeyPatch) -> None:
    def broken() -> list[AdapterRow] | None:
        raise OSError

    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(local_networks, "_read_adapters", broken)
    assert local_wake_target() is None


def test_read_rows_go_through_the_selector(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(local_networks, "_read_adapters", lambda: [WIFI, WIRED])
    monkeypatch.setattr(local_networks, "local_ipv4", lambda: "192.168.1.3")
    assert local_wake_target() == WakeTarget("AA:BB:CC:00:00:01", wired=True)


def test_recovery_lines_show_uptime_and_mac() -> None:
    lines = recovery_lines(2 * 3600 + 15 * 60 + 59, WakeTarget("AA:BB:CC:00:00:01", wired=True))
    assert lines == ["Ligado há 2 h 15 min.", "MAC para o Wake-on-LAN: AA:BB:CC:00:00:01"]


def test_recovery_lines_warn_about_wifi_and_short_uptime() -> None:
    lines = recovery_lines(59 * 60, WakeTarget("AA:BB:CC:00:00:02", wired=False))
    assert lines[0] == "Ligado há 59 min."
    assert lines[1].endswith("(Wi-Fi: o Wake-on-LAN costuma exigir cabo)")


def test_recovery_lines_are_empty_without_readings() -> None:
    assert recovery_lines(None, None) == []
