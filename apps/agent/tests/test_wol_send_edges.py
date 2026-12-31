"""Envio do Wake-on-LAN: para onde o pacote vai e o que acontece quando o envio falha."""

import logging
from typing import Any

import pytest

from uniover_agent.adapters import wol
from uniover_agent.adapters.local_networks import LocalInterface

from .conftest import REAL_WOL_SEND

MAC = "aa:bb:cc:dd:ee:ff"


class Socket:
    def __init__(self, failing: frozenset[str] = frozenset()) -> None:
        self.failing = failing
        self.bound: str | None = None
        self.sent: list[tuple[str | None, str, int]] = []

    def __enter__(self) -> Socket:
        self.bound = None
        return self

    def __exit__(self, *_: object) -> None:
        return None

    def setsockopt(self, *_: Any) -> None:
        return None

    def bind(self, address: tuple[str, int]) -> None:
        if address[0] in self.failing:
            raise OSError("placa sem rede")
        self.bound = address[0]

    def sendto(self, payload: bytes, target: tuple[str, int]) -> None:
        assert payload == wol.magic_packet(MAC)
        self.sent.append((self.bound, *target))


def use_network(
    monkeypatch: pytest.MonkeyPatch,
    sock: Socket,
    *,
    toward_tv: str | None,
    default: str | None,
    cards: list[LocalInterface] | None = None,
) -> None:
    monkeypatch.setattr(wol, "_send", REAL_WOL_SEND)
    monkeypatch.setattr(wol, "_new_socket", lambda: sock)
    monkeypatch.setattr(wol, "local_address_for", lambda _host: toward_tv)
    monkeypatch.setattr(wol, "local_ipv4", lambda: default)
    monkeypatch.setattr(wol, "local_interfaces", lambda: cards)


@pytest.mark.parametrize("bad", ["", "aa:bb:cc:dd:ee", "aabbccddeeff", "gg:bb:cc:dd:ee:ff"])
def test_an_invalid_mac_makes_no_packet(bad: str) -> None:
    with pytest.raises(ValueError, match="MAC"):
        wol.magic_packet(bad)


def test_the_packet_is_six_ff_and_the_mac_sixteen_times() -> None:
    packet = wol.magic_packet("  AA-BB-CC-DD-EE-FF ")
    assert packet == b"\xff" * 6 + bytes.fromhex("aabbccddeeff") * 16


@pytest.mark.parametrize(
    ("toward_tv", "default", "source"),
    [
        ("192.168.5.20", "10.0.0.2", "192.168.5.20"),
        (None, "10.0.0.2", "10.0.0.2"),
    ],
)
async def test_wake_leaves_from_the_interface_that_reaches_the_tv(
    monkeypatch: pytest.MonkeyPatch, toward_tv: str | None, default: str, source: str
) -> None:
    sock = Socket()
    use_network(monkeypatch, sock, toward_tv=toward_tv, default=default)

    assert await wol.send_wake_on_lan(MAC, "192.168.5.50") is True

    directed = f"{source.rpartition('.')[0]}.255"
    assert sock.sent == [
        (source, directed, 9),
        (source, directed, 7),
        (source, "255.255.255.255", 9),
        (source, "255.255.255.255", 7),
    ]


async def test_wake_goes_to_the_real_broadcast_of_every_active_card(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sock = Socket(frozenset({"172.16.0.9"}))
    cards = [
        LocalInterface("172.16.0.9", 24),
        LocalInterface("10.0.4.20", 22),
        LocalInterface("192.168.0.12", 24),
    ]
    use_network(monkeypatch, sock, toward_tv="10.0.4.20", default="10.0.4.20", cards=cards)

    assert await wol.send_wake_on_lan(MAC, "10.0.6.50") is True

    assert sock.sent == [
        (source, target, port)
        for source, directed in (("10.0.4.20", "10.0.7.255"), ("192.168.0.12", "192.168.0.255"))
        for target in (directed, "255.255.255.255")
        for port in (9, 7)
    ]


async def test_wake_also_leaves_by_a_route_the_card_filter_does_not_list(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sock = Socket()
    cards = [LocalInterface("192.168.0.12", 24)]
    use_network(monkeypatch, sock, toward_tv="10.9.0.2", default="192.168.0.12", cards=cards)

    assert await wol.send_wake_on_lan(MAC, "10.9.0.50") is True

    assert {source for source, _target, _port in sock.sent} == {"192.168.0.12", "10.9.0.2"}


async def test_wake_without_a_local_address_uses_only_the_global_broadcast(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sock = Socket()
    use_network(monkeypatch, sock, toward_tv=None, default=None)

    assert await wol.send_wake_on_lan(MAC, "192.168.5.50") is True

    assert sock.sent == [(None, "255.255.255.255", 9), (None, "255.255.255.255", 7)]


@pytest.mark.parametrize(("mac", "failing"), [("nope", frozenset()), (MAC, {"10.0.0.2"})])
async def test_wake_reports_failure_instead_of_raising(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    mac: str,
    failing: frozenset[str],
) -> None:
    sock = Socket(frozenset(failing))
    use_network(monkeypatch, sock, toward_tv="10.0.0.2", default=None)

    with caplog.at_level(logging.WARNING, logger=wol.__name__):
        assert await wol.send_wake_on_lan(mac, "10.0.0.50") is False

    assert sock.sent == []
    assert "Wake-on-LAN" in caplog.text


async def test_one_failing_interface_does_not_stop_the_others(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sock = Socket(frozenset({"192.168.0.10"}))
    monkeypatch.setattr(wol, "_new_socket", lambda: sock)
    interfaces = [LocalInterface("192.168.0.10", 24), LocalInterface("10.1.0.5", 24)]

    assert await wol.send_wake_to_local_networks(MAC, lambda: interfaces) == 1
    assert {source for source, _target, _port in sock.sent} == {"10.1.0.5"}


async def test_every_interface_failing_raises(monkeypatch: pytest.MonkeyPatch) -> None:
    sock = Socket(frozenset({"192.168.0.10"}))
    monkeypatch.setattr(wol, "_new_socket", lambda: sock)

    with pytest.raises(OSError, match="placa sem rede"):
        await wol.send_wake_to_local_networks(MAC, lambda: [LocalInterface("192.168.0.10", 24)])


@pytest.mark.parametrize("found", [None, []])
async def test_without_a_local_network_nothing_is_sent(found: list[LocalInterface] | None) -> None:
    assert await wol.send_wake_to_local_networks(MAC, lambda: found) == 0
