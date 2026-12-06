"""Bordas de `network_presence` e `net_status` com entradas injetadas: sem rede, sem Windows."""

import ctypes
import socket
import sys
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters import network_presence as presence_module
from uniover_agent.core.net_status import (
    NO_INTERNET_MIN_FAILURES,
    NO_INTERNET_MIN_SECONDS,
    UNKNOWN_PRESENCE,
    AdapterFacts,
    FailureStreak,
    NetworkPresence,
    classify,
    network_presence,
)

_PROXY_NAMES = ("https_proxy", "http_proxy", "all_proxy")


def _adapter(
    if_type: int = 71,
    address: str = "192.168.1.10",
    *,
    up: bool = True,
    name: str = "Wi-Fi",
) -> AdapterFacts:
    return AdapterFacts(if_type, up, name, name, (address,) if address else ())


@pytest.fixture
def clean_proxy_env(monkeypatch: pytest.MonkeyPatch) -> pytest.MonkeyPatch:
    for name in _PROXY_NAMES:
        monkeypatch.delenv(name, raising=False)
        monkeypatch.delenv(name.upper(), raising=False)
    return monkeypatch


class TestClassifyEdges:
    @pytest.mark.parametrize("presence", [NetworkPresence(False), NetworkPresence(False, True)])
    def test_server_failure_wins_over_no_network(self, presence: NetworkPresence) -> None:
        assert classify(FailureStreak("server"), presence) == "api_down"

    def test_unreachable_is_no_internet_at_the_exact_thresholds(self) -> None:
        streak = FailureStreak("unreachable", NO_INTERNET_MIN_FAILURES, NO_INTERNET_MIN_SECONDS)
        assert classify(streak, NetworkPresence(True)) == "no_internet"

    def test_one_below_either_threshold_is_unknown(self) -> None:
        home = NetworkPresence(True)
        few = FailureStreak("unreachable", NO_INTERNET_MIN_FAILURES - 1, NO_INTERNET_MIN_SECONDS)
        short = FailureStreak(
            "unreachable", NO_INTERNET_MIN_FAILURES, NO_INTERNET_MIN_SECONDS - 0.1
        )
        assert classify(few, home) is None
        assert classify(short, home) is None

    def test_other_failure_without_adapters_is_still_no_network(self) -> None:
        assert classify(FailureStreak("other"), NetworkPresence(False, detour=True)) == "no_network"


class TestAdapterEdges:
    def test_an_adapter_of_loopback_type_is_ignored_even_with_a_routable_address(self) -> None:
        loopback = _adapter(24, "10.0.0.5", name="Loopback Pseudo-Interface 1")
        assert network_presence([loopback], proxy=False) == NetworkPresence(False)

    @pytest.mark.parametrize(
        "address",
        ["", "não-é-ip", "999.1.1.1", "ff02::1", "224.0.0.251", "fe80::1%12", "::"],
    )
    def test_unusable_or_malformed_addresses_do_not_make_a_network(self, address: str) -> None:
        assert network_presence([_adapter(71, address)], proxy=False) == NetworkPresence(False)

    def test_an_ipv6_zone_suffix_on_a_global_address_is_ignored(self) -> None:
        facts = _adapter(71, "2804:14c:1:2::10%5")
        assert network_presence([facts], proxy=False) == NetworkPresence(True)

    def test_a_usable_second_address_is_enough(self) -> None:
        facts = AdapterFacts(71, True, "Wi-Fi", "Wi-Fi", ("169.254.1.1", "fe80::1", "192.168.0.9"))
        assert network_presence([facts], proxy=False) == NetworkPresence(True)

    @pytest.mark.parametrize("if_type", [131, 53])
    def test_a_tunnel_alone_is_unknown_but_a_detour(self, if_type: int) -> None:
        facts = _adapter(if_type, name="Adaptador")
        assert network_presence([facts], proxy=False) == NetworkPresence(None, detour=True)

    def test_a_vpn_only_machine_is_unknown_not_no_network(self) -> None:
        facts = _adapter(6, "10.8.0.2", name="OpenVPN Data Channel Offload")
        assert network_presence([facts], proxy=False) == NetworkPresence(None, detour=True)

    def test_a_ppp_link_counts_as_network_and_as_detour(self) -> None:
        assert network_presence([_adapter(23, name="Conexão")], proxy=False) == NetworkPresence(
            True, detour=True
        )

    def test_a_virtual_name_on_a_ppp_adapter_leaves_it_open(self) -> None:
        facts = _adapter(23, name="Hyper-V Virtual Switch")
        assert network_presence([facts], proxy=False) == NetworkPresence(None)

    def test_a_vpn_marker_beats_a_virtual_marker(self) -> None:
        facts = _adapter(6, name="VMware VPN Adapter")
        assert network_presence([facts], proxy=False) == NetworkPresence(None, detour=True)

    @pytest.mark.parametrize(
        "facts",
        [
            _adapter(6, name="WireGuard Tunnel", up=False),
            _adapter(6, "169.254.9.9", name="WireGuard Tunnel"),
            _adapter(6, "", name="WireGuard Tunnel"),
        ],
    )
    def test_a_vpn_adapter_that_is_down_or_without_address_is_no_detour(
        self, facts: AdapterFacts
    ) -> None:
        assert network_presence([_adapter(71), facts], proxy=False) == NetworkPresence(True)

    def test_name_match_is_case_insensitive_and_uses_either_field(self) -> None:
        facts = AdapterFacts(6, True, "", "TAILSCALE", ("100.64.0.1",))
        assert network_presence([facts], proxy=False) == NetworkPresence(None, detour=True)

    def test_a_proxy_alone_keeps_up_and_only_sets_the_detour(self) -> None:
        assert network_presence([], proxy=True) == NetworkPresence(False, detour=True)
        assert network_presence([_adapter(71)], proxy=True) == NetworkPresence(True, detour=True)

    def test_a_generator_of_adapters_is_consumed_once(self) -> None:
        adapters = (item for item in [_adapter(6, name="vEthernet (WSL)"), _adapter(71)])
        assert network_presence(adapters, proxy=False) == NetworkPresence(True)


