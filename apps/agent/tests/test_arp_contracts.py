"""Contratos de falha do módulo ARP: o que vira tabela vazia e o que tem de subir."""

import asyncio
import ctypes
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters import arp as arp_module


class FailingProcess:
    def __init__(self, error: BaseException) -> None:
        self.error = error

    async def communicate(self) -> tuple[bytes, bytes]:
        raise self.error


def install_process(monkeypatch: pytest.MonkeyPatch, error: BaseException) -> None:
    async def fake_exec(*args: str, **kwargs: Any) -> FailingProcess:
        return FailingProcess(error)

    monkeypatch.setattr(arp_module, "exec_hidden", fake_exec)


@pytest.mark.parametrize("error", [BrokenPipeError("cano"), ConnectionResetError("fechado")])
async def test_pipe_failure_after_the_program_started_is_empty(
    monkeypatch: pytest.MonkeyPatch, error: OSError
) -> None:
    install_process(monkeypatch, error)
    assert await arp_module._read_with_arp_program() == {}


@pytest.mark.parametrize("error", [RuntimeError("laço"), asyncio.CancelledError()])
async def test_unexpected_error_or_cancellation_while_reading_propagates(
    monkeypatch: pytest.MonkeyPatch, error: BaseException
) -> None:
    install_process(monkeypatch, error)
    with pytest.raises(type(error)):
        await arp_module._read_with_arp_program()


async def test_unexpected_error_when_starting_the_program_propagates(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def broken_exec(*args: str, **kwargs: Any) -> FailingProcess:
        raise ValueError("argumento inválido")

    monkeypatch.setattr(arp_module, "exec_hidden", broken_exec)
    with pytest.raises(ValueError, match="argumento inválido"):
        await arp_module._read_with_arp_program()


async def test_mac_lookup_is_none_when_the_windows_dll_cannot_be_loaded(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def missing_dll(name: str) -> None:
        raise OSError(f"{name} ausente")

    monkeypatch.setattr(arp_module, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setattr(ctypes, "WinDLL", missing_dll, raising=False)
    assert await arp_module.arp_mac("192.168.0.14") is None


async def test_mac_lookup_is_none_when_the_dll_lacks_the_function(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(arp_module, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setattr(ctypes, "WinDLL", lambda name: SimpleNamespace(), raising=False)
    assert await arp_module.arp_mac("192.168.0.14") is None


@pytest.mark.parametrize(
    "host",
    ["", "tv.local", "192.168.0", " 192.168.0.14", "192.168.0.14 ", "192.168.000.014"],
)
async def test_mac_lookup_of_a_malformed_host_is_none(
    monkeypatch: pytest.MonkeyPatch, host: str
) -> None:
    async def fake_table() -> dict[str, list[str]]:
        return {"74:6D:FA:5D:52:08": ["192.168.0.14"]}

    monkeypatch.setattr(arp_module, "arp_table", fake_table)
    assert await arp_module.arp_mac(host) is None
