"""Edge and failure cases of the Windows approval prompt adapter."""

import asyncio
import ctypes
import sys
import threading
from collections.abc import Callable
from typing import Any
from unittest.mock import MagicMock

import pytest

from uniover_agent.adapters import pc_approval_prompt
from uniover_agent.adapters.pc_approval_prompt import (
    ASK_TIMEOUT_SECONDS,
    TITLE,
    WindowsApprovalPrompt,
    _Window,
    _windows_close,
    _windows_message_box,
    question,
)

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


def test_without_a_box_off_windows_nothing_is_shown(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    prompt = WindowsApprovalPrompt()
    assert prompt._show() is None
    assert prompt._closer()("any") is False


def test_without_a_box_on_windows_the_real_functions_are_used(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    prompt = WindowsApprovalPrompt()
    assert prompt._show() is _windows_message_box
    assert prompt._closer() is _windows_close


def test_injected_functions_win_over_the_platform_defaults(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "platform", "win32")

    def box(text: str, title: str, flags: int) -> int:
        return 6

    prompt = WindowsApprovalPrompt(box, _never_close)
    assert prompt._show() is box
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
    def box(text: str, title: str, flags: int) -> int:
        raise SystemExit(3)

    prompt = WindowsApprovalPrompt(box, _never_close, ask_timeout_seconds=0.2)
    hook_calls: list[Any] = []
    original = threading.excepthook
    threading.excepthook = hook_calls.append
    try:
        assert await prompt.ask("Pixel") is None
    finally:
        threading.excepthook = original
    assert prompt._open == set()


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


def test_the_real_message_box_passes_the_arguments_and_returns_an_int(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user32 = MagicMock()
    user32.MessageBoxW.return_value = 7
    monkeypatch.setattr(ctypes, "windll", MagicMock(user32=user32), raising=False)
    result = _windows_message_box("text", "title", 0x124)
    assert result == 7
    assert isinstance(result, int)
    user32.MessageBoxW.assert_called_once_with(None, "text", "title", 0x124)


def _fake_user32(monkeypatch: pytest.MonkeyPatch, window: int, posted: int) -> MagicMock:
    user32 = MagicMock()
    user32.FindWindowW.return_value = window
    user32.PostMessageW.return_value = posted
    monkeypatch.setattr(ctypes, "WinDLL", lambda name, use_last_error=False: user32, raising=False)
    return user32


def test_the_real_closer_returns_false_when_no_window_has_that_title(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user32 = _fake_user32(monkeypatch, window=0, posted=1)
    assert _windows_close("UniOver (zz)") is False
    user32.FindWindowW.assert_called_once_with("#32770", "UniOver (zz)")
    user32.PostMessageW.assert_not_called()


def test_the_real_closer_clicks_no_on_the_window_it_found(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user32 = _fake_user32(monkeypatch, window=1234, posted=1)
    assert _windows_close("UniOver (zz)") is True
    user32.PostMessageW.assert_called_once_with(1234, 0x0111, 7, 0)


def test_the_real_closer_reports_a_failed_post(monkeypatch: pytest.MonkeyPatch) -> None:
    user32 = _fake_user32(monkeypatch, window=1234, posted=0)
    assert _windows_close("UniOver (zz)") is False
    user32.PostMessageW.assert_called_once()
