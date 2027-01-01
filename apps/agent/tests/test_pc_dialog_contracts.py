"""Failure and expiry contracts of the native dialog adapter, with Windows fully faked."""

import ctypes
import logging
import threading
from collections.abc import Callable
from dataclasses import replace
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import pytest

from uniover_agent.adapters import pc_dialog

_HWND = 4242
_ICON = 99
_CREATED, _TIMER, _DESTROYED = 0, 4, 5
_CLICK_BUTTON = 0x400 + 102
_WAIT = 5.0


class _Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def monotonic(self) -> float:
        return self.now


def _fake_windows(
    monkeypatch: pytest.MonkeyPatch, load_library: Callable[[str], Any], icon: int | None = None
) -> tuple[MagicMock, _Clock]:
    user32 = MagicMock()
    clock = _Clock()
    monkeypatch.setattr(ctypes, "windll", MagicMock(user32=user32), raising=False)
    monkeypatch.setattr(ctypes, "WinDLL", load_library, raising=False)
    monkeypatch.setattr(ctypes, "WINFUNCTYPE", ctypes.CFUNCTYPE, raising=False)
    monkeypatch.setattr(pc_dialog, "time", SimpleNamespace(monotonic=clock.monotonic))
    monkeypatch.setattr(pc_dialog, "load_icon_handle", lambda path, size: icon)
    monkeypatch.setattr(pc_dialog, "_windows", {})
    return user32, clock


def _library(task_dialog: Callable[..., int]) -> Callable[[str], Any]:
    return lambda name: SimpleNamespace(TaskDialogIndirect=task_dialog)


def _dialog(deadline: float) -> pc_dialog.Dialog:
    buttons = ((6, "Allow"), (7, "Deny"))
    return pc_dialog.Dialog("heading", "text", buttons, 7, deadline, "{seconds}s left")


@pytest.mark.parametrize("deadline", [1000.0, 990.0])
def test_an_expired_dialog_shows_zero_and_clicks_only_the_default_once(
    deadline: float, monkeypatch: pytest.MonkeyPatch
) -> None:
    footers: list[str] = []

    def task_dialog(config_ref: Any, answer_ref: Any, *_: None) -> int:
        config = config_ref._obj
        footers.append(config.footer)
        for notification in (_CREATED, _TIMER, _TIMER):
            config.callback(_HWND, notification, 0, 0, 0)
        config.callback(_HWND, _DESTROYED, 0, 0, 0)
        answer_ref._obj.value = 7
        return 0

    user32, _ = _fake_windows(monkeypatch, _library(task_dialog))

    assert pc_dialog.show_dialog(_dialog(deadline), "expired") == 7
    assert footers == ["0s left"]
    user32.PostMessageW.assert_called_once()
    window, message, button, extra = user32.PostMessageW.call_args.args
    assert (window.value, message, button, extra) == (_HWND, _CLICK_BUTTON, 7, 0)
    user32.SendMessageW.assert_not_called()


def test_the_countdown_redraws_only_on_change_and_closes_when_time_runs_out(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clicks_before_expiry: list[int] = []

    def task_dialog(config_ref: Any, answer_ref: Any, *_: None) -> int:
        config = config_ref._obj
        config.callback(_HWND, _CREATED, 0, 0, 0)
        for now in (1000.0, 1001.0, 1001.5):
            clock.now = now
            config.callback(_HWND, _TIMER, 0, 0, 0)
        clicks_before_expiry.append(user32.PostMessageW.call_count)
        for now in (1002.0, 1003.0):
            clock.now = now
            config.callback(_HWND, _TIMER, 0, 0, 0)
        config.callback(_HWND, _DESTROYED, 0, 0, 0)
        return 0

    user32, clock = _fake_windows(monkeypatch, _library(task_dialog))

    pc_dialog.show_dialog(_dialog(1002.0), "countdown")

    assert [call.args[3].value for call in user32.SendMessageW.call_args_list] == [
        "1s left",
        "0s left",
    ]
    assert clicks_before_expiry == [0]
    user32.PostMessageW.assert_called_once()


def _refused(*_: Any) -> int:
    return -1


def _crashed(*_: Any) -> int:
    raise OSError("access violation")


def _missing_library(name: str) -> Any:
    raise OSError(f"{name} not found")


@pytest.mark.parametrize(
    ("load_library", "error", "message"),
    [
        (_library(_refused), OSError, "TaskDialogIndirect failed"),
        (_library(_crashed), OSError, "access violation"),
        (_missing_library, OSError, "comctl32 not found"),
        (lambda name: SimpleNamespace(), AttributeError, "TaskDialogIndirect"),
    ],
    ids=["refused", "crashed", "no-library", "no-export"],
)
def test_the_icon_is_released_when_the_dialog_cannot_be_shown(
    load_library: Callable[[str], Any],
    error: type[Exception],
    message: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user32, _ = _fake_windows(monkeypatch, load_library, icon=_ICON)

    with pytest.raises(error, match=message):
        pc_dialog.show_dialog(_dialog(1060.0), "broken")

    user32.DestroyIcon.assert_called_once()
    assert user32.DestroyIcon.call_args.args[0].value == _ICON
    assert pc_dialog.close_dialog("broken", 7) is False
    user32.PostMessageW.assert_not_called()


@pytest.mark.parametrize("logged", [True, False])
def test_a_failing_closer_reports_false_and_is_tried_again(
    logged: bool, caplog: pytest.LogCaptureFixture
) -> None:
    calls: list[str] = []

    def closer(title: str) -> bool:
        calls.append(title)
        if len(calls) == 1:
            raise OSError("no desktop")
        return True

    log = logging.getLogger("test.pc_dialog") if logged else None
    bounded = pc_dialog.BoundedCloser(closer, "test-closer", log, "close failed")

    with caplog.at_level(logging.DEBUG):
        assert bounded("window", _WAIT) is False
        assert bounded("window", _WAIT) is True

    assert calls == ["window", "window"]
    records = [(r.levelno, r.getMessage(), r.exc_info is not None) for r in caplog.records]
    assert records == ([(logging.DEBUG, "close failed", True)] if logged else [])


@pytest.mark.parametrize("timeout", [0.0, -1.0])
def test_a_stuck_closer_is_not_started_twice(timeout: float) -> None:
    release = threading.Event()
    calls: list[str] = []

    def closer(title: str) -> bool:
        calls.append(title)
        release.wait(_WAIT)
        return True

    bounded = pc_dialog.BoundedCloser(closer, "test-stuck-closer")
    try:
        assert bounded("first", timeout) is False
        assert bounded("second", _WAIT) is False
    finally:
        release.set()
    worker = bounded._worker
    assert worker is not None
    worker.join(_WAIT)

    assert calls == ["first"]
    assert bounded("third", _WAIT) is True
    assert calls == ["first", "third"]


def test_a_dialog_says_when_it_is_on_the_screen(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[str] = []

    def task_dialog(config_ref: Any, answer_ref: Any, *_: None) -> int:
        seen.append("opening")
        config_ref._obj.callback(_HWND, _CREATED, 0, 0, 0)
        answer_ref._obj.value = 7
        return 0

    _fake_windows(monkeypatch, _library(task_dialog))
    pc_dialog.show_dialog(
        replace(_dialog(2000.0), shown=lambda: seen.append("shown")), "shown-once"
    )
    assert seen == ["opening", "shown"]
