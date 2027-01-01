"""The service loop that starts and stops the helpers (ADR 0046)."""

import threading
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import pytest

from tests.support_prelogon_helper import (
    SESSION,
    SIGN_IN_SCREEN,
    SOMEONE,
    USER_SID,
    write_lock,
)
from tests.test_prelogon_rules import AUTOMATIC, DISABLED, FakeGuard, network_service
from uniover_agent.adapters import secure_desktop_windows as win
from uniover_agent.composition import secure_desktop
from uniover_agent.core.pc.prelogon import (
    PRELOGON_SID,
    SessionReading,
)
from uniover_agent.core.pc.secure_desktop import (
    SupervisorTimings,
)

# --- the service ------------------------------------------------------------------------------


class Helper:
    def __init__(self, log: list[Any], command: str) -> None:
        self.pid = 5
        self.log = log
        self.command = command
        self.running = True

    def alive(self) -> bool:
        return self.running

    def stop(self) -> None:
        self.log.append(("stop", self.command))


def _supervise(
    monkeypatch: pytest.MonkeyPatch,
    folder: Path,
    turns: Sequence[tuple[list[SessionReading] | None, str | None]],
    *,
    dies_on_sign_in: bool = False,
    starts: Sequence[int | OSError] = (AUTOMATIC,),
) -> list[Any]:
    """The service loop, one turn per entry: the sessions and the user of the console. `starts`:
    the start type of the network service in each turn; the last one stays."""
    registry = network_service(monkeypatch, starts[0])
    modes = list(starts)
    log: list[Any] = []
    stop = threading.Event()
    left = list(turns)
    now: list[Any] = [None]
    helpers: list[Helper] = []

    def console() -> int:
        if left:
            now[0] = left.pop(0)
            registry.start = modes.pop(0) if len(modes) > 1 else modes[0]
        if not left:
            stop.set()
        if dies_on_sign_in and now[0][1] is not None:
            for each in helpers:
                each.running = PRELOGON_SID not in each.command
        return SESSION

    def launch(_session: int, command: str) -> Helper:
        log.append(("launch", command))
        helpers.append(Helper(log, command))
        return helpers[-1]

    fakes: dict[str, Any] = {
        "data_dir": lambda: folder,
        "helper_python": lambda: "pythonw.exe",
        "active_console_session": console,
        "session_user_sid": lambda _session: now[0][1],
        "read_sessions": lambda: now[0][0],
        "launch_helper": launch,
        "uptime_seconds": lambda: 9.0,
    }
    for name, fake in fakes.items():
        monkeypatch.setattr(win, name, fake, raising=False)
    monkeypatch.setattr(secure_desktop, "_default_file_guard", FakeGuard)
    secure_desktop.supervise(stop, SupervisorTimings(poll_seconds=0.001))
    return [(kind, PRELOGON_SID in command) for kind, command in log]


def test_the_service_starts_the_helper_only_while_nobody_is_signed_in(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    write_lock(tmp_path)
    nobody, someone = ([SIGN_IN_SCREEN], None), ([SOMEONE], USER_SID)
    assert _supervise(monkeypatch, tmp_path, [nobody, nobody]) == [
        ("launch", True),
        ("stop", True),
    ]
    # Another session has someone, or the reading failed: closed, and the one running ends.
    for doubt in (([SIGN_IN_SCREEN, SOMEONE], None), (None, None)):
        assert _supervise(monkeypatch, tmp_path, [doubt]) == []
        assert _supervise(monkeypatch, tmp_path, [nobody, doubt, doubt]) == [
            ("launch", True),
            ("stop", True),
        ]
    # Signed in: the lock screen helper of that user takes the place at once, even when the other
    # one had already left by itself.
    for dies in (False, True):
        turns = [nobody, someone, someone]
        assert _supervise(monkeypatch, tmp_path, turns, dies_on_sign_in=dies) == [
            ("launch", True),
            ("stop", True),
            ("launch", False),
            ("stop", False),
        ]


def test_with_the_mode_off_no_helper_starts_at_the_sign_in_screen(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    write_lock(tmp_path, prelogon=False)
    assert _supervise(monkeypatch, tmp_path, [([SIGN_IN_SCREEN], None)] * 3) == []


def test_a_reinstall_that_turned_the_access_off_leaves_no_helper_at_the_sign_in_screen(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    write_lock(tmp_path)  # the reinstall keeps the file, with the field on
    nobody = [([SIGN_IN_SCREEN], None)] * 3
    for closed in (DISABLED, FileNotFoundError(), PermissionError(5, "denied")):
        assert _supervise(monkeypatch, tmp_path, nobody, starts=[closed]) == []
        # The one that is running ends before the loop does.
        assert _supervise(monkeypatch, tmp_path, nobody, starts=[AUTOMATIC, closed, AUTOMATIC]) == [
            ("launch", True),
            ("stop", True),
            ("launch", True),
            ("stop", True),
        ]
    assert _supervise(monkeypatch, tmp_path, nobody, starts=[AUTOMATIC]) == [
        ("launch", True),
        ("stop", True),
    ]
