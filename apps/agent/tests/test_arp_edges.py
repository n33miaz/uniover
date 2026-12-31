"""Casos de borda e erro do módulo ARP do agente (além do que `test_process_and_arp.py` cobre)."""

import asyncio
import ctypes
import socket
import struct
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters import arp as arp_module
from uniover_agent.adapters.arp import arp_mac, parse_arp_table, parse_ip_net_table

_ROW_SIZE = struct.calcsize("<II8s4sI")


def row(ip: str, mac: str, kind: int = 3, length: int = 6) -> bytes:
    raw = bytes.fromhex(mac).ljust(8, b"\x00")
    return struct.pack("<II8s4sI", 1, length, raw, socket.inet_aton(ip), kind)


def table(*rows: bytes, count: int | None = None) -> bytes:
    return struct.pack("<I", len(rows) if count is None else count) + b"".join(rows)


# --- parse_arp_table ----------------------------------------------------------------------------


def test_text_table_empty_or_blank_is_empty() -> None:
    assert parse_arp_table("") == {}
    assert parse_arp_table("\n   \n\n") == {}


def test_text_line_missing_ip_or_mac_is_skipped() -> None:
    text = (
        "  74-6d-fa-5d-52-08     dinâmico\n"
        "  192.168.0.14          dinâmico\n"
        "? (192.168.0.15) at <incomplete> on en0\n"
    )
    assert parse_arp_table(text) == {}


def test_text_ip_out_of_range_is_rejected() -> None:
    assert parse_arp_table("999.168.0.14  74-6d-fa-5d-52-08") == {}
    assert parse_arp_table("192.168.0.256  74-6d-fa-5d-52-08") == {}


def test_text_ip_with_leading_zeros_is_rejected() -> None:
    assert parse_arp_table("192.168.000.014  74-6d-fa-5d-52-08") == {}


def test_text_ip_glued_to_dots_or_digits_is_not_an_address() -> None:
    assert parse_arp_table("1.2.3.4.5  74-6d-fa-5d-52-08") == {}
    assert parse_arp_table("x192.168.0.14y 74-6d-fa-5d-52-08") == {
        "74:6D:FA:5D:52:08": ["192.168.0.14"]
    }


def test_text_mac_longer_or_shorter_than_six_groups_is_ignored() -> None:
    assert parse_arp_table("192.168.0.14  74:6d:fa:5d:52") == {}
    assert parse_arp_table("192.168.0.14  74:6d:fa:5d:52:0g") == {}


def test_text_first_ip_and_first_mac_of_the_line_win() -> None:
    text = "192.168.0.14 192.168.0.15 74:6d:fa:5d:52:08 aa:bb:cc:dd:ee:ff\n"
    assert parse_arp_table(text) == {"74:6D:FA:5D:52:08": ["192.168.0.14"]}


def test_text_invalid_first_ip_drops_the_line_without_trying_the_second() -> None:
    assert parse_arp_table("999.1.1.1 192.168.0.15 74:6d:fa:5d:52:08") == {}


@pytest.mark.parametrize(
    "mac",
    ["ff-ff-ff-ff-ff-ff", "01-00-5e-00-00-16", "33-33-00-00-00-fb", "00-00-00-00-00-00"],
)
def test_text_broadcast_multicast_and_zero_macs_are_ignored(mac: str) -> None:
    assert parse_arp_table(f"192.168.0.14  {mac}  estático") == {}


def test_text_same_mac_in_both_cases_and_separators_merges_without_repeats() -> None:
    text = (
        "192.168.0.14  74-6d-fa-5d-52-08\n"
        "192.168.0.14  74:6D:FA:5D:52:08\n"
        "192.168.0.30  74:6d:fa:5d:52:08\n"
    )
    assert parse_arp_table(text) == {"74:6D:FA:5D:52:08": ["192.168.0.14", "192.168.0.30"]}


def test_text_handles_windows_line_endings() -> None:
    text = "  192.168.0.14  74-6d-fa-5d-52-08  dinâmico\r\n  192.168.0.1  aa-bb-cc-dd-ee-ff\r\n"
    assert parse_arp_table(text) == {
        "74:6D:FA:5D:52:08": ["192.168.0.14"],
        "AA:BB:CC:DD:EE:FF": ["192.168.0.1"],
    }


