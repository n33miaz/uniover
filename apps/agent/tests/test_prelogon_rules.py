"""Access before the first sign-in (ADR 0046): when the mode may open, and what is logged.

Covers the required cases on `unlock.json` (missing, unreadable, writable by another account) and on
the sessions (a disconnected one counts, a failed reading never means "nobody")."""

import base64
import json
import logging
import sys
import threading
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from tests.test_prelogon_switch import Registry
from uniover_agent.composition import secure_desktop
from uniover_agent.core.pc.prelogon import (
    Blocker,
    LockFile,
    SessionReading,
    SessionState,
    blockers,
    describe,
    signed_in,
)
from uniover_agent.core.pc.secure_desktop import SupervisorTimings

KEY = base64.b64encode(Ed25519PrivateKey.generate().public_key().public_bytes_raw()).decode()
LOCK = {"device": "pc-sala", "keys": [KEY], "prelogon": True}
SIGN_IN_SCREEN = SessionReading(SessionState.CONNECTED, False)
SOMEONE = SessionReading(SessionState.ACTIVE, True)
SWITCHED_OUT = SessionReading(SessionState.DISCONNECTED, True)
UNREADABLE = SessionReading(SessionState.CONNECTED, None)
OPEN = "aberto"


class FakeGuard:
    def __init__(self, answer: str | OSError | None = None) -> None:
        self.answer = answer

    def refusal(self, _path: Path) -> str | None:
        if isinstance(self.answer, OSError):
            raise self.answer
        return self.answer


# --- who is signed in -------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("readings", "expected"),
    [
        ([SIGN_IN_SCREEN], False),
        ([SessionReading(SessionState.LISTENING, False), SIGN_IN_SCREEN], False),
        ([], False),
        ([SOMEONE], True),
        ([SIGN_IN_SCREEN, SWITCHED_OUT], True),
        ([SessionReading(SessionState.DISCONNECTED, False)], True),
        ([SessionReading(SessionState.DISCONNECTED, None)], True),
        ([SessionReading(SessionState.ACTIVE, False)], True),
        ([SessionReading(SessionState.CONNECTED, True)], True),
        ([UNREADABLE], None),
        ([SIGN_IN_SCREEN, UNREADABLE], None),
        ([UNREADABLE, SOMEONE], True),
        ([SessionReading(8, False)], None),
        ([SessionReading(99, False)], None),
        (None, None),
    ],
)
def test_nobody_is_signed_in_only_when_every_session_says_so(
    readings: list[SessionReading] | None, expected: bool | None
) -> None:
    assert signed_in(readings) is expected


# --- the rule ---------------------------------------------------------------------------------


@pytest.mark.parametrize("enabled", [True, False])
@pytest.mark.parametrize("lock", list(LockFile))
@pytest.mark.parametrize("someone", [True, False, None])
def test_the_mode_opens_only_with_all_three_conditions(
    enabled: bool, lock: LockFile, someone: bool | None
) -> None:
    closed_by = blockers(enabled=enabled, lock=lock, signed_in=someone)
    assert (closed_by == ()) is (enabled and lock is LockFile.VALID and someone is False)


def test_the_log_text_tells_every_reason_apart() -> None:
    assert OPEN in describe(())
    texts = {
        describe(blockers(enabled=True, lock=lock, signed_in=someone))
        for lock in LockFile
        for someone in (True, False, None)
    }
    assert len(texts) == 9
    everything = blockers(enabled=False, lock=LockFile.MISSING, signed_in=None)
    assert len(everything) == 3
    assert all(reason.value in describe(everything) for reason in everything)


# --- unlock.json ------------------------------------------------------------------------------


def _write(folder: Path, document: object) -> None:
    text = document if isinstance(document, str) else json.dumps(document)
    (folder / secure_desktop.UNLOCK_FILE).write_text(text, encoding="utf-8")


def _state(folder: Path, guard: FakeGuard | None = None) -> tuple[LockFile, bool]:
    return secure_desktop._prelogon_lock(folder, guard or FakeGuard())


def test_a_valid_lock_turns_the_mode_on_only_when_it_says_so(tmp_path: Path) -> None:
    _write(tmp_path, LOCK)
    assert _state(tmp_path) == (LockFile.VALID, True)
    for value in (False, None, 1, "true"):
        _write(tmp_path, LOCK | {"prelogon": value})
        assert _state(tmp_path) == (LockFile.VALID, False)


def test_the_lock_the_installer_writes_leaves_the_mode_off(tmp_path: Path) -> None:
    _write(tmp_path, {"device": "pc-sala", "keys": [KEY]})
    assert _state(tmp_path) == (LockFile.VALID, False)


def test_without_the_lock_the_mode_is_off(tmp_path: Path) -> None:
    assert _state(tmp_path) == (LockFile.MISSING, False)


@pytest.mark.parametrize(
    "document",
    [
        "",
        "not json",
        [],
        {"prelogon": True},
        LOCK | {"keys": []},
        LOCK | {"keys": ["AAAA"]},
        LOCK | {"keys": [base64.b64encode(bytes(32)).decode()]},
        LOCK | {"device": ""},
        json.dumps(LOCK) + " " * secure_desktop.MAX_UNLOCK_FILE_BYTES,
    ],
)
def test_a_broken_lock_never_turns_the_mode_on(tmp_path: Path, document: object) -> None:
    _write(tmp_path, document)
    assert _state(tmp_path) == (LockFile.INVALID, False)


