"""The process of the helper on the sign-in screen: lock, start, serving and threads."""

import base64
import contextlib
import logging
import os
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from tests.support_helper_threads import HelperThreads
from tests.support_prelogon_helper import (
    DEVICE,
    KEY,
    SECRET,
    SESSION,
    SIGN_IN_SCREEN,
    SOMEONE,
    TYPING,
    USER_SID,
    FakeWin,
    HaltError,
    windows_only,
    write_lock,
)
from tests.support_prelogon_helper import helper as helper  # noqa: PLC0414 - fixture
from tests.test_prelogon_rules import FakeGuard
from uniover_agent.adapters.prelogon_channel import SETTINGS_FILE, _read_trusted
from uniover_agent.adapters.secure_desktop_worker import DesktopWorker
from uniover_agent.composition import secure_desktop
from uniover_agent.composition.system import EXIT_FAILURE
from uniover_agent.core.pc.prelogon import (
    PRELOGON_SID,
    SessionReading,
)
from uniover_agent.core.pc.secure_desktop import (
    INTEGRITY_HIGH,
    LOCAL_SERVICE_SID,
    PeerFacts,
    encode_message,
    hello_message,
)
from uniover_agent.core.pc.unlock_gate import (
    PRELOGON_DOMAIN,
    PROOF_DOMAIN,
    encode_proof,
    key_id,
    proof_message,
)


@pytest.mark.parametrize(("sid", "again"), [(PRELOGON_SID, True), (USER_SID, False)])
def test_only_the_sign_in_helper_checks_again_before_the_keys_leave(
    helper: Callable[..., FakeWin], tmp_path: Path, sid: str, *, again: bool
) -> None:
    made: list[bool] = []

    def worker(*parts: Any, recheck: bool, **options: Any) -> DesktopWorker:
        made.append(recheck)
        return DesktopWorker(*parts, recheck=recheck, **options)

    fake = helper()
    fake.DesktopWorker = worker  # type: ignore[assignment]
    write_lock(tmp_path)
    with contextlib.suppress(HaltError):
        secure_desktop.run_helper(SESSION, sid)
    assert made == [again]


@pytest.mark.parametrize("lock", ["missing", "off", "broken", "writable"])
def test_without_a_valid_lock_that_turns_the_mode_on_the_helper_does_not_start(
    helper: Callable[..., FakeWin], tmp_path: Path, monkeypatch: pytest.MonkeyPatch, lock: str
) -> None:
    fake = helper()
    changes: dict[str, dict[str, Any]] = {"off": {"prelogon": False}, "broken": {"keys": []}}
    if lock != "missing":
        write_lock(tmp_path, **changes.get(lock, {}))
    if lock == "writable":
        refusing = FakeGuard("another account can write it")
        monkeypatch.setattr(secure_desktop, "_default_file_guard", lambda: refusing)
    assert secure_desktop.run_helper(SESSION, PRELOGON_SID) == EXIT_FAILURE
    assert [call for call in fake.calls if call != "drop"] == []


def test_the_mode_and_the_keys_come_from_the_same_reading_of_the_lock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    other = Ed25519PrivateKey.generate().public_key().public_bytes_raw()
    write_lock(tmp_path)
    read = secure_desktop._read_pinned

    def replaced_after_it(*parts: Any) -> bytes:
        content = read(*parts)
        write_lock(tmp_path, keys=[base64.b64encode(other).decode()], prelogon=False)
        return content

    monkeypatch.setattr(secure_desktop, "_read_pinned", replaced_after_it)
    gate = secure_desktop._prelogon_gate(tmp_path, SESSION, guard=FakeGuard())
    assert gate is not None
    assert gate.key_ids == (key_id(KEY.public_key()),)
    assert secure_desktop._prelogon_gate(tmp_path, SESSION, guard=FakeGuard()) is None


@windows_only
@pytest.mark.parametrize("name", [secure_desktop.UNLOCK_FILE, SETTINGS_FILE])
def test_the_file_being_checked_cannot_be_swapped_while_it_is_open(
    tmp_path: Path, name: str
) -> None:
    folder = tmp_path / "data"
    folder.mkdir()
    path, other = folder / name, tmp_path / "other"
    path.write_bytes(b"checked")
    other.write_bytes(b"swapped")
    refused: list[str] = []

    class Swapping:
        """Tries the swap at the check made with the file open, the second one."""

        checks = 0

        def refusal(self, _path: Path) -> str | None:
            self.checks += 1
            if self.checks == 2:
                for swap in (
                    lambda: os.replace(other, path),
                    lambda: path.rename(folder / "moved"),
                    lambda: folder.rename(tmp_path / "moved"),
                ):
                    try:
                        swap()
                    except PermissionError as exc:
                        refused.append(type(exc).__name__)
            return None

    guard = Swapping()
    content = (
        secure_desktop._read_pinned(path, guard, lambda *_: None)
        if name == secure_desktop.UNLOCK_FILE
        else _read_trusted(path, guard)
    )
    assert (content, len(refused), guard.checks) == (b"checked", 3, 2)