# --- parse_ip_net_table -------------------------------------------------------------------------


def test_native_table_with_zero_count_ignores_trailing_rows() -> None:
    assert parse_ip_net_table(table(row("192.168.0.14", "746dfa5d5208"), count=0)) == {}


def test_native_table_header_shorter_than_four_bytes_is_empty() -> None:
    assert parse_ip_net_table(b"\x01\x00\x00") == {}


def test_native_table_truncated_last_row_keeps_the_complete_ones() -> None:
    complete = row("192.168.0.14", "746dfa5d5208")
    partial = row("192.168.0.15", "aabbccddeeff")[: _ROW_SIZE - 1]
    raw = struct.pack("<I", 2) + complete + partial
    assert parse_ip_net_table(raw) == {"74:6D:FA:5D:52:08": ["192.168.0.14"]}


def test_native_table_count_larger_than_data_stops_at_the_end() -> None:
    raw = table(row("192.168.0.14", "746dfa5d5208"), count=1000)
    assert parse_ip_net_table(raw) == {"74:6D:FA:5D:52:08": ["192.168.0.14"]}


def test_native_table_count_smaller_than_data_reads_only_the_count() -> None:
    raw = table(
        row("192.168.0.14", "746dfa5d5208"),
        row("192.168.0.15", "aabbccddeeff"),
        count=1,
    )
    assert parse_ip_net_table(raw) == {"74:6D:FA:5D:52:08": ["192.168.0.14"]}


@pytest.mark.parametrize("length", [0, 5, 7, 8])
def test_native_table_non_ethernet_mac_length_is_skipped(length: int) -> None:
    assert parse_ip_net_table(table(row("192.168.0.14", "746dfa5d5208", length=length))) == {}


@pytest.mark.parametrize("kind", [1, 3, 4, 0])
def test_native_table_every_kind_except_invalid_is_kept(kind: int) -> None:
    raw = table(row("192.168.0.14", "746dfa5d5208", kind=kind))
    assert parse_ip_net_table(raw) == {"74:6D:FA:5D:52:08": ["192.168.0.14"]}


@pytest.mark.parametrize("mac", ["000000000000", "ffffffffffff", "01005e000016", "3333000000fb"])
def test_native_table_unusable_macs_are_skipped(mac: str) -> None:
    assert parse_ip_net_table(table(row("192.168.0.14", mac))) == {}


def test_native_table_rejected_rows_do_not_stop_later_ones() -> None:
    raw = table(
        row("192.168.0.11", "746dfa5d5201", length=0),
        row("192.168.0.12", "746dfa5d5202", kind=2),
        row("192.168.0.13", "ffffffffffff"),
        row("192.168.0.14", "746dfa5d5208"),
    )
    assert parse_ip_net_table(raw) == {"74:6D:FA:5D:52:08": ["192.168.0.14"]}


def test_native_table_mac_padding_bytes_do_not_leak_into_the_address() -> None:
    raw = table(row("10.0.0.5", "746dfa5d5208"))
    assert list(parse_ip_net_table(raw)) == ["74:6D:FA:5D:52:08"]


def test_native_table_keeps_distinct_macs_for_distinct_hosts_in_order() -> None:
    raw = table(
        row("10.0.0.2", "aabbccddee02"),
        row("10.0.0.1", "aabbccddee01"),
    )
    assert list(parse_ip_net_table(raw).items()) == [
        ("AA:BB:CC:DD:EE:02", ["10.0.0.2"]),
        ("AA:BB:CC:DD:EE:01", ["10.0.0.1"]),
    ]


# --- _read_windows (com a DLL substituída) ------------------------------------------------------


