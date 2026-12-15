"""Edge and failure cases of the Windows approval prompt adapter."""

import asyncio
import ctypes
import sys
import threading
import time
from collections.abc import Callable
from typing import Any
from unittest.mock import MagicMock

import pytest

from uniover_agent.adapters import pc_approval_prompt, pc_dialog
from uniover_agent.adapters.pc_approval_prompt import (
    ASK_TIMEOUT_SECONDS,
    TITLE,
    WindowsApprovalPrompt,
    _Window,
    question,
)
from uniover_agent.adapters.pc_input_guard import InputGuard
from uniover_agent.ports.pc_devices import ApprovalScope

_WAIT = 5.0


def _never_close(title: str) -> bool:
    return False


def _recording_closer(calls: list[str]) -> Callable[[str], bool]:
    def closer(title: str) -> bool:
        calls.append(title)
        return True

    return closer


# --- question text ---------------------------------------------------------------------------


def test_the_question_names_the_device_and_warns_about_control() -> None:
    text = question("Pixel (Chrome)")
    assert "Pixel (Chrome)" in text
    assert text.startswith("Permitir que Pixel (Chrome) controle este PC?")
    assert "\n\n" in text


# --- platform defaults -----------------------------------------------------------------------


async def test_without_a_box_off_windows_nothing_is_shown(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    shown: list[str] = []

    def show(dialog: pc_dialog.Dialog, key: str) -> int:
        shown.append(key)
        return 6

    monkeypatch.setattr(pc_approval_prompt, "show_dialog", show)
    prompt = WindowsApprovalPrompt()
    assert await prompt.ask("Pixel") is None
    assert shown == []
    assert prompt._closer()("any") is False


async def test_without_a_box_on_windows_the_real_functions_are_used(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    shown: list[tuple[pc_dialog.Dialog, str]] = []
    closed: list[tuple[str, int]] = []

    def show(dialog: pc_dialog.Dialog, key: str) -> int:
        shown.append((dialog, key))
        return 6

    def close(key: str, button: int) -> bool:
        closed.append((key, button))
        return True

    monkeypatch.setattr(pc_approval_prompt, "show_dialog", show)
    monkeypatch.setattr(pc_approval_prompt, "close_dialog", close)
    prompt = WindowsApprovalPrompt()
    assert await prompt.ask("Pixel") is True
    dialog, key = shown[0]
    assert "Pixel" in dialog.text
    assert dialog.default == 7  # "No"
    assert [button for button, _label in dialog.buttons] == [6, 7]
    assert key.startswith(f"{TITLE} (")
    assert prompt._closer()(key) is True
    assert closed == [(key, 7)]


def test_injected_functions_win_over_the_platform_defaults(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "platform", "win32")

    def box(text: str, title: str, flags: int) -> int:
        return 6

    prompt = WindowsApprovalPrompt(box, _never_close, guard=InputGuard())
    window = _Window("UniOver (injected)")
    assert prompt._show(window, "Pixel", ApprovalScope.CONTROL, 0.0, "") == 6
    assert window.touched is False
    assert prompt._closer() is _never_close


async def test_ask_without_any_way_to_show_returns_no_answer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    prompt = WindowsApprovalPrompt()
    assert await prompt.ask("Pixel") is None
    assert prompt._open == set()


def test_a_zero_timeout_falls_back_to_the_default() -> None:
    assert WindowsApprovalPrompt(ask_timeout_seconds=0)._ask_timeout == ASK_TIMEOUT_SECONDS
    assert WindowsApprovalPrompt(ask_timeout_seconds=None)._ask_timeout == ASK_TIMEOUT_SECONDS
    assert WindowsApprovalPrompt(ask_timeout_seconds=0.5)._ask_timeout == 0.5


# --- ask: answers and failures ---------------------------------------------------------------


@pytest.mark.parametrize("value", [-1, 1, 2, 3, 4, 5, 8, 9, 10, 11, 100])
async def test_any_other_button_id_is_no_answer(
    value: int, caplog: pytest.LogCaptureFixture
) -> None:
    prompt = WindowsApprovalPrompt(lambda t, ti, f: value, _never_close)
    with caplog.at_level("WARNING", logger=pc_approval_prompt.__name__):
        assert await prompt.ask("Pixel") is None
    assert any(str(value) in r.getMessage() for r in caplog.records)


async def test_the_box_receives_the_question_a_unique_title_and_the_flags() -> None:
    seen: list[tuple[str, str, int]] = []

    def box(text: str, title: str, flags: int) -> int:
        seen.append((text, title, flags))
        return 7

    prompt = WindowsApprovalPrompt(box, _never_close)
    await prompt.ask("A")
    await prompt.ask("B")
    assert [s[0] for s in seen] == [question("A"), question("B")]
    for _text, title, flags in seen:
        assert title.startswith(f"{TITLE} (") and title.endswith(")")
        assert flags == pc_approval_prompt._FLAGS
    assert seen[0][1] != seen[1][1]
    # defaults to "No", always on top
    flags = seen[0][2]
    assert flags & 0x100
    assert flags & 0x40000
    assert flags & 0x4


async def test_an_exception_in_the_box_reaches_the_caller_and_clears_the_window() -> None:
    def box(text: str, title: str, flags: int) -> int:
        raise OSError("no desktop")

    prompt = WindowsApprovalPrompt(box, _never_close)
    with pytest.raises(OSError, match="no desktop"):
        await prompt.ask("Pixel")
    assert prompt._open == set()


async def test_a_base_exception_in_the_box_is_not_swallowed_as_an_answer() -> None:
    # `work` only catches `Exception`; a SystemExit-like failure ends the thread without an answer,
    # so the question is bounded by the timeout and ends as no answer.
    answers: list[int] = []

    def box(text: str, title: str, flags: int) -> int:
        if not answers:
            answers.append(6)
            raise SystemExit(3)
        return answers[0]

    prompt = WindowsApprovalPrompt(box, _never_close, ask_timeout_seconds=0.2)
    hook_calls: list[Any] = []
    original = threading.excepthook
    threading.excepthook = hook_calls.append
    try:
        assert await prompt.ask("Pixel") is None
    finally:
        threading.excepthook = original
    assert prompt._open == set()
    assert await prompt.ask("Pixel") is True  # the next question is still shown


async def test_the_window_is_removed_from_the_open_set_after_each_outcome() -> None:
    prompt = WindowsApprovalPrompt(lambda t, ti, f: 6, _never_close)
    assert await prompt.ask("A") is True
    assert prompt._open == set()


async def test_a_late_answer_after_the_timeout_is_ignored_quietly() -> None:
    loop = asyncio.get_running_loop()
    problems: list[dict[str, Any]] = []
    loop.set_exception_handler(lambda _loop, context: problems.append(context))
    release = threading.Event()
    returned = threading.Event()

    def box(text: str, title: str, flags: int) -> int:
        release.wait(_WAIT)
        returned.set()
        return 6

    prompt = WindowsApprovalPrompt(box, _never_close, ask_timeout_seconds=0.05)
    assert await prompt.ask("Pixel") is None
    release.set()
    assert await asyncio.to_thread(returned.wait, _WAIT)
    await asyncio.to_thread(prompt._finish_closing, [], list(prompt._closers))
    for _ in range(3):
        await asyncio.sleep(0)
    assert problems == []


async def test_a_late_failure_after_the_timeout_is_ignored_quietly() -> None:
    loop = asyncio.get_running_loop()
    problems: list[dict[str, Any]] = []
    loop.set_exception_handler(lambda _loop, context: problems.append(context))
    release = threading.Event()
    returned = threading.Event()

    def box(text: str, title: str, flags: int) -> int:
        release.wait(_WAIT)
        returned.set()
        raise RuntimeError("late")

    prompt = WindowsApprovalPrompt(box, _never_close, ask_timeout_seconds=0.05)
    assert await prompt.ask("Pixel") is None
    release.set()
    assert await asyncio.to_thread(returned.wait, _WAIT)
    await asyncio.to_thread(prompt._finish_closing, [], list(prompt._closers))
    for _ in range(3):
        await asyncio.sleep(0)
    assert problems == []


def test_an_answer_after_the_loop_is_closed_does_not_crash_the_thread() -> None:
    release = threading.Event()
    uncaught: list[Any] = []
    original = threading.excepthook
    threading.excepthook = uncaught.append

    def box(text: str, title: str, flags: int) -> int:
        release.wait(_WAIT)
        return 6

    loop = asyncio.new_event_loop()
    try:
        prompt = WindowsApprovalPrompt(box, _never_close, ask_timeout_seconds=0.05)
        assert loop.run_until_complete(prompt.ask("Pixel")) is None
        loop.run_until_complete(asyncio.sleep(0))
        loop.close()
        release.set()
        for thread in [t for t in threading.enumerate() if t.name.startswith("uniover-approval")]:
            thread.join(_WAIT)
            assert not thread.is_alive()
    finally:
        release.set()
        threading.excepthook = original
        if not loop.is_closed():
            loop.close()
    assert uncaught == []


# --- dismissing ------------------------------------------------------------------------------


def test_dismissing_a_window_without_a_thread_returns_at_once() -> None:
    calls: list[str] = []
    prompt = WindowsApprovalPrompt(lambda t, ti, f: 6, _recording_closer(calls))
    prompt._dismiss(_Window("UniOver (none)"))
    assert calls == []


def test_dismissing_a_window_whose_thread_already_ended_does_not_call_the_closer() -> None:
    calls: list[str] = []
    prompt = WindowsApprovalPrompt(lambda t, ti, f: 6, _recording_closer(calls))
    window = _Window("UniOver (done)")
    window.thread = threading.Thread(target=lambda: None)
    window.thread.start()
    window.thread.join(_WAIT)
    prompt._dismiss(window)
    assert calls == []


def test_a_closer_that_raises_is_retried_until_the_window_goes_away(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pc_approval_prompt, "CLOSE_POLL_SECONDS", 0.01)
    release = threading.Event()
    attempts: list[str] = []

    def closer(title: str) -> bool:
        attempts.append(title)
        if len(attempts) < 3:
            raise OSError("user32 unavailable")
        release.set()
        return True

    prompt = WindowsApprovalPrompt(lambda t, ti, f: 7, closer)
    window = _Window("UniOver (retry)")
    window.thread = threading.Thread(target=lambda: release.wait(_WAIT), daemon=True)
    window.thread.start()
    prompt._dismiss(window)
    assert attempts == ["UniOver (retry)"] * 3
    assert not window.thread.is_alive()


def test_a_closer_failure_is_logged_at_debug(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setattr(pc_approval_prompt, "CLOSE_POLL_SECONDS", 0.01)
    release = threading.Event()
    attempts: list[str] = []

    def closer(title: str) -> bool:
        attempts.append(title)
        if len(attempts) < 2:
            raise OSError("user32 unavailable")
        release.set()
        return True

    prompt = WindowsApprovalPrompt(lambda t, ti, f: 7, closer)
    window = _Window("UniOver (log)")
    window.thread = threading.Thread(target=lambda: release.wait(_WAIT), daemon=True)
    window.thread.start()
    with caplog.at_level("DEBUG", logger=pc_approval_prompt.__name__):
        prompt._dismiss(window)
    failures = [r for r in caplog.records if r.name == pc_approval_prompt.__name__ and r.exc_info]
    assert len(failures) == 1
    exc_info = failures[0].exc_info
    assert exc_info is not None
    assert isinstance(exc_info[1], OSError)


def test_the_dismiss_gives_up_after_the_wait_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(pc_approval_prompt, "CLOSE_POLL_SECONDS", 0.001)
    monkeypatch.setattr(pc_approval_prompt, "CLOSE_WAIT_SECONDS", 0.05)
    release = threading.Event()
    attempts: list[str] = []

    def closer(title: str) -> bool:
        attempts.append(title)
        return False

    prompt = WindowsApprovalPrompt(lambda t, ti, f: 7, closer)
    window = _Window("UniOver (stuck)")
    window.thread = threading.Thread(target=lambda: release.wait(_WAIT), daemon=True)
    window.thread.start()
    try:
        prompt._dismiss(window)
        assert window.thread.is_alive()
        assert attempts
    finally:
        release.set()
        window.thread.join(_WAIT)


def test_the_dismiss_is_bounded_in_real_time_when_the_closer_is_slow(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pc_approval_prompt, "CLOSE_POLL_SECONDS", 0.05)
    monkeypatch.setattr(pc_approval_prompt, "CLOSE_WAIT_SECONDS", 0.3)
    release = threading.Event()
    attempts: list[str] = []

    def slow_closer(title: str) -> bool:
        attempts.append(title)
        time.sleep(0.4)
        return False

    prompt = WindowsApprovalPrompt(lambda t, ti, f: 7, slow_closer)
    window = _Window("UniOver (slow closer)")
    window.thread = threading.Thread(target=lambda: release.wait(_WAIT), daemon=True)
    window.thread.start()
    try:
        prompt._dismiss(window)
        # One slow call already spent the whole budget: no second attempt.
        assert len(attempts) == 1
    finally:
        release.set()
        window.thread.join(_WAIT)


def test_a_closer_that_found_the_window_but_the_thread_stays_alive_still_ends(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pc_approval_prompt, "CLOSE_POLL_SECONDS", 0.001)
    monkeypatch.setattr(pc_approval_prompt, "CLOSE_WAIT_SECONDS", 0.05)
    release = threading.Event()
    prompt = WindowsApprovalPrompt(lambda t, ti, f: 7, lambda title: True)
    window = _Window("UniOver (ignored)")
    window.thread = threading.Thread(target=lambda: release.wait(_WAIT), daemon=True)
    window.thread.start()
    try:
        prompt._dismiss(window)
        assert window.thread.is_alive()
    finally:
        release.set()
        window.thread.join(_WAIT)


# --- aclose ----------------------------------------------------------------------------------


async def test_closing_an_idle_prompt_does_nothing() -> None:
    calls: list[str] = []
    prompt = WindowsApprovalPrompt(lambda t, ti, f: 6, _recording_closer(calls))
    await prompt.aclose()
    await prompt.aclose()
    assert calls == []
    assert prompt._open == set()
    assert prompt._closers == set()


async def test_closing_marks_every_open_window_as_dismissed() -> None:
    prompt = WindowsApprovalPrompt(lambda t, ti, f: 6, _never_close)
    first, second = _Window("UniOver (1)"), _Window("UniOver (2)")
    prompt._open.update({first, second})
    await prompt.aclose()
    assert first.dismissed and second.dismissed


async def test_closing_twice_after_a_closer_finished_is_safe() -> None:
    release = threading.Event()
    started = threading.Event()

    def box(text: str, title: str, flags: int) -> int:
        started.set()
        release.wait(_WAIT)
        return 6

    def closer(title: str) -> bool:
        release.set()
        return True

    prompt = WindowsApprovalPrompt(box, closer)
    task = asyncio.create_task(prompt.ask("Pixel"))
    assert await asyncio.to_thread(started.wait, _WAIT)
    await prompt.aclose()
    assert await task is None
    await prompt.aclose()
    assert prompt._closers == set()


async def test_a_dismissed_window_turns_a_yes_into_no_answer() -> None:
    release = threading.Event()
    started = threading.Event()

    def box(text: str, title: str, flags: int) -> int:
        started.set()
        release.wait(_WAIT)
        return 6  # "Yes", but the agent was closing

    def closer(title: str) -> bool:
        release.set()
        return True

    prompt = WindowsApprovalPrompt(box, closer)
    task = asyncio.create_task(prompt.ask("Pixel"))
    assert await asyncio.to_thread(started.wait, _WAIT)
    await prompt.aclose()
    assert await task is None


# --- real Windows functions against a fake user32 --------------------------------------------

_HWND = 1234
_CREATED, _DESTROYED = 0, 5
_CLICK_BUTTON = 0x400 + 102


def _fake_windows(
    monkeypatch: pytest.MonkeyPatch,
    while_open: Callable[[Any], None],
    posted: int = 1,
    result: int = 0,
) -> MagicMock:
    """Replaces every Windows entry point of the dialog: no window reaches the desktop."""
    user32 = MagicMock()
    user32.PostMessageW.return_value = posted

    def task_dialog(config_ref: Any, answer_ref: Any, radio: None, checked: None) -> int:
        config = config_ref._obj
        config.callback(_HWND, _CREATED, 0, 0, 0)
        try:
            while_open(config)
        finally:
            config.callback(_HWND, _DESTROYED, 0, 0, 0)
        answer_ref._obj.value = 7
        return result

    comctl32 = MagicMock(TaskDialogIndirect=task_dialog)
    monkeypatch.setattr(ctypes, "windll", MagicMock(user32=user32), raising=False)
    monkeypatch.setattr(ctypes, "WinDLL", lambda name: comctl32, raising=False)
    monkeypatch.setattr(ctypes, "WINFUNCTYPE", ctypes.CFUNCTYPE, raising=False)
    monkeypatch.setattr(pc_dialog, "load_icon_handle", lambda path, size: 0)
    return user32


def _dialog() -> pc_dialog.Dialog:
    buttons = ((6, "Allow"), (7, "Deny"))
    return pc_dialog.Dialog("heading", "text", buttons, 7, time.monotonic() + 60, "{seconds}")


def test_the_real_dialog_passes_the_arguments_and_returns_an_int(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: list[tuple[str, str, str, int, int]] = []

    def while_open(config: Any) -> None:
        seen.append(
            (config.title, config.heading, config.content, config.default, config.button_count)
        )

    _fake_windows(monkeypatch, while_open)
    result = pc_dialog.show_dialog(_dialog(), "UniOver (zz)")
    assert result == 7
    assert isinstance(result, int)
    assert seen == [("UniOver", "heading", "text", 7, 2)]


def test_the_real_dialog_raises_when_windows_cannot_show_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _fake_windows(monkeypatch, lambda config: None, result=-1)
    with pytest.raises(OSError, match="TaskDialogIndirect"):
        pc_dialog.show_dialog(_dialog(), "UniOver (zz)")
    assert pc_dialog.close_dialog("UniOver (zz)", 7) is False


def test_the_real_closer_returns_false_when_no_window_has_that_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    closer = WindowsApprovalPrompt()._closer()
    found: list[bool] = []
    user32 = _fake_windows(monkeypatch, lambda config: found.append(closer("UniOver (other)")))
    pc_dialog.show_dialog(_dialog(), "UniOver (zz)")
    assert found == [False]
    user32.PostMessageW.assert_not_called()


@pytest.mark.parametrize(("posted", "expected"), [(1, True), (0, False)])
def test_the_real_closer_clicks_no_on_the_window_it_found(
    posted: int, expected: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    closer = WindowsApprovalPrompt()._closer()
    found: list[bool] = []
    user32 = _fake_windows(
        monkeypatch, lambda config: found.append(closer("UniOver (zz)")), posted=posted
    )
    pc_dialog.show_dialog(_dialog(), "UniOver (zz)")
    assert found == [expected]
    user32.PostMessageW.assert_called_once()
    window, message, button, extra = user32.PostMessageW.call_args.args
    assert (window.value, message, button, extra) == (_HWND, _CLICK_BUTTON, 7, 0)
    assert closer("UniOver (zz)") is False  # the window is gone


def test_the_dismiss_returns_within_the_budget_when_the_closer_blocks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pc_approval_prompt, "CLOSE_POLL_SECONDS", 0.05)
    monkeypatch.setattr(pc_approval_prompt, "CLOSE_WAIT_SECONDS", 0.3)
    release = threading.Event()

    def blocking_closer(title: str) -> bool:
        release.wait(_WAIT)
        return False

    prompt = WindowsApprovalPrompt(lambda t, ti, f: 7, blocking_closer)
    window = _Window("UniOver (blocking closer)")
    window.thread = threading.Thread(target=lambda: release.wait(_WAIT), daemon=True)
    window.thread.start()
    try:
        started = time.monotonic()
        prompt._dismiss(window)
        assert time.monotonic() - started < 1.5
    finally:
        release.set()
        window.thread.join(_WAIT)