@pytest.mark.parametrize("sessions", [[SOMEONE], None, [SIGN_IN_SCREEN, SOMEONE]])
def test_with_someone_signed_in_or_in_doubt_the_helper_does_not_start(
    helper: Callable[..., FakeWin], tmp_path: Path, sessions: list[SessionReading] | None
) -> None:
    fake = helper()
    fake.sessions = sessions
    write_lock(tmp_path)
    assert secure_desktop.run_helper(SESSION, PRELOGON_SID) == EXIT_FAILURE
    assert [call for call in fake.calls if call != "drop"] == []


@pytest.mark.parametrize("sign_in_screen", [True, False])
def test_each_helper_takes_only_the_proof_of_its_own_screen(
    tmp_path: Path, sign_in_screen: bool
) -> None:
    write_lock(tmp_path)
    build = secure_desktop._prelogon_gate if sign_in_screen else secure_desktop._pinned_gate
    gate = build(tmp_path, SESSION, guard=FakeGuard())
    assert gate is not None
    gate.arm()
    accepted = {}
    for domain in (PROOF_DOMAIN, PRELOGON_DOMAIN):
        nonce = gate.challenge()
        assert nonce is not None
        signature = KEY.sign(proof_message(DEVICE, SESSION, nonce, 60, domain=domain))
        accepted[domain] = gate.authorize(encode_proof(nonce, 60, signature), object())
    assert accepted == {PROOF_DOMAIN: not sign_in_screen, PRELOGON_DOMAIN: sign_in_screen}


def test_the_helper_serves_the_network_component_and_logs_when_it_was_ready(
    helper: Callable[..., FakeWin], tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    fake = helper()
    write_lock(tmp_path)
    fake.requests = [
        encode_message(message) for message in (hello_message(SECRET), {"op": "state"}, TYPING)
    ]
    with (
        caplog.at_level(logging.INFO, logger="uniover_agent"),
        contextlib.suppress(HaltError),
    ):
        secure_desktop.run_helper(SESSION, PRELOGON_SID)
    deadline = time.monotonic() + 5
    while "close" not in fake.calls and time.monotonic() < deadline:
        time.sleep(0.005)
    assert fake.calls[0] == "drop"
    assert ("secret", PRELOGON_SID) in fake.calls
    assert ("pipe", PRELOGON_SID, True) in fake.calls
    greeting, state, typing = fake.replies
    assert greeting["ok"] and greeting["keyIds"]
    assert state == {"ok": True}
    assert typing == {"ok": False, "error": "unlock_required"}
    assert "typed" not in fake.calls
    assert any("12.5 s" in record.getMessage() for record in caplog.records)


def test_another_process_is_refused_without_reading(
    helper: Callable[..., FakeWin], tmp_path: Path
) -> None:
    fake = helper(facts=PeerFacts(9, 0, LOCAL_SERVICE_SID, INTEGRITY_HIGH))
    write_lock(tmp_path)
    fake.requests = [encode_message(hello_message(SECRET))]
    with pytest.raises(HaltError):
        secure_desktop.run_helper(SESSION, PRELOGON_SID)
    assert (fake.reads, fake.replies) == (0, [])
    assert "close" in fake.calls


def test_ending_the_helper_of_a_test_leaves_no_thread_of_it(
    helper: Callable[..., FakeWin], tmp_path: Path, helper_threads: HelperThreads
) -> None:
    fake = helper()
    write_lock(tmp_path)
    before = set(threading.enumerate())
    with pytest.raises(HaltError):
        secure_desktop.run_helper(SESSION, PRELOGON_SID)
    started = set(threading.enumerate()) - before
    assert {"helper-audit", "sign-in-watch", "desktop-input"} <= {thread.name for thread in started}
    assert helper_threads.end() == []
    assert not [thread.name for thread in started if thread.is_alive()]
    assert "leave" not in fake.calls
