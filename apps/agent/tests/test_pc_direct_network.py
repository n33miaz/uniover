"""Que endereços o canal direto aceita e oferece: só os da rede local, dos dois lados."""

import ipaddress
from dataclasses import dataclass

import pytest

from uniover_agent.adapters.pc_direct_network import (
    candidate_is_lan,
    direct_host_addresses,
    filter_offer_candidates,
    is_lan_address,
)
from uniover_agent.config import Settings, require_pc_direct_extra_ranges
from uniover_agent.core.pc import lan
from uniover_agent.core.pc.lan import parse_extra_range


@pytest.mark.parametrize(
    "address",
    [
        "192.168.1.9",
        "10.0.0.7",
        "172.16.5.4",
        "172.31.255.1",
        "169.254.10.20",
        "fd12:3456::1",
        "fe80::1%12",
    ],
)
def test_the_local_network_addresses_are_accepted(address: str) -> None:
    assert is_lan_address(address)


@pytest.mark.parametrize(
    "address",
    [
        "8.8.8.8",
        "100.64.0.5",  # CGNAT (Tailscale e provedores): não é a rede de casa
        "2001:4860:4860::8888",
        "0.0.0.0",
        "224.0.0.251",
        "abc-123.local",
        "exemplo.com",
        "",
        "não é endereço",
        "127.0.0.1",
        "::1",
    ],
)
def test_public_names_loopback_and_odd_addresses_are_not(address: str) -> None:
    assert not is_lan_address(address)


