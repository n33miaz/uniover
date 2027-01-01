"""The window with the code. `box` stands for the window: none opens here."""

import asyncio
import threading
from collections.abc import Iterator
from types import SimpleNamespace

import pytest

from uniover_agent.adapters import pc_approval_prompt, tv_access_window
from uniover_agent.adapters.pc_dialog import Dialog
from uniover_agent.adapters.pc_input_guard import GUARD
from uniover_agent.adapters.tv_access_window import AccessCodeWindow, code_dialog
from uniover_agent.core.tv.access import DELIVERY_SECONDS

CODE = "V213-HX9Q-KTCE-B81H"


class Box:
    """Stays open until something closes it."""

    def __init__(self) -> None:
        self.dialogs: list[Dialog] = []
        self.gone = threading.Event()
        self.appears = True

    def __call__(self, dialog: Dialog, _title: str) -> int:
        self.dialogs.append(dialog)
        if self.appears and dialog.shown is not None:
            dialog.shown()
        self.gone.wait(10)
        return 7


@pytest.fixture
def box(monkeypatch: pytest.MonkeyPatch) -> Iterator[Box]:
    made = Box()

    def close(_key: str, _button: int) -> bool:
        made.gone.set()
        return True

    monkeypatch.setattr(pc_approval_prompt, "close_dialog", close)
    yield made
    made.gone.set()


@pytest.mark.parametrize(
    ("desktop", "there"),
    [("Default", True), ("Winlogon", False), ("Screen-saver", False), ("", False), (None, False)],
)
def test_a_locked_session_has_no_screen(desktop: str | None, there: bool) -> None:
    assert AccessCodeWindow(desktop=lambda: desktop).available() is there


async def test_the_person_closing_it_is_told_once(box: Box) -> None:
    closed = asyncio.Event()
    window = AccessCodeWindow(box)
    assert await window.show("Sala", CODE, closed.set)
    assert not closed.is_set()
    GUARD.send(lambda: None)  # the remote mouse goes on working
    box.gone.set()
    await asyncio.wait_for(closed.wait(), 5)


async def test_closing_it_from_here_takes_it_off_the_screen(box: Box) -> None:
    closed = asyncio.Event()
    window = AccessCodeWindow(box)
    assert await window.show("Sala", CODE, closed.set)
    window.close()
    await asyncio.wait_for(closed.wait(), 5)
    await window.aclose()
    assert box.gone.is_set()


async def test_a_window_that_fails_or_never_appears_is_not_shown(box: Box) -> None:
    def broken(_dialog: Dialog, _title: str) -> int:
        raise OSError("TaskDialogIndirect failed")

    assert not await AccessCodeWindow(broken).show("Sala", CODE, lambda: None)
    box.appears = False
    late = AccessCodeWindow(box, show_seconds=0.05)
    assert not await late.show("Sala", CODE, lambda: None)
    await late.aclose()


@pytest.mark.parametrize("portuguese", [True, False])
def test_the_window_shows_the_tv_and_the_code_and_only_cancels(
    monkeypatch: pytest.MonkeyPatch, portuguese: bool
) -> None:
    monkeypatch.setattr(tv_access_window, "uses_portuguese", lambda: portuguese)
    monkeypatch.setattr(tv_access_window, "time", SimpleNamespace(monotonic=lambda: 100.0))
    dialog = code_dialog("Sa\u202ela", CODE, lambda: None)
    assert dialog.heading.endswith("TV Sala")
    assert dialog.text.startswith(CODE)
    assert [number for number, _ in dialog.buttons] == [dialog.default]
    assert dialog.deadline == 100.0 + DELIVERY_SECONDS
