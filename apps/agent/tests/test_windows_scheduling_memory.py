"""Status, prioridade da thread e conjunto de trabalho de `windows_scheduling`.

O `conftest` troca as funções públicas por versões que não
fazem nada; os testes pegam as de verdade na importação do módulo.
"""

import logging
from typing import Any

import pytest

from tests.support_scheduling import LOGGER, MB, _FakeDll, _set, _windows
from uniover_agent.adapters import windows_scheduling as ws

REAL_RAISE_THREAD = ws.raise_thread_priority
REAL_PROTECT = ws.protect_working_set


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
