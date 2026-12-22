"""Casos de borda do alarme de disco e da leitura de presença de rede."""

import ctypes
import socket
import struct
import sys
import types

import pytest

from uniover_agent.adapters import network_presence as presence_module
from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.core.diagnostics import DiagnosticsRecorder
from uniover_agent.core.disk_alarm import DiskAlarm
from uniover_agent.core.net_status import UNKNOWN_PRESENCE, NetworkPresence
from uniover_agent.ports.diagnostics import DiagnosticEvent

MIB = 1024 * 1024
WARN = 2048 * MIB
CRITICAL = 600 * MIB
MARGIN = 128 * MIB


class Store:
    def __init__(self) -> None:
        self.events: list[DiagnosticEvent] = []

    def append(self, event: DiagnosticEvent) -> None:
        self.events.append(event)


class Rig:
    def __init__(self, *, margin: int = MARGIN, warn: int = WARN, critical: int = CRITICAL) -> None:
        self.free: int | None = 50_000 * MIB
        self.store = Store()
        clock = FakeClock()
        # Sem janela de repetição: o gravador juntaria dois alarmes iguais e esconderia o excesso.
        recorder = DiagnosticsRecorder(self.store, clock, window=0)  # type: ignore[arg-type]
        self.alarm = DiskAlarm(
            lambda: self.free,
            recorder,
            clock,
            warn_bytes=warn,
            critical_bytes=critical,
            margin_bytes=margin,
        )

    @property
    def level(self) -> str:
        return str(self.alarm.level)

    def look(self, free: int | None) -> list[tuple[str, str]]:
        self.free = free
        before = len(self.store.events)
        self.alarm.check()
        return [(e.kind, e.severity) for e in self.store.events[before:]]


class TestDiskThresholds:
    def test_exactly_the_warning_limit_is_still_ok(self) -> None:
        rig = Rig()
        assert rig.look(WARN) == []
        assert rig.level == "ok"

    def test_one_byte_under_the_warning_limit_warns(self) -> None:
        rig = Rig()
        assert rig.look(WARN - 1) == [("disk.low", "warn")]
        assert rig.level == "warn"

    def test_exactly_the_critical_limit_is_only_a_warning(self) -> None:
        rig = Rig()
        assert rig.look(CRITICAL) == [("disk.low", "warn")]
        assert rig.level == "warn"

    def test_one_byte_under_the_critical_limit_is_critical(self) -> None:
        rig = Rig()
        assert rig.look(CRITICAL - 1) == [("disk.low", "error")]
        assert rig.level == "critical"

    def test_an_empty_disk_is_critical(self) -> None:
        rig = Rig()
        assert rig.look(0) == [("disk.low", "error")]

    def test_a_full_disk_from_the_start_records_one_error_only(self) -> None:
        rig = Rig()
        assert rig.look(0) == [("disk.low", "error")]
        assert rig.look(0) == []

    def test_a_negative_reading_is_treated_as_critical(self) -> None:
        rig = Rig()
        assert rig.look(-1) == [("disk.low", "error")]

    def test_equal_warning_and_critical_limits_skip_the_warning_level(self) -> None:
        rig = Rig(warn=CRITICAL, critical=CRITICAL)
        assert rig.look(CRITICAL) == []
        assert rig.look(CRITICAL - 1) == [("disk.low", "error")]

    def test_a_huge_disk_stays_ok(self) -> None:
        rig = Rig()
        assert rig.look(2**60) == []


class TestDiskMargin:
    def test_recovery_needs_the_margin_above_the_warning_limit(self) -> None:
        rig = Rig()
        rig.look(WARN - 1)
        assert rig.look(WARN + MARGIN - 1) == []
        assert rig.level == "warn"
        assert rig.look(WARN + MARGIN) == [("disk.recovered", "info")]
        assert rig.level == "ok"

    def test_leaving_critical_needs_the_margin_above_the_critical_limit(self) -> None:
        rig = Rig()
        rig.look(0)
        assert rig.look(CRITICAL + MARGIN - 1) == []
        assert rig.level == "critical"
        assert rig.look(CRITICAL + MARGIN) == [("disk.low", "info")]
        assert rig.level == "warn"

    def test_a_zero_margin_recovers_exactly_at_the_limit(self) -> None:
        rig = Rig(margin=0)
        rig.look(WARN - 1)
        assert rig.look(WARN) == [("disk.recovered", "info")]

    def test_a_jump_from_critical_to_plenty_records_a_single_recovery(self) -> None:
        rig = Rig()
        rig.look(0)
        assert rig.look(50_000 * MIB) == [("disk.recovered", "info")]
        assert rig.level == "ok"

    def test_getting_worse_ignores_the_margin(self) -> None:
        rig = Rig()
        rig.look(WARN - 1)
        assert rig.look(CRITICAL - 1) == [("disk.low", "error")]


