"""Bordas do módulo `local_networks`: filtro de placas, leitura com falha, ordem da rota padrão,
recorte das redes a varrer e comparação de redes. Tudo com placas e sockets falsos (nada sai
pela rede e nada depende do Windows)."""

import socket
import sys
from collections.abc import Iterator
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters import local_networks
from uniover_agent.adapters.local_networks import (
    MAX_SWEEP_NETWORKS,
    AdapterRow,
    LocalInterface,
    is_virtual_adapter,
    local_interfaces,
    local_ipv4,
    network_signature,
    same_network,
    sweep_networks,
    usable_interfaces,
)


def _row(  # noqa: PLR0913
    address: str,
    *,
    kind: int = 71,
    up: bool = True,
    prefix: int = 24,
    description: str = "Intel(R) Wi-Fi 6 AX201",
    friendly_name: str = "Wi-Fi",
) -> AdapterRow:
    return AdapterRow(address, prefix, description, friendly_name, kind, up)


def _set_platform(monkeypatch: pytest.MonkeyPatch, name: str) -> None:
    """Troca o `sys` só dentro do módulo (o `sys.platform` global fica como está)."""
    monkeypatch.setattr(local_networks, "sys", SimpleNamespace(platform=name))


def _networks(items: Any) -> list[str]:
    return [str(item.network) for item in items]


# --- is_virtual_adapter ----------


@pytest.mark.parametrize(
    ("description", "friendly_name"),
    [
        ("HYPER-V Virtual Ethernet", ""),  # maiúsculas
        ("", "vEthernet (Default Switch)"),  # só o nome amigável
        ("Realtek PCIe GbE", "OpenVPN Connection"),  # só o nome amigável, marcador de VPN
        ("TAP-Windows Adapter V9", ""),
        ("Fortinet SSL VPN Virtual Ethernet", ""),
        ("Cisco AnyConnect Secure Mobility", ""),
        ("Microsoft 6to4 Adapter", ""),
        ("Bluetooth Device (Personal Area Network)", ""),
    ],
)
def test_virtual_markers_match_in_either_field_ignoring_case(
    description: str, friendly_name: str
) -> None:
    assert is_virtual_adapter(description, friendly_name) is True


@pytest.mark.parametrize(
    ("description", "friendly_name"),
    [
        ("", ""),  # sem texto algum
        ("Intel(R) Wi-Fi 6 AX201 160MHz", "Wi-Fi"),
        ("Realtek PCIe GbE Family Controller", "Ethernet 2"),
        ("Qualcomm Atheros AR9485", "Conexão sem fio"),
    ],
)
def test_real_adapters_are_not_taken_for_virtual_ones(description: str, friendly_name: str) -> None:
    assert is_virtual_adapter(description, friendly_name) is False


def test_the_friendly_name_is_optional() -> None:
    assert is_virtual_adapter("Intel(R) Ethernet I219-V") is False
    assert is_virtual_adapter("WireGuard Tunnel") is True


def test_a_marker_split_across_the_two_fields_does_not_match() -> None:
    # Os dois campos são unidos por um espaço: "v" + "pn" não vira "vpn".
    assert is_virtual_adapter("Adaptador v", "pn") is False


# --- usable_interfaces ----------


def test_no_rows_means_no_interfaces() -> None:
    assert usable_interfaces([]) == []


def test_rows_can_come_from_a_one_shot_iterator() -> None:
    def generate() -> Iterator[AdapterRow]:
        yield _row("192.168.1.10")
        yield _row("192.168.1.10")  # repetida
        yield _row("10.0.0.4", kind=6)

    assert usable_interfaces(generate()) == [
        LocalInterface("192.168.1.10", 24),
        LocalInterface("10.0.0.4", 24),
    ]


@pytest.mark.parametrize(
    "address",
    ["", "   ", "not-an-ip", "192.168.1", "192.168.1.256", "192.168.1.1.1", "::1", "fe80::1"],
)
def test_addresses_that_are_not_ipv4_are_skipped_without_error(address: str) -> None:
    assert usable_interfaces([_row(address)]) == []


@pytest.mark.parametrize(
    "address",
    [
        "0.0.0.0",  # noqa: S104 - não especificado
        "224.0.0.251",  # multicast
        "240.0.0.1",  # reservado
        "255.255.255.255",
        "9.255.255.255",  # logo antes do 10/8
        "11.0.0.0",  # logo depois do 10/8
        "172.15.255.255",  # logo antes do 172.16/12
        "172.32.0.0",  # logo depois do 172.16/12
        "192.167.255.255",
        "192.169.0.0",
        "100.64.0.1",  # CGNAT
        "8.8.8.8",
    ],
)
def test_addresses_just_outside_the_private_ranges_are_left_out(address: str) -> None:
    assert usable_interfaces([_row(address)]) == []