class FakeIphlpapi:
    """Imita `GetIpNetTable`: primeira chamada informa o tamanho, a segunda preenche o buffer."""

    def __init__(
        self, data: bytes, first: int = 122, second: int = 0, shrink_to: int | None = None
    ) -> None:
        self.data = data
        self.first = first
        self.second = second
        self.shrink_to = shrink_to
        self.calls = 0

    def GetIpNetTable(self, buffer: Any, size_ref: Any, order: bool) -> int:  # noqa: N802
        self.calls += 1
        size = size_ref._obj
        if buffer is None:
            size.value = len(self.data)
            return self.first
        ctypes.memmove(buffer, self.data, len(self.data))
        if self.shrink_to is not None:
            size.value = self.shrink_to
        return self.second


def install_fake_dll(monkeypatch: pytest.MonkeyPatch, fake: FakeIphlpapi) -> None:
    monkeypatch.setattr(ctypes, "WinDLL", lambda name: fake, raising=False)


def test_read_windows_decodes_the_filled_buffer(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = FakeIphlpapi(table(row("192.168.0.14", "746dfa5d5208")))
    install_fake_dll(monkeypatch, fake)
    assert arp_module._read_windows() == {"74:6D:FA:5D:52:08": ["192.168.0.14"]}
    assert fake.calls == 2


def test_read_windows_first_call_without_size_request_is_empty(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake = FakeIphlpapi(table(row("192.168.0.14", "746dfa5d5208")), first=0)
    install_fake_dll(monkeypatch, fake)
    assert arp_module._read_windows() == {}
    assert fake.calls == 1


def test_read_windows_failure_on_the_second_call_is_empty(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = FakeIphlpapi(table(row("192.168.0.14", "746dfa5d5208")), second=87)
    install_fake_dll(monkeypatch, fake)
    assert arp_module._read_windows() == {}
    assert fake.calls == 2


def test_read_windows_uses_only_the_size_reported_by_the_second_call(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    data = table(row("192.168.0.14", "746dfa5d5208"), row("192.168.0.15", "aabbccddeeff"))
    fake = FakeIphlpapi(data, shrink_to=4 + _ROW_SIZE)
    install_fake_dll(monkeypatch, fake)
    assert arp_module._read_windows() == {"74:6D:FA:5D:52:08": ["192.168.0.14"]}


# --- arp_table ----------------------------------------------------------------------------------


async def test_arp_table_on_windows_uses_the_native_reader(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(arp_module, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setattr(arp_module, "_read_windows", lambda: {"AA:BB:CC:DD:EE:FF": ["10.0.0.1"]})

    async def must_not_run() -> dict[str, list[str]]:
        raise AssertionError("o programa arp não deve rodar no Windows")

    monkeypatch.setattr(arp_module, "_read_with_arp_program", must_not_run)
    assert await arp_module.arp_table() == {"AA:BB:CC:DD:EE:FF": ["10.0.0.1"]}


@pytest.mark.parametrize("error", [OSError("dll ausente"), AttributeError("sem WinDLL")])
async def test_arp_table_on_windows_swallows_dll_errors(
    monkeypatch: pytest.MonkeyPatch, error: Exception
) -> None:
    def broken() -> dict[str, list[str]]:
        raise error

    monkeypatch.setattr(arp_module, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setattr(arp_module, "_read_windows", broken)
    assert await arp_module.arp_table() == {}


async def test_arp_table_on_windows_does_not_swallow_other_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def broken() -> dict[str, list[str]]:
        raise ValueError("inesperado")

    monkeypatch.setattr(arp_module, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setattr(arp_module, "_read_windows", broken)
    with pytest.raises(ValueError, match="inesperado"):
        await arp_module.arp_table()


async def test_arp_table_outside_windows_uses_the_arp_program(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_program() -> dict[str, list[str]]:
        return {"AA:BB:CC:00:00:01": ["10.0.0.9"]}

    def must_not_run() -> dict[str, list[str]]:
        raise AssertionError("a API do Windows não deve rodar fora do Windows")

    monkeypatch.setattr(arp_module, "sys", SimpleNamespace(platform="linux"))
    monkeypatch.setattr(arp_module, "_read_with_arp_program", fake_program)
    monkeypatch.setattr(arp_module, "_read_windows", must_not_run)
    assert await arp_module.arp_table() == {"AA:BB:CC:00:00:01": ["10.0.0.9"]}


# --- _read_with_arp_program ---------------------------------------------------------------------


class FakeProcess:
    def __init__(self, output: bytes = b"", delay: float = 0.0) -> None:
        self.output = output
        self.delay = delay

    async def communicate(self) -> tuple[bytes, bytes]:
        if self.delay:
            await asyncio.sleep(self.delay)
        return self.output, b""


async def test_arp_program_output_is_parsed_and_called_without_window(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: dict[str, Any] = {}

    async def fake_exec(*args: str, **kwargs: Any) -> FakeProcess:
        seen["args"] = args
        seen["kwargs"] = kwargs
        return FakeProcess(b"? (192.168.0.20) at 74:6d:fa:00:00:01 [ether] on en0\n")

    monkeypatch.setattr(arp_module, "exec_hidden", fake_exec)
    result = await arp_module._read_with_arp_program()
    assert result == {"74:6D:FA:00:00:01": ["192.168.0.20"]}
    assert seen["args"] == ("arp", "-an")
    assert seen["kwargs"]["stdout"] == asyncio.subprocess.PIPE
    assert seen["kwargs"]["stderr"] == asyncio.subprocess.DEVNULL


@pytest.mark.parametrize("error", [FileNotFoundError("sem arp"), PermissionError("negado")])
async def test_arp_program_missing_or_denied_is_empty(
    monkeypatch: pytest.MonkeyPatch, error: OSError
) -> None:
    async def broken_exec(*args: str, **kwargs: Any) -> FakeProcess:
        raise error

    monkeypatch.setattr(arp_module, "exec_hidden", broken_exec)
    assert await arp_module._read_with_arp_program() == {}


async def test_arp_program_timeout_is_empty(monkeypatch: pytest.MonkeyPatch) -> None:
    async def slow_exec(*args: str, **kwargs: Any) -> FakeProcess:
        return FakeProcess(b"192.168.0.14 74-6d-fa-5d-52-08\n", delay=5.0)

    monkeypatch.setattr(arp_module, "exec_hidden", slow_exec)
    monkeypatch.setattr(arp_module, "ARP_TIMEOUT_SECONDS", 0.01)
    assert await arp_module._read_with_arp_program() == {}


async def test_arp_program_non_ascii_bytes_are_dropped_not_fatal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_exec(*args: str, **kwargs: Any) -> FakeProcess:
        return FakeProcess("192.168.0.14 74-6d-fa-5d-52-08 dinâmico\n".encode("cp1252"))

    monkeypatch.setattr(arp_module, "exec_hidden", fake_exec)
    assert await arp_module._read_with_arp_program() == {"74:6D:FA:5D:52:08": ["192.168.0.14"]}


async def test_arp_program_empty_output_is_empty(monkeypatch: pytest.MonkeyPatch) -> None:
    async def fake_exec(*args: str, **kwargs: Any) -> FakeProcess:
        return FakeProcess(b"")

    monkeypatch.setattr(arp_module, "exec_hidden", fake_exec)
    assert await arp_module._read_with_arp_program() == {}


# --- arp_mac ------------------------------------------------------------------------------------


async def test_arp_mac_with_empty_table_is_none(monkeypatch: pytest.MonkeyPatch) -> None:
    async def empty() -> dict[str, list[str]]:
        return {}

    monkeypatch.setattr(arp_module, "arp_table", empty)
    assert await arp_mac("192.168.0.40") is None


async def test_arp_mac_matches_the_whole_address_not_a_prefix(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_table() -> dict[str, list[str]]:
        return {"AA:BB:CC:00:00:09": ["192.168.0.401", "192.168.0.4"]}

    monkeypatch.setattr(arp_module, "arp_table", fake_table)
    assert await arp_mac("192.168.0.40") is None
    assert await arp_mac("192.168.0.4") == "AA:BB:CC:00:00:09"


async def test_arp_mac_returns_the_first_mac_when_two_list_the_host(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_table() -> dict[str, list[str]]:
        return {"AA:BB:CC:00:00:01": ["10.0.0.7"], "AA:BB:CC:00:00:02": ["10.0.0.7"]}

    monkeypatch.setattr(arp_module, "arp_table", fake_table)
    assert await arp_mac("10.0.0.7") == "AA:BB:CC:00:00:01"
