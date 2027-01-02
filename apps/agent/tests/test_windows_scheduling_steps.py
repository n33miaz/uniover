"""Cada ajuste de prioridade de `windows_scheduling` e a soma deles.

Nada aqui toca num processo de verdade: o kernel32 e o ntdll são de mentira.
"""

import ctypes
from collections.abc import Callable
from ctypes import wintypes
from typing import Any

import pytest

from tests.support_scheduling import _api, _FakeDll, _set
from uniover_agent.adapters import windows_scheduling as ws

# ---- `_raise_cpu_priority` ---------------------------------------------------------------------


def _cpu_kernel32(current: int, set_ok: bool = True) -> _FakeDll:
    return _FakeDll(
        GetPriorityClass=lambda handle: current,
        SetPriorityClass=lambda handle, mode: 1 if set_ok else 0,
    )


@pytest.mark.parametrize("current", [0x20, 0x8000, 0x80, 0x100])
def test_normal_and_higher_cpu_classes_are_left_alone(
    monkeypatch: pytest.MonkeyPatch, current: int
) -> None:
    # normal, acima do normal, alta e tempo real: nunca são tocadas (nem rebaixadas).
    monkeypatch.setattr(ctypes, "get_last_error", lambda: 0, raising=False)
    kernel32 = _cpu_kernel32(current)
    assert ws._raise_cpu_priority(_api(kernel32), None) == ""
    assert kernel32.called("SetPriorityClass") == []


@pytest.mark.parametrize(
    ("current", "text"),
    [(0x40, "CPU ociosa -> normal"), (0x4000, "CPU abaixo do normal -> normal")],
)
def test_idle_and_below_normal_cpu_go_to_normal(
    monkeypatch: pytest.MonkeyPatch, current: int, text: str
) -> None:
    monkeypatch.setattr(ctypes, "get_last_error", lambda: 0, raising=False)
    kernel32 = _cpu_kernel32(current)
    assert ws._raise_cpu_priority(_api(kernel32), "h") == text
    assert kernel32.called("SetPriorityClass") == [("h", 0x20)]


def test_a_refused_cpu_change_reports_the_error(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ctypes, "get_last_error", lambda: 5, raising=False)
    result = ws._raise_cpu_priority(_api(_cpu_kernel32(0x4000, set_ok=False)), None)
    assert result == ws._Refused("erro 5")


# ---- `_raise_memory_priority` ------------------------------------------------------------------


def _memory_kernel32(before: int | None, set_ok: bool = True) -> _FakeDll:
    """`before` é o valor lido; `None` faz a leitura falhar."""

    def get(handle: Any, kind: int, reference: Any, size: int) -> int:
        if before is None:
            return 0
        _set(reference, before)
        return 1

    def set_(handle: Any, kind: int, reference: Any, size: int) -> int:
        return 1 if set_ok else 0

    return _FakeDll(GetProcessInformation=get, SetProcessInformation=set_)


@pytest.mark.parametrize("before", [5, 6, 7])
def test_a_memory_priority_at_or_above_normal_is_not_written(
    monkeypatch: pytest.MonkeyPatch, before: int
) -> None:
    monkeypatch.setattr(ctypes, "get_last_error", lambda: 0, raising=False)
    kernel32 = _memory_kernel32(before)
    assert ws._raise_memory_priority(_api(kernel32), None) == ""
    assert kernel32.called("SetProcessInformation") == []


@pytest.mark.parametrize("before", [0, 1, 4])
def test_a_low_memory_priority_is_raised_and_the_text_names_both_values(
    monkeypatch: pytest.MonkeyPatch, before: int
) -> None:
    monkeypatch.setattr(ctypes, "get_last_error", lambda: 0, raising=False)
    written: list[int] = []

    def set_(handle: Any, kind: int, reference: Any, size: int) -> int:
        written.append(int(reference._obj.value))
        assert (kind, size) == (0, ctypes.sizeof(wintypes.ULONG))
        return 1

    kernel32 = _memory_kernel32(before)
    kernel32.impl["SetProcessInformation"] = set_
    assert ws._raise_memory_priority(_api(kernel32), None) == f"memória {before} -> 5"
    assert written == [ws.MEMORY_PRIORITY_NORMAL]


def test_a_refused_memory_write_is_a_refusal_with_the_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(ctypes, "get_last_error", lambda: 1314, raising=False)
    result = ws._raise_memory_priority(_api(_memory_kernel32(2, set_ok=False)), None)
    assert result == ws._Refused("erro 1314")


# ---- `_raise_io_priority` ----------------------------------------------------------------------


def _io_ntdll(before: int, query: int = 0, set_status: int = 0) -> _FakeDll:
    def get(handle: Any, kind: int, reference: Any, size: int, returned: Any) -> int:
        _set(reference, before)
        return query

    return _FakeDll(
        NtQueryInformationProcess=get,
        NtSetInformationProcess=lambda handle, kind, reference, size: set_status,
    )


@pytest.mark.parametrize("before", [2, 3, 4])
def test_an_io_priority_at_or_above_normal_is_not_written(before: int) -> None:
    ntdll = _io_ntdll(before)
    assert ws._raise_io_priority(_api(_FakeDll(), ntdll), None) == ""
    assert ntdll.called("NtSetInformationProcess") == []