class TestProxyConfigured:
    @pytest.mark.parametrize("name", ["https_proxy", "HTTP_PROXY", "all_proxy", "ALL_PROXY"])
    def test_each_variable_in_either_case_counts(
        self, clean_proxy_env: pytest.MonkeyPatch, name: str
    ) -> None:
        clean_proxy_env.setattr(presence_module, "_registry_proxy", lambda: False)
        clean_proxy_env.setenv(name, "http://proxy:3128")
        assert presence_module.proxy_configured() is True

    def test_empty_variables_do_not_count(self, clean_proxy_env: pytest.MonkeyPatch) -> None:
        clean_proxy_env.setattr(presence_module, "_registry_proxy", lambda: False)
        clean_proxy_env.setenv("HTTPS_PROXY", "")
        clean_proxy_env.setenv("http_proxy", "")
        assert presence_module.proxy_configured() is False

    def test_the_registry_decides_when_the_environment_is_clean(
        self, clean_proxy_env: pytest.MonkeyPatch
    ) -> None:
        clean_proxy_env.setattr(sys, "platform", "win32")
        clean_proxy_env.setattr(presence_module, "_registry_proxy", lambda: True)
        assert presence_module.proxy_configured() is True

    def test_the_registry_is_not_read_outside_windows(
        self, clean_proxy_env: pytest.MonkeyPatch
    ) -> None:
        def explode() -> bool:
            raise AssertionError("registry read on a non-Windows platform")

        clean_proxy_env.setattr(sys, "platform", "linux")
        clean_proxy_env.setattr(presence_module, "_registry_proxy", explode)
        assert presence_module.proxy_configured() is False

    def test_the_registry_is_not_read_when_the_environment_already_answers(
        self, clean_proxy_env: pytest.MonkeyPatch
    ) -> None:
        def explode() -> bool:
            raise AssertionError("registry read despite the environment proxy")

        clean_proxy_env.setattr(sys, "platform", "win32")
        clean_proxy_env.setattr(presence_module, "_registry_proxy", explode)
        clean_proxy_env.setenv("ALL_PROXY", "socks5://proxy:1080")
        assert presence_module.proxy_configured() is True


class _FakeKey:
    def __enter__(self) -> _FakeKey:
        return self

    def __exit__(self, *_exc: object) -> None:
        return None


def _fake_winreg(
    monkeypatch: pytest.MonkeyPatch, values: dict[str, Any] | None, *, open_error: bool = False
) -> None:
    """`values=None` e `open_error`: a chave não abre; nomes ausentes de `values` dão `OSError`."""

    def open_key(*_args: object) -> _FakeKey:
        if open_error:
            raise OSError("chave ausente")
        return _FakeKey()

    def query(_key: _FakeKey, name: str) -> tuple[Any, int]:
        if values is None or name not in values:
            raise FileNotFoundError(name)
        return values[name], 4

    fake = SimpleNamespace(HKEY_CURRENT_USER=object(), OpenKey=open_key, QueryValueEx=query)
    monkeypatch.setitem(sys.modules, "winreg", fake)


