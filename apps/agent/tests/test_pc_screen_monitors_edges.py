"""Bordas de `list_monitors` com um `user32` falso (sem chamadas reais ao Windows)."""

import ctypes
import sys
from collections.abc import Callable, Sequence
from ctypes import wintypes
from dataclasses import dataclass
from typing import Any

import pytest

from uniover_agent.adapters import pc_screen_monitors
from uniover_agent.adapters.pc_screen_monitors import (
    MONITORINFOF_PRIMARY,
    Monitor,
    list_monitors,
)


def display(number: int) -> str:
    return rf"\\.\DISPLAY{number}"


@dataclass(frozen=True)
class Rect:
    left: int
    top: int
    right: int
    bottom: int
    primary: bool = False
    info_ok: bool = True
    device: str = ""


class FakeUser32:
    """Imita `EnumDisplayMonitors` e `GetMonitorInfoW` sobre uma lista de retângulos."""

    def __init__(self, rects: Sequence[Rect], enum_ok: bool = True) -> None:
        self.rects = rects
        self.enum_ok = enum_ok
        self.GetMonitorInfoW = self._wrap(self._get_info)
        self.EnumDisplayMonitors = self._wrap(self._enum)

    @staticmethod
    def _wrap(function: Callable[..., bool]) -> Callable[..., bool]:
        # Funções simples aceitam `argtypes`/`restype`, como as do ctypes real.
        def call(*args: Any) -> bool:
            return function(*args)

        return call

    def _get_info(self, handle: int, ref: Any) -> bool:
        rect = self.rects[handle - 1]
        if not rect.info_ok:
            return False
        info = ref._obj
        info.monitor.left = rect.left
        info.monitor.top = rect.top
        info.monitor.right = rect.right
        info.monitor.bottom = rect.bottom
        info.flags = MONITORINFOF_PRIMARY if rect.primary else 0
        info.device = rect.device
        return True

    def _enum(self, _dc: None, _clip: None, callback: Callable[..., bool], data: int) -> bool:
        for handle in range(1, len(self.rects) + 1):  # 0 viraria None
            callback(handle, 0, None, data)
        return self.enum_ok


class FakeWindll:
    def __init__(self, user: FakeUser32) -> None:
        self.user32 = user


def install(monkeypatch: pytest.MonkeyPatch, user: FakeUser32) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(ctypes, "windll", FakeWindll(user), raising=False)
    monkeypatch.setattr(ctypes, "WINFUNCTYPE", ctypes.CFUNCTYPE, raising=False)
    assert wintypes.BOOL is not None


def test_zero_monitors_returns_an_empty_list(monkeypatch: pytest.MonkeyPatch) -> None:
    install(monkeypatch, FakeUser32([]))
    assert list_monitors() == []


def test_failed_enumeration_raises_oserror(monkeypatch: pytest.MonkeyPatch) -> None:
    install(monkeypatch, FakeUser32([Rect(0, 0, 10, 10)], enum_ok=False))
    with pytest.raises(OSError, match="enumerar"):
        list_monitors()


def test_non_windows_platform_raises_oserror(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    with pytest.raises(OSError, match="Windows"):
        list_monitors()


def test_without_device_names_the_ids_follow_the_enumeration_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rects = [
        Rect(1920, 0, 3840, 1080),
        Rect(0, 0, 1920, 1080, primary=True),
        Rect(-1280, 100, 0, 1124),
    ]
    install(monkeypatch, FakeUser32(rects))
    monitors = list_monitors()
    assert monitors == [
        Monitor(0, 1920, 0, 1920, 1080, False),
        Monitor(1, 0, 0, 1920, 1080, True),
        Monitor(2, -1280, 100, 1280, 1024, False),
    ]
    assert [m.id for m in monitors] == [0, 1, 2]
    assert monitors[2].area == (-1280, 100, 0, 1124)


def test_monitor_whose_info_query_fails_is_skipped_without_gaps_in_the_order_ids(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rects = [
        Rect(0, 0, 10, 10, primary=True),
        Rect(10, 0, 20, 10, info_ok=False),
        Rect(20, 0, 40, 10),
    ]
    install(monkeypatch, FakeUser32(rects))
    monitors = list_monitors()
    assert [(m.id, m.left, m.width) for m in monitors] == [(0, 0, 10), (1, 20, 20)]


def test_all_info_queries_failing_yields_an_empty_list(monkeypatch: pytest.MonkeyPatch) -> None:
    rects = [Rect(0, 0, 10, 10, info_ok=False), Rect(10, 0, 20, 10, info_ok=False)]
    install(monkeypatch, FakeUser32(rects))
    assert list_monitors() == []


def test_the_other_monitors_keep_their_ids_when_one_is_unplugged(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first = Rect(-1920, 0, 0, 1080, device=display(1))
    main = Rect(0, 0, 1920, 1080, primary=True, device=display(2))
    watched = Rect(1920, 0, 3840, 1080, device=display(3))
    install(monkeypatch, FakeUser32([first, main, watched]))
    before = {m.left: m.id for m in list_monitors()}

    install(monkeypatch, FakeUser32([main, watched]))
    after = {m.left: m.id for m in list_monitors()}

    assert after == {left: before[left] for left in (0, 1920)}


def test_ids_come_from_the_device_number_whatever_the_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rects = [
        Rect(1920, 0, 3840, 1080, device=display(63)),
        Rect(0, 0, 1920, 1080, primary=True, device=display(5)),
        Rect(-10, 0, 0, 10, info_ok=False, device=display(1)),
        Rect(-1280, 0, 0, 1024, device=display(2)),
    ]
    install(monkeypatch, FakeUser32(rects))
    assert [(m.id, m.left, m.primary) for m in list_monitors()] == [
        (63, 1920, False),
        (5, 0, True),
        (2, -1280, False),
    ]


@pytest.mark.parametrize(
    "device",
    [
        pytest.param("", id="empty"),
        pytest.param("WinDisc", id="no-number"),
        pytest.param(display(0), id="zero"),
        pytest.param(display(64), id="above-the-contract"),
        pytest.param(display(3), id="repeated"),
        pytest.param(display(1) + "x", id="trailing-text"),
    ],
)
def test_one_unusable_device_name_numbers_the_whole_reading_by_order(
    monkeypatch: pytest.MonkeyPatch, device: str
) -> None:
    rects = [
        Rect(0, 0, 10, 10, primary=True, device=display(3)),
        Rect(10, 0, 20, 10, device=device),
        Rect(20, 0, 30, 10, device=display(7)),
    ]
    install(monkeypatch, FakeUser32(rects))
    assert [m.id for m in list_monitors()] == [0, 1, 2]


@pytest.mark.skipif(
    sys.platform != "win32", reason="os tipos do Windows têm outro tamanho fora dele"
)
def test_the_info_structure_has_the_size_windows_expects() -> None:
    # `MONITORINFOEXW`: os 40 bytes de `MONITORINFO` mais o nome de 32 caracteres UTF-16.
    assert ctypes.sizeof(pc_screen_monitors._MonitorInfoEx) == 40 + 32 * 2