def test_loopback_is_accepted_only_when_a_test_allows_it(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(lan, "ALLOW_LOOPBACK", True)

    assert is_lan_address("127.0.0.1")


OFFER_LINES = [
    "v=0",
    "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
    "a=candidate:1 1 udp 2122260223 192.168.1.9 50000 typ host",
    "a=candidate:2 1 udp 2122194687 abc-123.local 50001 typ host",
    "a=candidate:3 1 udp 1686052607 203.0.114.5 50002 typ srflx raddr 0.0.0.0 rport 0",
    "a=candidate:4 1 tcp 1518280447 192.168.1.9 9 typ host tcptype active",
    "a=candidate:5 1 udp 2122129151 2606:4700::7 50003 typ host",
    "a=candidate:6 1 udp 2122063615 fd00::7 50004 typ host",
    "a=candidate:7 1 udp 2121998079 100.64.1.1 50005 typ host",
    "a=candidate:8 1 udp 2121932543 relay.exemplo.com 3478 typ relay",
    "a=fingerprint:sha-256 AA",
]


def test_the_offer_keeps_only_udp_candidates_of_the_local_network() -> None:
    kept = filter_offer_candidates(OFFER_LINES)

    candidates = [line for line in kept if line.startswith("a=candidate")]
    assert [line.split()[4] for line in candidates] == ["192.168.1.9", "fd00::7"]
    # O resto da oferta passa como está.
    assert "v=0" in kept
    assert "a=fingerprint:sha-256 AA" in kept


def test_a_truncated_candidate_line_is_dropped() -> None:
    assert filter_offer_candidates(["a=candidate:1 1 udp 1 192.168.1.9"]) == []


@dataclass
class FakeIp:
    ip: str | tuple[str, int, int]


@dataclass
class FakeAdapter:
    nice_name: str
    name: str
    ips: list[FakeIp]


def adapters() -> list[FakeAdapter]:
    return [
        FakeAdapter(
            "Ethernet",
            "{A}",
            [
                FakeIp("192.168.1.2"),
                FakeIp(("fd00::2", 0, 0)),
                FakeIp(("2804:14d::2", 0, 0)),
                FakeIp(("fe80::2", 0, 7)),
            ],
        ),
        FakeAdapter("Wi-Fi", "{B}", [FakeIp("10.1.1.5"), FakeIp("169.254.9.9")]),
        FakeAdapter("vEthernet (WSL (Hyper-V firewall))", "{C}", [FakeIp("172.21.208.1")]),
        FakeAdapter("vEthernet (Default Switch)", "{D}", [FakeIp("172.18.96.1")]),
        FakeAdapter("Tailscale", "{E}", [FakeIp("100.101.102.103")]),
        FakeAdapter("VPN - Empresa", "{F}", [FakeIp("10.99.0.2")]),
        FakeAdapter("Loopback Pseudo-Interface 1", "{G}", [FakeIp("127.0.0.1")]),
        FakeAdapter("Ethernet 3", "VMware Network Adapter VMnet8", [FakeIp("192.168.80.1")]),
        FakeAdapter("Docker Desktop", "{H}", [FakeIp("192.168.65.1")]),
    ]


def test_only_the_physical_private_ipv4_and_ula_ipv6_interfaces_are_offered(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("ifaddr.get_adapters", adapters)

    # Sem o IPv6 global (endereço público do PC), o enlace local, a VPN, o WSL, o Hyper-V, o Docker e as virtuais.
    assert direct_host_addresses(True, True) == ["192.168.1.2", "fd00::2", "10.1.1.5"]


def test_a_pc_whose_only_lan_address_is_on_a_hyper_v_external_switch_still_offers_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    only_virtual = [
        FakeAdapter("vEthernet (External)", "{X}", [FakeIp("192.168.1.50")]),
        FakeAdapter("vEthernet (WSL (Hyper-V firewall))", "{C}", [FakeIp("172.21.208.1")]),
        FakeAdapter("Tailscale", "{E}", [FakeIp("100.101.102.103")]),
        FakeAdapter("VPN - Empresa", "{F}", [FakeIp("10.99.0.2")]),
    ]
    monkeypatch.setattr("ifaddr.get_adapters", lambda: only_virtual)

    # Sem interface física, as virtuais servem; VPN e túnel nunca.
    assert direct_host_addresses(True, True) == ["192.168.1.50", "172.21.208.1"]


def test_a_physical_interface_always_wins_over_the_virtual_ones(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("ifaddr.get_adapters", adapters)

    assert "172.21.208.1" not in direct_host_addresses(True, True)


def test_the_ip_family_flags_are_honored(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("ifaddr.get_adapters", adapters)

    assert direct_host_addresses(True, False) == ["192.168.1.2", "10.1.1.5"]
    assert direct_host_addresses(False, True) == ["fd00::2"]


def test_the_home_cable_and_the_phone_hotspot_are_both_offered(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Cabo na rede da TV (sem internet) e Wi-Fi no ponto de acesso do celular: o celular que é o
    próprio ponto de acesso alcança o PC pelo Wi-Fi, então nenhuma das duas placas pode sumir."""
    windows_names = [
        FakeAdapter("Realtek PCIe GbE Family Controller", "{A}", [FakeIp("192.168.1.2")]),
        FakeAdapter("Intel(R) Wi-Fi 6 AX201 160MHz", "{B}", [FakeIp("10.27.62.170")]),
        FakeAdapter("Remote NDIS based Internet Sharing Device", "{C}", [FakeIp("10.42.0.5")]),
    ]
    monkeypatch.setattr("ifaddr.get_adapters", lambda: windows_names)

    assert direct_host_addresses(True, False) == ["192.168.1.2", "10.27.62.170", "10.42.0.5"]


@pytest.mark.parametrize(
    "address",
    [
        "192.0.2.1",  # documentação (TEST-NET-1)
        "198.18.0.1",  # benchmarking
        "198.51.100.7",
        "::ffff:192.168.1.5",  # IPv4 dentro de IPv6: não se confia
        "fec0::1",  # site-local obsoleto
        "2002:c0a8:101::1",  # 6to4
    ],
)
def test_reserved_ranges_that_are_not_a_home_network_are_refused(address: str) -> None:
    assert not is_lan_address(address)


@pytest.mark.parametrize(
    "address",
    [
        "192.168.1.9",
        "10.1.2.3",
        "172.16.0.1",
        "172.31.255.254",
        "169.254.9.9",
        "fd12::7",
        "fe80::1%12",
    ],
)
def test_home_networks_are_accepted(address: str) -> None:
    assert is_lan_address(address)


@pytest.mark.parametrize(
    "line",
    [
        "candidate:1 1 udp 1 192.168.1.9 5000 typ host",
        "a=candidate:1 1 UDP 1 192.168.1.9 5000 typ host generation 0",
        "candidate:5 1 udp 1 fd00::7 5000 typ prflx raddr 0.0.0.0 rport 0",
    ],
)
def test_a_udp_candidate_on_the_local_network_is_accepted(line: str) -> None:
    assert candidate_is_lan(line)


@pytest.mark.parametrize(
    "line",
    [
        "candidate:1 1 tcp 1 192.168.1.9 9 typ host tcptype active",
        "candidate:2 1 udp 1 192.168.1.9 3478 typ relay",
        "candidate:3 1 udp 1 8.8.8.8 5000 typ srflx",
        "candidate:4 1 udp 1 meu-pc.local 5000 typ host",
        "candidate:5 1 udp 1 192.168.1.9 5000 host",
        "candidate:6 1 udp 1 192.168.1.9",
        "",
    ],
)
def test_other_candidates_are_refused(line: str) -> None:
    assert not candidate_is_lan(line)


# ---- faixas extras (VPN) configuradas ----------------------------------------------------------

CGNAT = (ipaddress.ip_network("100.64.0.0/10"),)


@pytest.mark.parametrize(
    "cidr",
    [
        "100.64.0.0/10",
        "100.100.0.0/16",
        "192.168.50.0/24",
        "10.1.0.0/16",
        "fd00::/8",
        "fd12:3456::/48",
    ],
)
def test_a_valid_extra_range_parses(cidr: str) -> None:
    assert parse_extra_range(cidr) == ipaddress.ip_network(cidr)


@pytest.mark.parametrize(
    "cidr",
    [
        "não é um cidr",  # valor inválido
        "100.64.0.0/33",  # prefixo impossível
        "100.64.0.5/10",  # bits de host no CIDR (leitura estrita)
        "8.8.8.0/24",  # faixa pública
        "203.0.113.0/24",  # faixa pública
        "10.0.0.0/8",  # mais ampla que o /10 do CGNAT
        "100.64.0.0/9",  # mais ampla que o /10 do CGNAT
        "0.0.0.0/0",  # a internet inteira
        "2001:db8::/32",  # IPv6 fora de ULA
        "::/0",  # a internet inteira (IPv6)
        "",
    ],
)
def test_an_invalid_extra_range_is_refused(cidr: str) -> None:
    assert parse_extra_range(cidr) is None


def test_a_cgnat_address_is_accepted_only_with_the_configured_range() -> None:
    assert not is_lan_address("100.64.0.5")
    assert is_lan_address("100.64.0.5", CGNAT)
    # Fora da faixa configurada, segue recusado.
    assert not is_lan_address("100.128.0.1", CGNAT)
    # A faixa extra não dispensa as recusas de sempre.
    assert not is_lan_address("8.8.8.8", CGNAT)
    assert not is_lan_address("127.0.0.1", CGNAT)
    assert not is_lan_address("exemplo.com", CGNAT)


def test_a_cgnat_candidate_is_kept_only_with_the_configured_range() -> None:
    line = "candidate:1 1 udp 1 100.64.1.1 5000 typ host"
    assert not candidate_is_lan(line)
    assert candidate_is_lan(line, CGNAT)
    # TCP e relay seguem recusados mesmo dentro da faixa.
    assert not candidate_is_lan("candidate:2 1 tcp 1 100.64.1.1 9 typ host tcptype active", CGNAT)
    assert not candidate_is_lan("candidate:3 1 udp 1 100.64.1.1 3478 typ relay", CGNAT)


def test_the_offer_keeps_the_cgnat_candidate_only_with_the_configured_range() -> None:
    def addresses(lines: list[str]) -> list[str]:
        return [line.split()[4] for line in lines if line.startswith("a=candidate")]

    assert "100.64.1.1" not in addresses(filter_offer_candidates(OFFER_LINES))
    assert "100.64.1.1" in addresses(filter_offer_candidates(OFFER_LINES, CGNAT))


@pytest.mark.parametrize(
    ("configured", "extra"),
    [
        ([], []),
        (["100.101.102.0/24"], ["100.101.102.103"]),
        (["192.168.1.0/24", "100.101.102.0/24"], ["100.101.102.103"]),
        (
            ["100.101.102.0/24", "100.101.0.0/16", "fd12:3456::/48", "8.8.8.0/24", "inválido"],
            ["100.101.102.103", "fd12:3456::2"],
        ),
        (["0.0.0.0/0", "::/0", "100.101.102.103/24"], []),
    ],
)
def test_valid_extra_ranges_add_local_addresses_without_duplicates(
    monkeypatch: pytest.MonkeyPatch,
    configured: list[str],
    extra: list[str],
) -> None:
    listed = [
        *adapters(),
        FakeAdapter(
            "WireGuard",
            "{I}",
            [FakeIp(("fd12:3456::2", 0, 0)), FakeIp("100.102.1.2"), FakeIp("8.8.8.8")],
        ),
    ]
    monkeypatch.setattr("ifaddr.get_adapters", lambda: listed)
    ranges = require_pc_direct_extra_ranges(Settings(pc_direct_extra_ranges=configured))

    baseline = ["192.168.1.2", "fd00::2", "10.1.1.5"]
    assert direct_host_addresses(True, True, ranges) == [*baseline, *extra]


def test_a_non_empty_range_keeps_the_default_addresses_outside_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("ifaddr.get_adapters", adapters)
    ranges = require_pc_direct_extra_ranges(Settings(pc_direct_extra_ranges=["100.101.102.0/24"]))

    offered = direct_host_addresses(True, True, ranges)

    assert offered == ["192.168.1.2", "fd00::2", "10.1.1.5", "100.101.102.103"]


def test_a_non_empty_range_with_no_matching_address_offers_the_default_addresses(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("ifaddr.get_adapters", adapters)
    ranges = (ipaddress.ip_network("100.200.0.0/16"),)

    assert direct_host_addresses(True, True, ranges) == ["192.168.1.2", "fd00::2", "10.1.1.5"]


def test_extra_addresses_respect_ip_family_and_drop_the_ones_outside_the_range(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    listed = [
        FakeAdapter("vEthernet (External)", "{A}", [FakeIp("192.168.1.50")]),
        FakeAdapter("Tailscale", "{B}", [FakeIp("100.101.102.103"), FakeIp(("fd12::2", 0, 0))]),
    ]
    monkeypatch.setattr("ifaddr.get_adapters", lambda: listed)
    ranges = (ipaddress.ip_network("100.64.0.0/10"), ipaddress.ip_network("fd12::/16"))

    assert direct_host_addresses(True, True, ranges) == [
        "192.168.1.50",
        "100.101.102.103",
        "fd12::2",
    ]
    assert direct_host_addresses(True, False, ranges) == ["192.168.1.50", "100.101.102.103"]
    assert direct_host_addresses(False, True, ranges) == ["fd12::2"]


def test_an_address_on_two_adapters_is_offered_once_without_extra_ranges(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    listed = [
        FakeAdapter("Ethernet", "{A}", [FakeIp("192.168.1.10")]),
        FakeAdapter("Ethernet 2", "{B}", [FakeIp("192.168.1.10"), FakeIp("10.0.0.5")]),
        FakeAdapter("Wi-Fi", "{C}", [FakeIp("10.0.0.5")]),
    ]
    monkeypatch.setattr("ifaddr.get_adapters", lambda: listed)

    assert direct_host_addresses(True, True) == ["192.168.1.10", "10.0.0.5"]


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("192.168.1.5", True),
        ("172.16.0.1", True),
        ("10.1.2.3", True),
        ("fd00::1", True),
        ("100.64.0.1", False),
        ("198.18.0.1", False),
        ("169.254.1.1", False),
        ("fe80::1", False),
        ("::ffff:10.0.0.1", False),
        ("nome.local", False),
    ],
)
def test_rfc1918_or_ula_helper_is_strict(text: str, expected: bool) -> None:
    from uniover_agent.core.pc.lan import is_rfc1918_or_ula

    assert is_rfc1918_or_ula(text) is expected


def test_a_reserved_non_rfc1918_adapter_address_is_not_offered(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    listed = [
        FakeAdapter("Ethernet", "{A}", [FakeIp("198.18.0.5"), FakeIp("192.168.1.10")]),
    ]
    monkeypatch.setattr("ifaddr.get_adapters", lambda: listed)

    assert direct_host_addresses(True, True) == ["192.168.1.10"]