class TestDiskRepetition:
    def test_the_same_level_is_never_repeated(self) -> None:
        rig = Rig()
        rig.look(CRITICAL - 1)
        assert [rig.look(CRITICAL - 1 - n) for n in range(1, 20)] == [[]] * 19

    def test_the_alarm_fires_again_in_each_new_episode(self) -> None:
        rig = Rig()
        kinds: list[tuple[str, str]] = []
        for episode in range(3):
            kinds += rig.look(episode * MIB)
            kinds += rig.look((50_000 + episode) * MIB)
        assert kinds == [("disk.low", "error"), ("disk.recovered", "info")] * 3

    def test_getting_worse_then_better_one_level_at_a_time(self) -> None:
        rig = Rig()
        assert rig.look(WARN - 1) == [("disk.low", "warn")]
        assert rig.look(0) == [("disk.low", "error")]
        assert rig.look(CRITICAL + MARGIN) == [("disk.low", "info")]
        assert rig.look(WARN + MARGIN) == [("disk.recovered", "info")]


class TestDiskReadFailures:
    def test_an_oserror_keeps_the_level_and_records_nothing(self) -> None:
        rig = Rig()
        rig.look(0)

        def broken() -> int | None:
            raise OSError("disco sumiu")

        rig.alarm._free_bytes = broken
        assert rig.alarm.check() == "critical"
        assert len(rig.store.events) == 1

    def test_a_failed_read_at_the_start_leaves_the_level_ok(self) -> None:
        rig = Rig()
        assert rig.look(None) == []
        assert rig.level == "ok"

    def test_the_unreadable_gap_does_not_repeat_the_alarm_afterwards(self) -> None:
        rig = Rig()
        rig.look(0)
        rig.look(None)
        assert rig.look(0) == []

    def test_a_non_oserror_propagates_from_check(self) -> None:
        rig = Rig()

        def broken() -> int | None:
            raise ValueError("leitura inválida")

        rig.alarm._free_bytes = broken
        with pytest.raises(ValueError, match="leitura inválida"):
            rig.alarm.check()
        assert rig.level == "ok"


def _sockaddr_in(address: str) -> ctypes.Array[ctypes.c_char]:
    raw = struct.pack("<H", 2) + b"\x00\x00" + socket.inet_pton(socket.AF_INET, address)
    return ctypes.create_string_buffer(raw + b"\x00" * 8, 16)


def _sockaddr_in6(address: str) -> ctypes.Array[ctypes.c_char]:
    raw = (
        struct.pack("<H", 23)
        + b"\x00\x00"
        + b"\x00" * 4
        + socket.inet_pton(socket.AF_INET6, address)
        + b"\x00" * 4
    )
    return ctypes.create_string_buffer(raw, 28)


class TestAddressParsing:
    def test_reads_an_ipv4_address(self) -> None:
        buf = _sockaddr_in("192.168.1.10")
        assert presence_module._address_of(ctypes.addressof(buf), 16) == "192.168.1.10"

    def test_reads_an_ipv6_address(self) -> None:
        buf = _sockaddr_in6("fe80::1")
        assert presence_module._address_of(ctypes.addressof(buf), 28) == "fe80::1"

    def test_an_ipv4_length_exactly_at_the_minimum_is_accepted(self) -> None:
        buf = _sockaddr_in("10.0.0.1")
        assert presence_module._address_of(ctypes.addressof(buf), 8) == "10.0.0.1"

    def test_a_truncated_ipv4_length_is_rejected(self) -> None:
        buf = _sockaddr_in("10.0.0.1")
        assert presence_module._address_of(ctypes.addressof(buf), 7) is None

    def test_an_ipv6_length_exactly_at_the_minimum_is_accepted(self) -> None:
        buf = _sockaddr_in6("2001:db8::1")
        assert presence_module._address_of(ctypes.addressof(buf), 24) == "2001:db8::1"

    def test_a_truncated_ipv6_length_is_rejected(self) -> None:
        buf = _sockaddr_in6("2001:db8::1")
        assert presence_module._address_of(ctypes.addressof(buf), 23) is None

    def test_an_unknown_family_gives_none(self) -> None:
        buf = ctypes.create_string_buffer(struct.pack("<H", 17) + b"\x00" * 30, 32)
        assert presence_module._address_of(ctypes.addressof(buf), 32) is None


_PROXY_NAMES = (
    "https_proxy",
    "http_proxy",
    "all_proxy",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "ALL_PROXY",
)


@pytest.fixture
def clean_proxy_env(monkeypatch: pytest.MonkeyPatch) -> pytest.MonkeyPatch:
    for name in _PROXY_NAMES:
        monkeypatch.delenv(name, raising=False)
    return monkeypatch