@pytest.mark.parametrize("before", [0, 1])
def test_a_low_io_priority_is_raised_to_normal(before: int) -> None:
    ntdll = _io_ntdll(before)
    assert ws._raise_io_priority(_api(_FakeDll(), ntdll), "h") == f"E/S {before} -> 2"
    ((handle, kind, _, size),) = ntdll.called("NtSetInformationProcess")
    assert (handle, kind, size) == ("h", 33, ctypes.sizeof(wintypes.ULONG))


def test_a_failed_io_query_is_a_refusal_even_if_the_buffer_looks_low() -> None:
    # A leitura falhou, mas o buffer já tinha um valor: o status manda, não o valor.
    result = ws._raise_io_priority(_api(_FakeDll(), _io_ntdll(0, query=-1073741790)), None)
    assert result == ws._Refused("leitura, status 0xc0000022")


def test_a_failed_io_write_reports_the_status_without_the_read_prefix() -> None:
    ntdll = _io_ntdll(1, set_status=-1073741819)
    assert ws._raise_io_priority(_api(_FakeDll(), ntdll), None) == ws._Refused("status 0xc0000005")


# ---- `_creation_time` e `_turn_off_eco_qos` ----------------------------------------------------


def test_the_creation_time_is_the_first_filetime_and_zero_is_valid() -> None:
    def times(handle: Any, created: Any, exited: Any, kernel: Any, user: Any) -> int:
        _set(created, 133_000_000_000_000_000)
        _set(exited, 1)
        return 1

    assert ws._creation_time(_api(_FakeDll(GetProcessTimes=times)), None) == 133_000_000_000_000_000
    # Zero não é "sem leitura": só o retorno falso é.
    assert ws._creation_time(_api(_FakeDll(GetProcessTimes=lambda *_: 1)), None) == 0
    assert ws._creation_time(_api(_FakeDll(GetProcessTimes=lambda *_: 0)), None) is None


def test_eco_qos_is_turned_off_by_controlling_the_speed_and_leaving_it_off() -> None:
    seen: list[tuple[int, int, int, int, int]] = []

    def set_(handle: Any, kind: int, reference: Any, size: int) -> int:
        state = reference._obj
        seen.append((kind, size, state.Version, state.ControlMask, state.StateMask))
        return 1

    kernel32 = _FakeDll(SetProcessInformation=set_)
    assert ws._turn_off_eco_qos(_api(kernel32), None) is True
    # `ProcessPowerThrottling` (4), três ULONG, versão 1, controla a velocidade (0x1), estado 0.
    # O tamanho acompanha `ULONG` da plataforma (4 bytes no Windows, 8 no Linux x86_64).
    assert seen == [(4, 3 * ctypes.sizeof(wintypes.ULONG), 1, 1, 0)]
    assert ws._turn_off_eco_qos(_api(_FakeDll(SetProcessInformation=lambda *_: 0)), None) is False


# ---- `_raise_all` ------------------------------------------------------------------------------


def _steps(  # noqa: PLR0913, PLR0917
    monkeypatch: pytest.MonkeyPatch,
    cpu: Any = "",
    memory: Any = "",
    io: Any = "",
    eco: bool = True,
    last_error: int = 0,
) -> list[str]:
    order: list[str] = []

    def step(name: str, value: Any) -> Callable[[Any, Any], Any]:
        def run(api: Any, handle: Any) -> Any:
            order.append(name)
            return value

        return run

    monkeypatch.setattr(ws, "_raise_cpu_priority", step("cpu", cpu))
    monkeypatch.setattr(ws, "_raise_memory_priority", step("memory", memory))
    monkeypatch.setattr(ws, "_raise_io_priority", step("io", io))
    monkeypatch.setattr(ws, "_turn_off_eco_qos", lambda api, handle: eco)
    monkeypatch.setattr(ctypes, "get_last_error", lambda: last_error, raising=False)
    return order


def test_raise_all_runs_every_step_even_after_a_refusal(monkeypatch: pytest.MonkeyPatch) -> None:
    order = _steps(
        monkeypatch,
        cpu=ws._Refused("leitura, erro 5"),
        memory="memória 2 -> 5",
        io=ws._Refused("status 0xc0000022"),
    )
    result = ws._raise_all(_api(_FakeDll()), None)
    assert order == ["cpu", "memory", "io"]
    assert result.changes == ("memória 2 -> 5", "EcoQoS desligado")
    assert result.failures == ("CPU (leitura, erro 5)", "E/S (status 0xc0000022)")


def test_raise_all_with_nothing_to_change_describes_as_already_normal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Só o EcoQoS é sempre escrito: sem ele falhar, `changes` nunca fica vazio na prática.
    _steps(monkeypatch, eco=False, last_error=50)
    result = ws._raise_all(_api(_FakeDll()), None)
    assert result.changes == ()
    assert result.failures == ("EcoQoS (erro 50)",)
    assert result.describe() == "já estava no normal"


def test_an_empty_text_change_is_not_listed_as_a_change(monkeypatch: pytest.MonkeyPatch) -> None:
    _steps(monkeypatch, cpu="CPU ociosa -> normal")
    result = ws._raise_all(_api(_FakeDll()), None)
    assert result.changes == ("CPU ociosa -> normal", "EcoQoS desligado")
    assert result.failures == ()