@pytest.mark.parametrize("answer", ["another account can write it", PermissionError(5, "denied")])
def test_a_lock_others_may_write_never_turns_the_mode_on(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, answer: str | OSError
) -> None:
    _write(tmp_path, LOCK)
    assert _state(tmp_path, FakeGuard(answer)) == (LockFile.INVALID, False)
    assert caplog.records == []  # read at every turn of the service: only the answer is logged


def test_an_unreadable_lock_never_turns_the_mode_on(tmp_path: Path) -> None:
    (tmp_path / secure_desktop.UNLOCK_FILE).mkdir()
    assert _state(tmp_path) == (LockFile.INVALID, False)


# --- the service ------------------------------------------------------------------------------

AUTOMATIC = 2
MANUAL = 3
DISABLED = 4


def network_service(monkeypatch: pytest.MonkeyPatch, start: int | OSError) -> Registry:
    """The start type of the network service in the registry, or a failure to read it."""
    registry = Registry(start)
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setitem(sys.modules, "winreg", registry)
    return registry


@pytest.fixture
def registry(monkeypatch: pytest.MonkeyPatch) -> Registry:
    return network_service(monkeypatch, AUTOMATIC)


class FakeWindows:
    """The part of the Windows adapter the service loop uses, at the sign-in screen."""

    def __init__(self, folder: Path) -> None:
        self.folder = folder
        self.sessions: Callable[[], list[SessionReading] | None] = lambda: [SIGN_IN_SCREEN]

    def data_dir(self) -> Path:
        return self.folder

    def read_sessions(self) -> list[SessionReading] | None:
        return self.sessions()


def _lines(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [r.getMessage() for r in caplog.records if "antes do logon" in r.getMessage()]


@pytest.mark.parametrize(
    ("start", "opens"),
    [
        (AUTOMATIC, True),
        (MANUAL, True),
        (DISABLED, False),
        (0, False),
        (FileNotFoundError(), False),
        (PermissionError(5, "denied"), False),
    ],
)
def test_the_field_opens_only_with_the_network_service_enabled(
    start: int | OSError,
    opens: bool,
    tmp_path: Path,
    registry: Registry,
    caplog: pytest.LogCaptureFixture,
) -> None:
    _write(tmp_path, LOCK)
    registry.start = start
    watch = secure_desktop.PrelogonWatch(FakeWindows(tmp_path), FakeGuard())
    with caplog.at_level(logging.INFO, logger=secure_desktop.__name__):
        assert watch.poll() is opens
    assert _lines(caplog) == [describe(() if opens else (Blocker.OFF,))]
    assert set(registry.asked) == {r"SYSTEM\CurrentControlSet\Services\UniOverPrelogon"}


@pytest.mark.usefixtures("registry")
def test_the_answer_is_logged_only_when_it_changes(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    _write(tmp_path, LOCK)
    windows = FakeWindows(tmp_path)
    watch = secure_desktop.PrelogonWatch(windows, FakeGuard())
    with caplog.at_level(logging.INFO, logger=secure_desktop.__name__):
        for sessions in ([SIGN_IN_SCREEN], [UNREADABLE], [SOMEONE], [SWITCHED_OUT]):
            windows.sessions = lambda sessions=sessions: sessions  # type: ignore[misc]
            watch.poll()
            watch.poll()
    lines = _lines(caplog)
    assert len(lines) == 3  # a disconnected session is the same answer as an active one
    assert OPEN in lines[0]
    assert all(OPEN not in line for line in lines[1:])


@pytest.mark.usefixtures("registry")
def test_a_failure_while_looking_closes_the_mode_and_spares_the_service(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    def broken() -> list[SessionReading]:
        raise OSError(5, "denied")

    _write(tmp_path, LOCK)
    windows = FakeWindows(tmp_path)
    windows.sessions = broken
    watch = secure_desktop.PrelogonWatch(windows, FakeGuard())
    with caplog.at_level(logging.INFO, logger=secure_desktop.__name__):
        watch.poll()
        watch.poll()
    assert len(_lines(caplog)) == 1
    assert OPEN not in _lines(caplog)[0]


@pytest.mark.usefixtures("registry")
def test_with_the_mode_off_the_service_looks_at_every_turn_and_starts_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    from uniover_agent.adapters import secure_desktop_windows as win  # noqa: PLC0415

    _write(tmp_path, LOCK | {"prelogon": False})
    stop = threading.Event()
    turns: list[int] = []

    def sessions() -> list[SessionReading]:
        turns.append(1)
        if len(turns) == 3:
            stop.set()
        return [SIGN_IN_SCREEN]

    def refuse(*_: Any, **__: Any) -> Any:
        raise AssertionError("nothing may be started")

    fakes = SimpleNamespace(
        data_dir=lambda: tmp_path,
        helper_python=lambda: "pythonw.exe",
        active_console_session=lambda: 1,
        session_user_sid=lambda _session: None,
        read_sessions=sessions,
        launch_helper=refuse,
        create_pipe=refuse,
    )
    for name, fake in vars(fakes).items():
        monkeypatch.setattr(win, name, fake, raising=False)
    monkeypatch.setattr(secure_desktop, "_default_file_guard", FakeGuard)
    with caplog.at_level(logging.INFO, logger=secure_desktop.__name__):
        secure_desktop.supervise(stop, SupervisorTimings(poll_seconds=0.001))
    assert len(turns) == 3
    assert len(_lines(caplog)) == 1
    assert OPEN not in _lines(caplog)[0]
