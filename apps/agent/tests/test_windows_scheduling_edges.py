"""Bordas e erros de `windows_scheduling` que os outros testes não cobrem.

Nada aqui toca num processo de verdade: o kernel32 e o ntdll são de mentira (`_FakeDll`), então os
testes rodam igual no Windows e no Linux. O `conftest` troca as funções públicas por versões que não
fazem nada; os testes pegam as de verdade na importação do módulo.
"""

import ctypes
import logging
import sys
from collections.abc import Callable
from ctypes import wintypes
from typing import Any

import pytest

from uniover_agent.adapters import windows_scheduling as ws

REAL_RAISE_THREAD = ws.raise_thread_priority
REAL_PROTECT = ws.protect_working_set
REAL_RESTORE = ws.restore_normal_priority
REAL_KEEP = ws.keep_agent_responsive
LOGGER = "uniover_agent.adapters.windows_scheduling"
MB = 1024 * 1024


def _zero(*_args: Any) -> int:
    return 0


class _Fn:
    """Uma função da DLL de mentira: aceita `argtypes`/`restype` e guarda as chamadas."""

    def __init__(self, name: str, owner: _FakeDll) -> None:
        self.name = name
        self.owner = owner
        self.argtypes: Any = None
        self.restype: Any = None

    def __call__(self, *args: Any) -> Any:
        self.owner.calls.append((self.name, args))
        impl: Callable[..., Any] = self.owner.impl.get(self.name) or _zero
        return impl(*args)


class _FakeDll:
    def __init__(self, **impl: Callable[..., Any]) -> None:
        self.impl = impl
        self.calls: list[tuple[str, tuple[Any, ...]]] = []
        self._functions: dict[str, _Fn] = {}

    def __getattr__(self, name: str) -> _Fn:
        if name.startswith("__"):
            raise AttributeError(name)
        if name not in self._functions:
            self._functions[name] = _Fn(name, self)
        return self._functions[name]

    def called(self, name: str) -> list[tuple[Any, ...]]:
        return [args for called, args in self.calls if called == name]


def _api(kernel32: _FakeDll, ntdll: _FakeDll | None = None) -> tuple[Any, Any, Any, Any]:
    return ctypes, wintypes, kernel32, ntdll if ntdll is not None else _FakeDll()


def _windows(
    monkeypatch: pytest.MonkeyPatch,
    kernel32: _FakeDll,
    ntdll: _FakeDll | None = None,
    last_error: int = 5,
) -> None:
    """Faz o módulo achar que está no Windows, com a DLL de mentira e um último erro fixo."""
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(ctypes, "get_last_error", lambda: last_error, raising=False)
    dlls = {"kernel32": kernel32, "ntdll": ntdll if ntdll is not None else _FakeDll()}
    monkeypatch.setattr(ctypes, "WinDLL", lambda name, **_: dlls[name], raising=False)


def _set(reference: Any, value: int) -> None:
    """Escreve num `ctypes.byref(...)` como o Windows escreveria."""
    reference._obj.value = value


# ---- `_status` ---------------------------------------------------------------------------------


def test_status_formats_negative_and_oversized_values_as_unsigned_32_bits() -> None:
    assert ws._status(-1073741790) == "status 0xc0000022"
    assert ws._status(0) == "status 0x00000000"
    assert ws._status(1) == "status 0x00000001"
    # Acima de 32 bits o excesso é descartado.
    assert ws._status(0x1_0000_0005) == "status 0x00000005"


# ---- `raise_thread_priority` -------------------------------------------------------------------


def test_the_thread_priority_is_raised_one_notch_above_normal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kernel32 = _FakeDll(GetCurrentThread=lambda: 77, SetThreadPriority=lambda handle, level: 1)
    _windows(monkeypatch, kernel32)
    assert REAL_RAISE_THREAD() is True
    assert kernel32.called("SetThreadPriority") == [(77, ws.THREAD_PRIORITY_ABOVE_NORMAL)]
    assert ws.THREAD_PRIORITY_ABOVE_NORMAL == 1