class TestRegistryProxy:
    @pytest.mark.parametrize(
        ("values", "expected"),
        [
            ({"ProxyEnable": 1}, True),
            ({"AutoConfigURL": "http://wpad/wpad.dat"}, True),
            ({"ProxyEnable": 0, "AutoConfigURL": "http://wpad/wpad.dat"}, True),
            ({"ProxyEnable": 1, "AutoConfigURL": ""}, True),
            ({"ProxyEnable": 0, "AutoConfigURL": ""}, False),
            ({"ProxyEnable": 0}, False),
            ({"AutoConfigURL": ""}, False),
            ({}, False),
        ],
    )
    def test_enabled_proxy_or_config_script_counts(
        self, monkeypatch: pytest.MonkeyPatch, values: dict[str, Any], expected: bool
    ) -> None:
        _fake_winreg(monkeypatch, values)
        assert presence_module._registry_proxy() is expected

    def test_a_missing_settings_key_means_no_proxy(self, monkeypatch: pytest.MonkeyPatch) -> None:
        _fake_winreg(monkeypatch, None, open_error=True)
        assert presence_module._registry_proxy() is False


class TestAddressOf:
    @staticmethod
    def _sockaddr(family: int, payload: bytes, size: int) -> tuple[Any, int]:
        raw = family.to_bytes(2, "little") + b"\x00" * 2 + payload
        buffer = ctypes.create_string_buffer(raw.ljust(size, b"\x00"), size)
        return buffer, ctypes.addressof(buffer)

    def test_ipv4_is_read_after_the_port(self) -> None:
        buffer, address = self._sockaddr(2, bytes([192, 168, 1, 7]), 16)
        assert presence_module._address_of(address, 8) == "192.168.1.7"
        assert buffer  # mantém o buffer vivo até o fim da leitura

    def test_ipv6_is_read_after_the_flow_info(self) -> None:
        packed = socket.inet_pton(socket.AF_INET6, "2804:14c:1:2::10")
        buffer, address = self._sockaddr(23, b"\x00" * 4 + packed, 32)
        assert presence_module._address_of(address, 24) == "2804:14c:1:2::10"
        assert buffer

    @pytest.mark.parametrize(("family", "length"), [(2, 7), (23, 23), (0, 28), (17, 28), (2, 0)])
    def test_short_or_unknown_sockaddr_gives_none(self, family: int, length: int) -> None:
        buffer, address = self._sockaddr(family, b"\x01" * 24, 32)
        assert presence_module._address_of(address, length) is None
        assert buffer


class TestReadNetworkPresence:
    def test_outside_windows_the_readers_are_never_called(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        def explode(*_args: object) -> Any:
            raise AssertionError("reader called outside Windows")

        monkeypatch.setattr(sys, "platform", "linux")
        monkeypatch.setattr(presence_module, "_read_adapters", explode)
        monkeypatch.setattr(presence_module, "proxy_configured", explode)
        assert presence_module.read_network_presence() == UNKNOWN_PRESENCE

    @pytest.mark.parametrize("proxy", [False, True])
    def test_on_windows_the_adapters_and_proxy_feed_the_decision(
        self, monkeypatch: pytest.MonkeyPatch, proxy: bool
    ) -> None:
        monkeypatch.setattr(sys, "platform", "win32")
        monkeypatch.setattr(presence_module, "_read_adapters", lambda: [_adapter(71)])
        monkeypatch.setattr(presence_module, "proxy_configured", lambda: proxy)
        assert presence_module.read_network_presence() == NetworkPresence(True, detour=proxy)

    def test_no_adapters_read_on_windows_means_no_network(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(sys, "platform", "win32")
        monkeypatch.setattr(presence_module, "_read_adapters", lambda: [])
        monkeypatch.setattr(presence_module, "proxy_configured", lambda: False)
        assert presence_module.read_network_presence() == NetworkPresence(False)

    def test_a_failing_proxy_read_falls_back_to_unknown(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        def broken() -> bool:
            raise OSError("registro")

        monkeypatch.setattr(sys, "platform", "win32")
        monkeypatch.setattr(presence_module, "_read_adapters", lambda: [_adapter(71)])
        monkeypatch.setattr(presence_module, "proxy_configured", broken)
        assert presence_module.read_network_presence() == UNKNOWN_PRESENCE