@pytest.mark.parametrize(
    "address",
    [
        "10.0.0.0",
        "10.255.255.255",
        "172.16.0.0",
        "172.31.255.255",
        "192.168.0.0",
        "192.168.255.255",
    ],
)
def test_the_edges_of_the_private_ranges_are_kept(address: str) -> None:
    assert usable_interfaces([_row(address)]) == [LocalInterface(address, 24)]


def test_the_same_address_with_another_prefix_is_a_different_interface() -> None:
    rows = [_row("192.168.1.10", prefix=24), _row("192.168.1.10", prefix=28)]
    assert usable_interfaces(rows) == [
        LocalInterface("192.168.1.10", 24),
        LocalInterface("192.168.1.10", 28),
    ]


def test_the_order_of_the_rows_is_kept() -> None:
    rows = [_row("192.168.2.1"), _row("10.0.0.1"), _row("172.16.0.1")]
    assert [item.address for item in usable_interfaces(rows)] == [
        "192.168.2.1",
        "10.0.0.1",
        "172.16.0.1",
    ]


@pytest.mark.parametrize("kind", [0, 1, 23, 24, 53, 131, 243, 244, 999])
def test_only_ethernet_and_wifi_adapter_types_pass(kind: int) -> None:
    assert usable_interfaces([_row("192.168.1.10", kind=kind)]) == []


@pytest.mark.parametrize("kind", [6, 71])
def test_ethernet_and_wifi_adapter_types_both_pass(kind: int) -> None:
    assert usable_interfaces([_row("192.168.1.10", kind=kind)]) == [
        LocalInterface("192.168.1.10", 24)
    ]


def test_a_virtual_name_in_the_friendly_name_alone_drops_the_row() -> None:
    row = _row("192.168.1.10", description="Realtek USB GbE", friendly_name="vEthernet (WSL)")
    assert usable_interfaces([row]) == []


def test_a_down_adapter_with_a_good_address_is_dropped_even_if_another_row_repeats_it() -> None:
    rows = [_row("192.168.1.10", up=False), _row("192.168.1.10", up=True)]
    assert usable_interfaces(rows) == [LocalInterface("192.168.1.10", 24)]


# --- local_ipv4 ----------


class _FakeProbe:
    """Socket UDP falso: só responde ao `connect` e ao `getsockname`."""

    def __init__(self, *, name: str = "192.168.1.10", fail: bool = False) -> None:
        self.name = name
        self.fail = fail
        self.connected_to: tuple[str, int] | None = None

    def __enter__(self) -> _FakeProbe:
        return self

    def __exit__(self, *exc: object) -> None:
        return None

    def connect(self, target: tuple[str, int]) -> None:
        if self.fail:
            raise OSError("Network is unreachable")
        self.connected_to = target

    def getsockname(self) -> tuple[str, int]:
        return (self.name, 50000)


def _install_probe(monkeypatch: pytest.MonkeyPatch, probe: _FakeProbe) -> None:
    monkeypatch.setattr(socket, "socket", lambda *args, **kwargs: probe)


def test_local_ipv4_returns_the_address_of_the_default_route(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    probe = _FakeProbe(name="10.1.2.3")
    _install_probe(monkeypatch, probe)
    assert local_ipv4() == "10.1.2.3"
    # Endereço de documentação (RFC 5737): o `connect` UDP só consulta a rota.
    assert probe.connected_to == ("192.0.2.1", 9)


def test_local_ipv4_is_none_without_a_default_route(monkeypatch: pytest.MonkeyPatch) -> None:
    _install_probe(monkeypatch, _FakeProbe(fail=True))
    assert local_ipv4() is None


@pytest.mark.parametrize("name", ["0.0.0.0", "0.1.2.3"])  # noqa: S104
def test_local_ipv4_treats_a_zero_network_address_as_no_address(
    monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    _install_probe(monkeypatch, _FakeProbe(name=name))
    assert local_ipv4() is None


# --- local_interfaces ----------


def _no_default_route(monkeypatch: pytest.MonkeyPatch, address: str | None = None) -> None:
    monkeypatch.setattr(local_networks, "local_ipv4", lambda: address)


def _use_hostname_list(monkeypatch: pytest.MonkeyPatch, addresses: list[str]) -> None:
    _set_platform(monkeypatch, "linux")
    monkeypatch.setattr(socket, "gethostname", lambda: "pc-da-sala")
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, family: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, 0)) for address in addresses
        ],
    )