class TestProxy:
    def test_no_variable_and_no_registry_proxy(self, clean_proxy_env: pytest.MonkeyPatch) -> None:
        clean_proxy_env.setattr(presence_module, "_registry_proxy", lambda: False)
        assert presence_module.proxy_configured() is False

    @pytest.mark.parametrize("name", ["https_proxy", "http_proxy", "all_proxy"])
    def test_each_lowercase_variable_counts(
        self, clean_proxy_env: pytest.MonkeyPatch, name: str
    ) -> None:
        clean_proxy_env.setattr(presence_module, "_registry_proxy", lambda: False)
        clean_proxy_env.setenv(name, "http://proxy:3128")
        assert presence_module.proxy_configured() is True

    def test_an_empty_variable_does_not_count(self, clean_proxy_env: pytest.MonkeyPatch) -> None:
        clean_proxy_env.setattr(presence_module, "_registry_proxy", lambda: False)
        clean_proxy_env.setenv("https_proxy", "")
        assert presence_module.proxy_configured() is False

    def test_the_registry_alone_counts_on_windows(
        self, clean_proxy_env: pytest.MonkeyPatch
    ) -> None:
        clean_proxy_env.setattr(sys, "platform", "win32")
        clean_proxy_env.setattr(presence_module, "_registry_proxy", lambda: True)
        assert presence_module.proxy_configured() is True

    def test_the_registry_is_not_read_outside_windows(
        self, clean_proxy_env: pytest.MonkeyPatch
    ) -> None:
        def explode() -> bool:
            raise AssertionError("não devia ler o registro")

        clean_proxy_env.setattr(sys, "platform", "linux")
        clean_proxy_env.setattr(presence_module, "_registry_proxy", explode)
        assert presence_module.proxy_configured() is False


def _fake_winreg(values: dict[str, object], *, open_error: bool = False) -> types.ModuleType:
    module = types.ModuleType("winreg")
    module.HKEY_CURRENT_USER = object()  # type: ignore[attr-defined]

    class Key:
        def __enter__(self) -> Key:
            return self

        def __exit__(self, *args: object) -> None:
            return None

    def open_key(root: object, path: str) -> Key:
        if open_error:
            raise OSError("sem chave")
        return Key()

    def query(key: Key, name: str) -> tuple[object, int]:
        if name not in values:
            raise FileNotFoundError(name)
        return values[name], 1

    module.OpenKey = open_key  # type: ignore[attr-defined]
    module.QueryValueEx = query  # type: ignore[attr-defined]
    return module


class TestRegistryProxy:
    @pytest.mark.parametrize(
        ("values", "expected"),
        [
            ({}, False),
            ({"ProxyEnable": 0}, False),
            ({"ProxyEnable": 1}, True),
            ({"AutoConfigURL": ""}, False),
            ({"AutoConfigURL": "http://wpad/wpad.dat"}, True),
            ({"ProxyEnable": 0, "AutoConfigURL": "http://wpad/wpad.dat"}, True),
        ],
    )
    def test_the_values_decide(
        self, monkeypatch: pytest.MonkeyPatch, values: dict[str, object], expected: bool
    ) -> None:
        monkeypatch.setitem(sys.modules, "winreg", _fake_winreg(values))
        assert presence_module._registry_proxy() is expected

    def test_a_missing_key_means_no_proxy(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setitem(sys.modules, "winreg", _fake_winreg({}, open_error=True))
        assert presence_module._registry_proxy() is False


class TestReadNetworkPresence:
    def test_outside_windows_nothing_is_read(self, monkeypatch: pytest.MonkeyPatch) -> None:
        # Anota a chamada em vez de levantar: a leitura engole qualquer erro e responderia o mesmo.
        reads: list[str] = []

        def adapters() -> list[object]:
            reads.append("adapters")
            return []

        monkeypatch.setattr(sys, "platform", "linux")
        monkeypatch.setattr(presence_module, "_read_adapters", adapters)
        assert presence_module.read_network_presence() == UNKNOWN_PRESENCE
        assert reads == []

    def test_no_adapter_at_all_means_no_network(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(sys, "platform", "win32")
        monkeypatch.setattr(presence_module, "_read_adapters", lambda: [])
        monkeypatch.setattr(presence_module, "proxy_configured", lambda: False)
        assert presence_module.read_network_presence() == NetworkPresence(False, detour=False)

    def test_a_failing_proxy_read_gives_unknown(self, monkeypatch: pytest.MonkeyPatch) -> None:
        def broken() -> bool:
            raise RuntimeError("registro quebrado")

        monkeypatch.setattr(sys, "platform", "win32")
        monkeypatch.setattr(presence_module, "_read_adapters", lambda: [])
        monkeypatch.setattr(presence_module, "proxy_configured", broken)
        assert presence_module.read_network_presence() == UNKNOWN_PRESENCE

    def test_a_proxy_marks_the_detour_even_with_no_network(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(sys, "platform", "win32")
        monkeypatch.setattr(presence_module, "_read_adapters", lambda: [])
        monkeypatch.setattr(presence_module, "proxy_configured", lambda: True)
        assert presence_module.read_network_presence() == NetworkPresence(False, detour=True)