def test_a_refused_thread_priority_returns_false_and_logs_the_error(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    kernel32 = _FakeDll(GetCurrentThread=lambda: 77, SetThreadPriority=lambda handle, level: 0)
    _windows(monkeypatch, kernel32, last_error=1314)
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        assert REAL_RAISE_THREAD() is False
    assert "erro 1314" in caplog.text
    assert "sigo sem ela" in caplog.text


# ---- `protect_working_set` ---------------------------------------------------------------------


def _working_set_kernel32(
    *,
    minimum: int = 200 * 1024,
    maximum: int = 1380 * 1024,
    flags: int = 0,
    read_ok: bool = True,
    set_ok: bool = True,
) -> _FakeDll:
    def get(process: Any, low: Any, high: Any, mode: Any) -> int:
        _set(low, minimum)
        _set(high, maximum)
        _set(mode, flags)
        return 1 if read_ok else 0

    return _FakeDll(
        GetCurrentProcess=lambda: 1234,
        GetProcessWorkingSetSizeEx=get,
        SetProcessWorkingSetSizeEx=lambda *_: 1 if set_ok else 0,
    )


@pytest.mark.parametrize("minimum_mb", [0, -1, -512])
def test_a_zero_or_negative_request_does_not_touch_the_working_set(
    monkeypatch: pytest.MonkeyPatch, minimum_mb: int
) -> None:
    kernel32 = _working_set_kernel32()
    _windows(monkeypatch, kernel32)
    assert REAL_PROTECT(minimum_mb) is False
    assert kernel32.calls == []


def test_the_hard_minimum_is_requested_without_a_ceiling_and_the_larger_maximum_is_kept(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # O máximo atual (1380 KB * 1024) é maior que o dobro do pedido? Não: 2 * 8 MB = 16 MB.
    kernel32 = _working_set_kernel32(maximum=4 * MB)
    _windows(monkeypatch, kernel32)
    assert REAL_PROTECT(8) is True
    ((process, wanted, ceiling, flags),) = kernel32.called("SetProcessWorkingSetSizeEx")
    assert (process, wanted, ceiling) == (1234, 8 * MB, 16 * MB)
    assert flags == 0x1 | 0x8


def test_an_existing_maximum_above_twice_the_request_is_not_lowered(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kernel32 = _working_set_kernel32(maximum=900 * MB)
    _windows(monkeypatch, kernel32)
    assert REAL_PROTECT(8) is True
    ((_, wanted, ceiling, _),) = kernel32.called("SetProcessWorkingSetSizeEx")
    assert (wanted, ceiling) == (8 * MB, 900 * MB)


def test_a_huge_request_is_capped_at_the_maximum_minimum(monkeypatch: pytest.MonkeyPatch) -> None:
    kernel32 = _working_set_kernel32(maximum=0)
    _windows(monkeypatch, kernel32)
    assert REAL_PROTECT(100_000) is True
    ((_, wanted, ceiling, _),) = kernel32.called("SetProcessWorkingSetSizeEx")
    assert wanted == ws.MAX_WORKING_SET_MIN_MB * MB
    assert ceiling == 2 * wanted


def test_a_request_exactly_at_the_cap_is_not_reduced(monkeypatch: pytest.MonkeyPatch) -> None:
    kernel32 = _working_set_kernel32(maximum=0)
    _windows(monkeypatch, kernel32)
    assert REAL_PROTECT(ws.MAX_WORKING_SET_MIN_MB) is True
    ((_, wanted, _, _),) = kernel32.called("SetProcessWorkingSetSizeEx")
    assert wanted == 512 * MB


def test_an_unreadable_working_set_is_not_changed(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    kernel32 = _working_set_kernel32(read_ok=False)
    _windows(monkeypatch, kernel32, last_error=87)
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        assert REAL_PROTECT(64) is False
    assert kernel32.called("SetProcessWorkingSetSizeEx") == []
    assert "não consegui ler o conjunto de trabalho (erro 87)" in caplog.text


def test_a_refused_working_set_request_logs_and_returns_false(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    kernel32 = _working_set_kernel32(set_ok=False)
    _windows(monkeypatch, kernel32, last_error=1450)
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        assert REAL_PROTECT(64) is False
    assert "erro 1450" in caplog.text
    assert "sigo sem a proteção" in caplog.text


# ---- `read_hard_minimum` -----------------------------------------------------------------------


@pytest.mark.parametrize(
    ("flags", "expected"),
    [
        (0x1, 64 * MB),  # mínimo duro ligado
        (0x9, 64 * MB),  # o par medido no PC do dono (mínimo duro, sem teto)
        (0x8, 0),  # só "sem teto": o mínimo não é duro
        (0x0, 0),
        (0x2, 0),  # outro bit (teto duro) não conta
    ],
)
def test_the_hard_minimum_depends_only_on_the_minimum_flag(
    monkeypatch: pytest.MonkeyPatch, flags: int, expected: int
) -> None:
    _windows(monkeypatch, _working_set_kernel32(minimum=64 * MB, flags=flags))
    assert ws.read_hard_minimum() == expected


def test_an_unreadable_hard_minimum_is_none_and_not_zero(monkeypatch: pytest.MonkeyPatch) -> None:
    _windows(monkeypatch, _working_set_kernel32(read_ok=False))
    assert ws.read_hard_minimum() is None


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


# ---- `walk_ancestors` --------------------------------------------------------------------------


def test_an_empty_table_or_an_unknown_start_has_no_ancestors() -> None:
    assert ws.walk_ancestors({}, 1) == []
    assert ws.walk_ancestors({2: (3, "powershell.exe"), 3: (0, "powershell.exe")}, 1) == []


def test_the_start_process_is_never_its_own_ancestor() -> None:
    # Mesmo sendo um PowerShell: só os pais contam.
    table = {1: (2, "powershell.exe"), 2: (0, "explorer.exe")}
    assert ws.walk_ancestors(table, 1) == []


def test_a_process_that_is_its_own_parent_ends_the_walk() -> None:
    assert ws.walk_ancestors({1: (1, "powershell.exe")}, 1) == []


def test_the_walk_is_limited_to_eight_steps() -> None:
    table = {pid: (pid + 1, "pwsh.exe") for pid in range(1, 30)}
    table[30] = (0, "pwsh.exe")
    assert ws.walk_ancestors(table, 1) == list(range(2, 10))


def test_the_walk_still_reaches_a_supervisor_exactly_eight_steps_up() -> None:
    table = {pid: (pid + 1, "python.exe") for pid in range(1, 9)}
    table[9] = (10, "powershell.exe")
    table[10] = (0, "powershell.exe")
    assert ws.walk_ancestors(table, 1) == [9, 10][:1]


def test_the_image_match_ignores_case_and_accepts_a_custom_set() -> None:
    table = {1: (2, "python.exe"), 2: (3, "PWSH.EXE"), 3: (4, "Cmd.exe"), 4: (0, "wscript.exe")}
    assert ws.walk_ancestors(table, 1) == [2]
    assert ws.walk_ancestors(table, 1, frozenset({"cmd.exe"})) == [3]
    assert ws.walk_ancestors(table, 1, frozenset()) == []


def test_a_powershell_name_with_a_path_or_a_suffix_is_not_a_supervisor() -> None:
    table = {
        1: (2, "python.exe"),
        2: (3, "powershell_ise.exe"),
        3: (4, "powershell"),
        4: (0, "mypowershell.exe"),
    }
    assert ws.walk_ancestors(table, 1) == []


# ---- `process_table` ---------------------------------------------------------------------------


def _toolhelp(
    entries: list[tuple[int, int, str]], snapshot: int = 4000, first_ok: bool = True
) -> _FakeDll:
    queue = iter(entries)
    sizes: list[int] = []

    def fill(reference: Any) -> int:
        try:
            pid, parent, image = next(queue)
        except StopIteration:
            return 0
        entry = reference._obj
        sizes.append(int(entry.dwSize))
        entry.th32ProcessID = pid
        entry.th32ParentProcessID = parent
        entry.szExeFile = image
        return 1

    dll = _FakeDll(
        CreateToolhelp32Snapshot=lambda flags, pid: snapshot,
        Process32FirstW=lambda handle, reference: fill(reference) if first_ok else 0,
        Process32NextW=lambda handle, reference: fill(reference),
    )
    dll.sizes = sizes  # type: ignore[attr-defined]
    return dll


def test_the_process_table_maps_pid_to_parent_and_image(monkeypatch: pytest.MonkeyPatch) -> None:
    kernel32 = _toolhelp([(4, 0, "System"), (10, 4, "PowerShell.EXE"), (11, 10, "python.exe")])
    _windows(monkeypatch, kernel32)
    assert ws.process_table() == {
        4: (0, "System"),
        10: (4, "PowerShell.EXE"),
        11: (10, "python.exe"),
    }
    # Só processos (0x2) e a estrutura anunciada com o próprio tamanho; o snapshot é fechado.
    assert kernel32.called("CreateToolhelp32Snapshot") == [(0x2, 0)]
    sizes: Any = kernel32.sizes
    assert sizes[0] > 0
    assert kernel32.called("CloseHandle") == [(4000,)]


def test_the_process_table_with_a_single_process(monkeypatch: pytest.MonkeyPatch) -> None:
    _windows(monkeypatch, _toolhelp([(7, 0, "solo.exe")]))
    assert ws.process_table() == {7: (0, "solo.exe")}


def test_an_empty_first_page_gives_an_empty_table_and_closes_the_snapshot(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kernel32 = _toolhelp([], first_ok=False)
    _windows(monkeypatch, kernel32)
    assert ws.process_table() == {}
    assert kernel32.called("CloseHandle") == [(4000,)]


def test_a_null_or_invalid_snapshot_gives_an_empty_table_without_closing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    invalid = ctypes.c_void_p(-1).value
    assert invalid is not None
    for snapshot in (0, invalid):
        kernel32 = _toolhelp([(1, 0, "a.exe")], snapshot=snapshot)
        _windows(monkeypatch, kernel32)
        assert ws.process_table() == {}
        assert kernel32.called("Process32FirstW") == []
        assert kernel32.called("CloseHandle") == []


def test_the_snapshot_is_closed_if_the_walk_raises(monkeypatch: pytest.MonkeyPatch) -> None:
    kernel32 = _toolhelp([(1, 0, "a.exe")])

    def broken(handle: Any, reference: Any) -> int:
        raise OSError("falha na enumeração")

    kernel32.impl["Process32NextW"] = broken
    _windows(monkeypatch, kernel32)
    with pytest.raises(OSError, match="falha na enumeração"):
        ws.process_table()
    assert kernel32.called("CloseHandle") == [(4000,)]


# ---- `declared_watchers` -----------------------------------------------------------------------


@pytest.mark.parametrize(
    "value",
    ["", "   ", ":", "1:", ":1", "1:2:3", "-1:2", "1:-2", "1 :2", "1: 2", "a:b", "1;2", "1:2x"],
)
def test_a_malformed_declaration_declares_nobody(value: str) -> None:
    assert ws.declared_watchers({"UNIOVER_LAUNCHER_PROCESS": value}) == {}
    assert ws.declared_watchers({"UNIOVER_SUPERVISOR_PROCESS": value}) == {}


def test_a_declaration_with_surrounding_whitespace_and_newlines_is_accepted() -> None:
    environ = {"UNIOVER_LAUNCHER_PROCESS": "\r\n 12:34\t\n"}
    assert ws.declared_watchers(environ) == {12: 34}


def test_a_pid_declared_by_both_keeps_the_supervisor_time() -> None:
    # A segunda variável da lista (o supervisor) sobrescreve a primeira para o mesmo pid.
    environ = {"UNIOVER_LAUNCHER_PROCESS": "5:100", "UNIOVER_SUPERVISOR_PROCESS": "5:200"}
    assert ws.declared_watchers(environ) == {5: 200}


def test_a_bad_variable_does_not_hide_the_good_one() -> None:
    environ = {"UNIOVER_LAUNCHER_PROCESS": "lixo", "UNIOVER_SUPERVISOR_PROCESS": "8:9"}
    assert ws.declared_watchers(environ) == {8: 9}


def test_other_variables_are_ignored_and_leading_zeros_are_numbers() -> None:
    environ = {"OUTRA": "1:2", "UNIOVER_LAUNCHER_PROCESS": "007:0010"}
    assert ws.declared_watchers(environ) == {7: 10}


# ---- `_log_result` -----------------------------------------------------------------------------


def test_a_clean_result_logs_only_an_info_line(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.INFO, logger=LOGGER):
        ws._log_result("do agente", ws.PriorityResult((), ()))
    assert [(r.levelno, r.getMessage()) for r in caplog.records] == [
        (logging.INFO, "prioridade do agente: já estava no normal")
    ]


def test_a_result_with_failures_logs_one_warning_listing_all_of_them(
    caplog: pytest.LogCaptureFixture,
) -> None:
    result = ws.PriorityResult(("CPU ociosa -> normal",), ("memória (erro 5)", "E/S (erro 6)"))
    with caplog.at_level(logging.INFO, logger=LOGGER):
        ws._log_result("do agente", result)
    levels = [r.levelno for r in caplog.records]
    assert levels == [logging.INFO, logging.WARNING]
    assert "memória (erro 5), E/S (erro 6)" in caplog.records[1].getMessage()


# ---- `keep_agent_responsive` -------------------------------------------------------------------


def _keep_setup(
    monkeypatch: pytest.MonkeyPatch,
    table: dict[int, tuple[int, str]],
    results: dict[int | None, ws.PriorityResult | None],
) -> list[tuple[int | None, int | None]]:
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(ws, "process_table", lambda: table)
    monkeypatch.setattr("os.getpid", lambda: 1)
    seen: list[tuple[int | None, int | None]] = []

    def fake_restore(
        pid: int | None = None, created: int | None = None
    ) -> ws.PriorityResult | None:
        seen.append((pid, created))
        return results.get(pid)

    monkeypatch.setattr(ws, "restore_normal_priority", fake_restore)
    monkeypatch.delenv("UNIOVER_LAUNCHER_PROCESS", raising=False)
    monkeypatch.delenv("UNIOVER_SUPERVISOR_PROCESS", raising=False)
    return seen


def test_outside_windows_the_agent_start_touches_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    seen = _keep_setup(monkeypatch, {}, {})
    monkeypatch.setattr(sys, "platform", "linux")

    def forbidden() -> dict[int, tuple[int, str]]:
        raise AssertionError("a tabela de processos não deve ser lida fora do Windows")

    monkeypatch.setattr(ws, "process_table", forbidden)
    REAL_KEEP()
    assert seen == []


def test_the_launcher_and_the_supervisor_are_both_raised_nearest_first(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    table = {
        1: (2, "python.exe"),
        2: (3, "powershell.exe"),
        3: (4, "powershell.exe"),
        4: (0, "wscript.exe"),
    }
    ok = ws.PriorityResult(("CPU abaixo do normal -> normal",), ())
    seen = _keep_setup(monkeypatch, table, {None: ok, 2: ok, 3: ok})
    monkeypatch.setenv("UNIOVER_SUPERVISOR_PROCESS", "2:20")
    monkeypatch.setenv("UNIOVER_LAUNCHER_PROCESS", "3:30")
    with caplog.at_level(logging.INFO, logger=LOGGER):
        REAL_KEEP()
    assert seen == [(None, None), (2, 20), (3, 30)]
    assert "(pid 2)" in caplog.text
    assert "(pid 3)" in caplog.text


def test_a_declared_pid_that_is_not_an_ancestor_is_never_touched(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Declarado no ambiente, mas fora da cadeia de pais (herdou a variável de outro lugar).
    table = {1: (2, "python.exe"), 2: (0, "explorer.exe"), 99: (0, "powershell.exe")}
    seen = _keep_setup(monkeypatch, table, {})
    monkeypatch.setenv("UNIOVER_SUPERVISOR_PROCESS", "99:5")
    REAL_KEEP()
    assert seen == [(None, None)]


def test_a_declared_ancestor_that_is_not_powershell_is_never_touched(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    table = {1: (2, "python.exe"), 2: (0, "bash.exe")}
    seen = _keep_setup(monkeypatch, table, {})
    monkeypatch.setenv("UNIOVER_SUPERVISOR_PROCESS", "2:5")
    REAL_KEEP()
    assert seen == [(None, None)]


def test_an_ancestor_whose_creation_time_does_not_match_is_not_logged(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    table = {1: (2, "python.exe"), 2: (0, "powershell.exe")}
    seen = _keep_setup(monkeypatch, table, {None: None, 2: None})
    monkeypatch.setenv("UNIOVER_SUPERVISOR_PROCESS", "2:5")
    with caplog.at_level(logging.INFO, logger=LOGGER):
        REAL_KEEP()
    assert seen == [(None, None), (2, 5)]
    assert caplog.records == []


def test_with_an_empty_process_table_only_the_agent_is_handled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen = _keep_setup(monkeypatch, {}, {})
    monkeypatch.setenv("UNIOVER_SUPERVISOR_PROCESS", "2:5")
    REAL_KEEP()
    assert seen == [(None, None)]


def test_the_agent_own_result_is_logged_even_when_nothing_changed(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    _keep_setup(monkeypatch, {}, {None: ws.PriorityResult((), ())})
    with caplog.at_level(logging.INFO, logger=LOGGER):
        REAL_KEEP()
    assert "prioridade do agente: já estava no normal" in caplog.text
