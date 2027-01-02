"""Restauração e leitura das prioridades em `windows_scheduling`.

O `conftest` troca as funções públicas por versões que não
fazem nada; os testes pegam as de verdade na importação do módulo.
"""

import ctypes
import logging
import sys
from typing import Any

import pytest

from tests.support_scheduling import LOGGER, _api, _FakeDll, _set, _windows
from uniover_agent.adapters import windows_scheduling as ws

REAL_RESTORE = ws.restore_normal_priority


# ---- `restore_normal_priority` -----------------------------------------------------------------


def _restore_setup(
    monkeypatch: pytest.MonkeyPatch,
    *,
    open_handle: int = 900,
    created: int | None = 100,
    last_error: int = 5,
) -> tuple[_FakeDll, list[Any]]:
    """Kernel32 de mentira para `restore_normal_priority`; devolve também os handles que
    `_raise_all` recebeu."""

    def times(handle: Any, made: Any, *_: Any) -> int:
        if created is None:
            return 0
        _set(made, created)
        return 1

    kernel32 = _FakeDll(
        GetCurrentProcess=lambda: -1,
        OpenProcess=lambda access, inherit, pid: open_handle,
        GetProcessTimes=times,
    )
    touched: list[Any] = []

    def raise_all(api: Any, handle: Any) -> ws.PriorityResult:
        touched.append(handle)
        return ws.PriorityResult(("ok",), ())

    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(ctypes, "get_last_error", lambda: last_error, raising=False)
    monkeypatch.setattr(ws, "_api", lambda: _api(kernel32))
    monkeypatch.setattr(ws, "_raise_all", raise_all)
    return kernel32, touched


def test_the_own_process_is_touched_through_the_pseudo_handle_and_never_closed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kernel32, touched = _restore_setup(monkeypatch)
    result = REAL_RESTORE()
    assert result == ws.PriorityResult(("ok",), ())
    assert touched == [-1]
    assert kernel32.called("OpenProcess") == []
    assert kernel32.called("CloseHandle") == []


def test_another_process_is_opened_with_set_and_query_rights_and_always_closed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kernel32, touched = _restore_setup(monkeypatch)
    assert REAL_RESTORE(4321) == ws.PriorityResult(("ok",), ())
    # PROCESS_SET_INFORMATION | PROCESS_QUERY_INFORMATION, sem herdar o handle.
    assert kernel32.called("OpenProcess") == [(0x0200 | 0x0400, False, 4321)]
    assert touched == [900]
    assert kernel32.called("CloseHandle") == [(900,)]


def test_a_process_that_cannot_be_opened_is_a_failure_and_nothing_is_closed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kernel32, touched = _restore_setup(monkeypatch, open_handle=0, last_error=5)
    result = REAL_RESTORE(4321)
    assert result == ws.PriorityResult((), ("abrir o processo (erro 5)",))
    assert touched == []
    assert kernel32.called("CloseHandle") == []


def test_a_creation_time_mismatch_touches_nothing_but_still_closes_the_handle(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    kernel32, touched = _restore_setup(monkeypatch, created=100)
    with caplog.at_level(logging.DEBUG, logger=LOGGER):
        assert REAL_RESTORE(4321, 101) is None
    assert touched == []
    assert kernel32.called("CloseHandle") == [(900,)]
    assert "nasceu em 100, esperado 101" in caplog.text


def test_an_unreadable_creation_time_is_a_mismatch_not_a_match(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kernel32, touched = _restore_setup(monkeypatch, created=None)
    assert REAL_RESTORE(4321, 0) is None
    assert touched == []
    assert kernel32.called("CloseHandle") == [(900,)]


def test_a_matching_creation_time_of_zero_is_honored(monkeypatch: pytest.MonkeyPatch) -> None:
    # `created=0` não é "sem conferência": `is not None` decide, não a veracidade do valor.
    kernel32, touched = _restore_setup(monkeypatch, created=0)
    assert REAL_RESTORE(4321, 0) == ws.PriorityResult(("ok",), ())
    assert touched == [900]
    assert REAL_RESTORE(4321, 1) is None
    assert kernel32.called("CloseHandle") == [(900,), (900,)]


def test_the_own_process_is_also_checked_against_a_declared_creation_time(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kernel32, touched = _restore_setup(monkeypatch, created=100)
    assert REAL_RESTORE(None, 99) is None
    assert touched == []
    assert REAL_RESTORE(None, 100) == ws.PriorityResult(("ok",), ())
    assert touched == [-1]
    assert kernel32.called("CloseHandle") == []


def test_the_handle_is_closed_even_if_a_step_blows_up(monkeypatch: pytest.MonkeyPatch) -> None:
    kernel32, _ = _restore_setup(monkeypatch)

    def explode(api: Any, handle: Any) -> ws.PriorityResult:
        raise RuntimeError("falha inesperada")

    monkeypatch.setattr(ws, "_raise_all", explode)
    with pytest.raises(RuntimeError, match="falha inesperada"):
        REAL_RESTORE(4321)
    assert kernel32.called("CloseHandle") == [(900,)]


# ---- `read_priorities` -------------------------------------------------------------------------


def _priorities_dlls(memory_ok: bool = True, io_status: int = 0) -> tuple[_FakeDll, _FakeDll]:
    def get(handle: Any, kind: int, reference: Any, size: int) -> int:
        _set(reference, 2)
        return 1 if memory_ok else 0

    def query(handle: Any, kind: int, reference: Any, size: int, returned: Any) -> int:
        _set(reference, 1)
        return io_status

    kernel32 = _FakeDll(
        GetCurrentProcess=lambda: -1, GetProcessInformation=get, GetPriorityClass=lambda h: 0x4000
    )
    return kernel32, _FakeDll(NtQueryInformationProcess=query)


def test_the_priorities_are_read_as_cpu_class_memory_and_io(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kernel32, ntdll = _priorities_dlls()
    _windows(monkeypatch, kernel32, ntdll)
    assert ws.read_priorities() == (0x4000, 2, 1)


def test_the_priorities_are_none_if_the_memory_read_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    kernel32, ntdll = _priorities_dlls(memory_ok=False)
    _windows(monkeypatch, kernel32, ntdll)
    assert ws.read_priorities() is None
    # Falhou antes de consultar a E/S: o curto-circuito vale.
    assert ntdll.called("NtQueryInformationProcess") == []


def test_the_priorities_are_none_if_the_io_query_returns_any_nonzero_status(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kernel32, ntdll = _priorities_dlls(io_status=-1073741790)
    _windows(monkeypatch, kernel32, ntdll)
    assert ws.read_priorities() is None
