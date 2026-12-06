"""Bordas de `list_monitors` com um `user32` falso (sem chamadas reais ao Windows)."""

import ctypes
import sys
from collections.abc import Callable, Sequence
from ctypes import wintypes
from dataclasses import dataclass
from typing import Any

import pytest

from uniover_agent.adapters.pc_screen_monitors import (
    MONITORINFOF_PRIMARY,
    Monitor,
    list_monitors,
)


@dataclass(frozen=True)
class Rect:
    left: int
    top: int
    right: int
    bottom: int
    primary: bool = False
    info_ok: bool = True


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


def test_monitors_keep_enumeration_order_and_sequential_ids(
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


def test_monitor_whose_info_query_fails_is_skipped_without_gaps_in_ids(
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