def test_outside_windows_the_hostname_addresses_are_used_with_a_slash_24(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _use_hostname_list(monkeypatch, ["127.0.0.1", "192.168.1.10", "172.17.0.1"])
    _no_default_route(monkeypatch)
    # O loopback cai fora; 172.17.0.1 é privado e, sem nome de placa, passa (prefixo 24).
    assert local_interfaces() == [
        LocalInterface("192.168.1.10", 24),
        LocalInterface("172.17.0.1", 24),
    ]


def test_the_default_route_interface_comes_first_and_the_rest_keep_their_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _use_hostname_list(monkeypatch, ["10.0.0.5", "192.168.1.10", "172.20.10.2", "192.168.5.5"])
    _no_default_route(monkeypatch, "172.20.10.2")
    assert [item.address for item in local_interfaces() or []] == [
        "172.20.10.2",
        "10.0.0.5",
        "192.168.1.10",
        "192.168.5.5",
    ]


def test_a_default_route_outside_the_list_leaves_the_order_alone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _use_hostname_list(monkeypatch, ["192.168.2.2", "192.168.1.1"])
    _no_default_route(monkeypatch, "10.9.9.9")
    assert [item.address for item in local_interfaces() or []] == ["192.168.2.2", "192.168.1.1"]


def test_a_failed_hostname_lookup_is_none_not_an_empty_list(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _set_platform(monkeypatch, "linux")
    monkeypatch.setattr(socket, "gethostname", lambda: "pc-da-sala")

    def broken(*args: object, **kwargs: object) -> list[Any]:
        raise socket.gaierror("Name or service not known")

    monkeypatch.setattr(socket, "getaddrinfo", broken)
    _no_default_route(monkeypatch)
    assert local_interfaces() is None


def test_a_successful_lookup_that_filters_everything_is_an_empty_list(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _use_hostname_list(monkeypatch, ["127.0.0.1", "169.254.1.2", "8.8.8.8"])
    _no_default_route(monkeypatch)
    assert local_interfaces() == []


def test_an_empty_hostname_lookup_is_an_empty_list(monkeypatch: pytest.MonkeyPatch) -> None:
    _use_hostname_list(monkeypatch, [])
    _no_default_route(monkeypatch)
    assert local_interfaces() == []


@pytest.mark.parametrize("error", [OSError("boom"), AttributeError("sem WinDLL"), ValueError("x")])
def test_a_windows_read_error_falls_back_to_the_hostname_list(
    monkeypatch: pytest.MonkeyPatch, error: Exception
) -> None:
    _use_hostname_list(monkeypatch, ["192.168.1.10"])
    _set_platform(monkeypatch, "win32")

    def failing() -> list[AdapterRow] | None:
        raise error

    monkeypatch.setattr(local_networks, "_read_adapters", failing)
    _no_default_route(monkeypatch)
    assert local_interfaces() == [LocalInterface("192.168.1.10", 24)]


def test_an_unexpected_windows_read_error_is_not_swallowed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _set_platform(monkeypatch, "win32")

    def failing() -> list[AdapterRow] | None:
        raise RuntimeError("defeito de verdade")

    monkeypatch.setattr(local_networks, "_read_adapters", failing)
    _no_default_route(monkeypatch)
    with pytest.raises(RuntimeError):
        local_interfaces()


def test_a_windows_read_that_returns_none_falls_back_to_the_hostname_list(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _use_hostname_list(monkeypatch, ["10.0.0.7"])
    _set_platform(monkeypatch, "win32")
    monkeypatch.setattr(local_networks, "_read_adapters", lambda: None)
    _no_default_route(monkeypatch)
    assert local_interfaces() == [LocalInterface("10.0.0.7", 24)]


def test_a_windows_read_with_no_rows_does_not_fall_back(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Lista vazia é uma leitura que deu certo: a lista do nome da máquina não entra."""
    _use_hostname_list(monkeypatch, ["192.168.1.10"])
    _set_platform(monkeypatch, "win32")
    monkeypatch.setattr(local_networks, "_read_adapters", lambda: [])
    _no_default_route(monkeypatch)
    assert local_interfaces() == []


def test_a_windows_read_keeps_the_real_prefix_and_drops_virtual_rows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rows = [
        _row("192.168.1.10", prefix=24),
        _row("172.20.10.2", prefix=28),
        _row("172.28.176.1", kind=6, description="Hyper-V Virtual Ethernet Adapter"),
    ]
    _set_platform(monkeypatch, "win32")
    monkeypatch.setattr(local_networks, "_read_adapters", lambda: rows)
    _no_default_route(monkeypatch, "172.20.10.2")
    assert local_interfaces() == [
        LocalInterface("172.20.10.2", 28),
        LocalInterface("192.168.1.10", 24),
    ]


# --- network_signature ----------


async def test_the_signature_is_empty_when_the_read_failed_or_found_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(local_networks, "local_interfaces", lambda: None)
    assert await network_signature() == frozenset()
    monkeypatch.setattr(local_networks, "local_interfaces", lambda: [])
    assert await network_signature() == frozenset()


async def test_two_interfaces_in_the_same_network_make_one_signature_entry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        local_networks,
        "local_interfaces",
        lambda: [LocalInterface("192.168.1.10", 24), LocalInterface("192.168.1.77", 24)],
    )
    assert await network_signature() == frozenset({"192.168.1.0/24"})


async def test_the_signature_uses_the_real_prefix_not_the_clamped_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A assinatura é a rede de verdade (/8), não o recorte da varredura (/24).
    monkeypatch.setattr(local_networks, "local_interfaces", lambda: [LocalInterface("10.1.2.3", 8)])
    assert await network_signature() == frozenset({"10.0.0.0/8"})


async def test_the_signature_tells_apart_the_same_address_in_networks_of_different_size(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        local_networks, "local_interfaces", lambda: [LocalInterface("172.20.10.2", 28)]
    )
    small = await network_signature()
    monkeypatch.setattr(
        local_networks, "local_interfaces", lambda: [LocalInterface("172.20.10.2", 24)]
    )
    assert small != await network_signature()


# --- sweep_networks ----------


HOME = LocalInterface("192.168.1.10", 24)
HOTSPOT = LocalInterface("172.20.10.2", 28)


def test_nothing_at_all_sweeps_nothing() -> None:
    assert sweep_networks(None, None) == []
    assert sweep_networks(None, []) == []
    assert sweep_networks("", []) == []


def test_an_empty_old_host_is_ignored_even_when_the_read_failed() -> None:
    assert sweep_networks("", None) == []


def test_a_name_as_old_host_with_a_failed_read_sweeps_nothing() -> None:
    assert sweep_networks("tv-da-sala.local", None) == []


def test_an_invalid_ip_as_old_host_is_ignored_and_the_interfaces_still_count() -> None:
    assert _networks(sweep_networks("192.168.1.999", [HOME])) == ["192.168.1.0/24"]


def test_a_zero_or_negative_limit_still_returns_the_first_network() -> None:
    # Caracterização: o teste do limite só roda depois de escolher a rede, então o primeiro
    # candidato sempre entra (limite 0 não devolve lista vazia).
    assert _networks(sweep_networks("192.168.1.20", [HOME], limit=0)) == ["192.168.1.0/24"]
    assert _networks(sweep_networks(None, [HOME, HOTSPOT], limit=-1)) == ["192.168.1.0/24"]


def test_the_limit_of_one_keeps_only_the_first_interface() -> None:
    assert _networks(sweep_networks("192.168.1.20", [HOTSPOT, HOME], limit=1)) == ["172.20.10.0/28"]


def test_the_default_limit_is_the_module_constant() -> None:
    many = [LocalInterface(f"192.168.{n}.10", 24) for n in range(1, 10)]
    assert len(sweep_networks(None, many)) == MAX_SWEEP_NETWORKS


def test_the_old_network_is_dropped_when_the_limit_is_already_reached() -> None:
    many = [LocalInterface(f"192.168.{n}.10", 24) for n in range(1, 5)]
    # O endereço velho está na primeira rede, que já foi escolhida: nada a acrescentar.
    assert len(sweep_networks("192.168.1.20", many)) == MAX_SWEEP_NETWORKS
    assert "192.168.5.0/24" not in _networks(sweep_networks("192.168.5.20", many))


def test_the_old_network_is_not_repeated_when_an_interface_already_covers_it() -> None:
    assert _networks(sweep_networks("192.168.1.99", [HOME])) == ["192.168.1.0/24"]


@pytest.mark.parametrize(
    ("prefix", "expected"),
    [
        (0, 24),
        (8, 24),
        (16, 24),
        (23, 24),
        (24, 24),
        (25, 25),
        (28, 28),
        (30, 30),
        (31, 30),
        (32, 30),
    ],
)
def test_the_sweep_prefix_is_clamped_between_slash_24_and_slash_30(
    prefix: int, expected: int
) -> None:
    networks = sweep_networks(None, [LocalInterface("192.168.1.10", prefix)])
    assert [item.network.prefixlen for item in networks] == [expected]


def test_a_wide_interface_is_clamped_around_its_own_address_not_the_network_base() -> None:
    networks = sweep_networks(None, [LocalInterface("10.20.30.40", 8)])
    assert _networks(networks) == ["10.20.30.0/24"]
    assert str(networks[0].ip) == "10.20.30.40"


def test_the_old_host_must_be_inside_the_real_network_not_the_clamped_one() -> None:
    # A placa é um /28 (172.20.10.0 a .15): o endereço velho .100 está no /24, mas fora da rede
    # real do PC, então o /24 velho não entra.
    assert _networks(sweep_networks("172.20.10.100", [HOTSPOT])) == ["172.20.10.0/28"]


def test_the_old_host_inside_a_small_network_adds_the_old_slash_24_after_it() -> None:
    assert _networks(sweep_networks("172.20.10.5", [HOTSPOT])) == [
        "172.20.10.0/28",
        "172.20.10.0/24",
    ]


def test_interfaces_can_come_from_a_one_shot_iterator() -> None:
    def generate() -> Iterator[LocalInterface]:
        yield HOME
        yield HOTSPOT

    assert _networks(sweep_networks(None, generate())) == ["192.168.1.0/24", "172.20.10.0/28"]


def test_the_old_host_is_the_last_candidate_even_if_it_belongs_to_the_first_interface() -> None:
    # /20 contém o endereço velho; o /24 dele vem depois do /24 recortado da placa.
    networks = sweep_networks("192.168.9.5", [LocalInterface("192.168.1.10", 20)])
    assert _networks(networks) == ["192.168.1.0/24", "192.168.9.0/24"]


def test_whitespace_in_the_old_host_is_not_a_valid_address() -> None:
    assert sweep_networks(" 192.168.1.20", None) == []


# --- same_network ----------


def test_same_network_honours_a_custom_prefix() -> None:
    assert same_network("172.20.10.2", "172.20.10.14", 28) is True
    assert same_network("172.20.10.2", "172.20.10.16", 28) is False
    assert same_network("192.168.1.1", "192.168.200.9", 16) is True
    assert same_network("192.168.1.1", "192.169.0.1", 16) is False


def test_same_network_with_prefix_zero_and_32() -> None:
    assert same_network("10.0.0.1", "200.1.1.1", 0) is True
    assert same_network("10.0.0.1", "10.0.0.1", 32) is True
    assert same_network("10.0.0.1", "10.0.0.2", 32) is False


def test_same_network_is_none_when_the_second_is_not_an_ip() -> None:
    assert same_network("192.168.1.20", "tv.local") is None
    assert same_network("192.168.1.20", "") is None


def test_same_network_is_none_when_both_are_not_ips() -> None:
    assert same_network("a", "b") is None


@pytest.mark.parametrize("prefix", [33, 64, -1])
def test_same_network_is_none_for_an_impossible_prefix(prefix: int) -> None:
    assert same_network("192.168.1.20", "192.168.1.21", prefix) is None


def test_same_network_is_none_for_ipv6_addresses() -> None:
    assert same_network("192.168.1.20", "::1") is None
    assert same_network("fe80::1", "192.168.1.20") is None


def test_same_network_ignores_host_bits_of_the_first_address() -> None:
    assert same_network("192.168.1.255", "192.168.1.0") is True
    assert same_network("192.168.1.0", "192.168.2.0") is False


def test_same_network_is_symmetric_for_equal_prefixes() -> None:
    assert same_network("192.168.1.5", "192.168.1.200") is same_network(
        "192.168.1.200", "192.168.1.5"
    )


# --- o módulo expõe o que o resto do agente usa ----------


@pytest.mark.skipif(sys.platform != "win32", reason="a lista de placas é do Windows")
def test_the_windows_read_returns_rows_or_none_never_raises_an_unexpected_error() -> None:
    rows = local_networks._read_adapters()
    assert rows is None or all(isinstance(item, AdapterRow) for item in rows)
