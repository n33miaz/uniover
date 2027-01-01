import json
import logging
import os
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import file_swap
from uniover_agent.adapters.adb_authorization import (
    GRANTED,
    KEY_FILE,
    MAX_TIMEOUT_ATTEMPTS,
    NEEDS_USER,
    REBIND_DONE,
    REBIND_KEY_CHANGED,
    REBIND_NO_MAC,
    STATE_FILE,
    TIMEOUT_RETRY_SECONDS,
    VERIFIED,
    AdbAuthorization,
    AdbAuthRecord,
    key_fingerprint,
)

from .support_adb_authorization import (
    ENDPOINT,
    MAC,
    OTHER_ENDPOINT,
    OTHER_MAC,
    Setup,
    granted_record,
    make_setup,
    pem,
)


@pytest.fixture
def setup(tmp_path: Path) -> Setup:
    return make_setup(tmp_path)


# --- rebind, clear, forget_device ------------------------------------------------------------


def test_rebind_without_a_mac_changes_nothing(setup: Setup) -> None:
    auth = granted_record(setup, state=VERIFIED)
    before = auth.record
    assert auth.rebind("") == REBIND_NO_MAC
    assert auth.record == before


def test_rebind_with_a_missing_key_grants_nothing(setup: Setup) -> None:
    auth = granted_record(setup, state=VERIFIED, serial="SER1")
    (setup.android / KEY_FILE).unlink()
    moved = setup.auth(OTHER_ENDPOINT)
    assert moved.rebind(OTHER_MAC) == REBIND_KEY_CHANGED
    record = moved.record
    assert (record.state, record.serial) == (VERIFIED, "SER1")
    assert (record.endpoint, record.mac) == (OTHER_ENDPOINT, OTHER_MAC)
    assert auth.keys.fingerprint() is None


def test_rebind_drops_serial_and_timeout_and_keeps_granted_at(setup: Setup) -> None:
    auth = granted_record(
        setup,
        state=VERIFIED,
        serial="SER1",
        timeout_disabled=True,
        timeout_attempts=2,
        granted_at=77.0,
        last_handshake_at=88.0,
    )
    assert auth.rebind(OTHER_MAC) == REBIND_DONE
    record = auth.record
    assert record.state == GRANTED
    assert (record.serial, record.timeout_disabled, record.timeout_attempts) == ("", False, 0)
    assert (record.granted_at, record.last_handshake_at) == (77.0, 0.0)
    assert record.mac == OTHER_MAC


def test_rebind_keeps_a_refusal_as_a_refusal(setup: Setup) -> None:
    auth = granted_record(setup, state=NEEDS_USER)
    assert auth.rebind(OTHER_MAC) == REBIND_DONE
    assert auth.record.state == NEEDS_USER
    assert auth.record.mac == OTHER_MAC


def test_rebind_on_an_empty_record_stays_empty_but_learns_the_mac(setup: Setup) -> None:
    auth = setup.auth()
    assert auth.rebind(MAC) == REBIND_DONE
    assert auth.record == AdbAuthRecord(endpoint=ENDPOINT, mac=MAC)


def test_clear_persists_an_empty_record(setup: Setup) -> None:
    granted_record(setup, state=VERIFIED).clear()
    assert setup.auth().record == AdbAuthRecord()
    assert json.loads((setup.state / STATE_FILE).read_text(encoding="utf-8"))["state"] == ""


def test_forget_device_demotes_verified_and_resets_the_adjustments(setup: Setup) -> None:
    auth = granted_record(
        setup, state=VERIFIED, serial="SER1", timeout_disabled=True, timeout_attempts=2
    )
    auth.forget_device()
    record = auth.record
    assert record.state == GRANTED
    assert (record.serial, record.timeout_disabled, record.timeout_attempts) == ("", False, 0)
    assert (record.fingerprint, record.endpoint, record.mac) == (
        auth.record.fingerprint,
        ENDPOINT,
        MAC,
    )


@pytest.mark.parametrize("state", [NEEDS_USER, GRANTED, ""])
def test_forget_device_never_marks_a_refusal_nor_changes_another_state(
    setup: Setup, state: str
) -> None:
    auth = granted_record(setup, state=state, serial="SER1")
    auth.forget_device()
    assert auth.record.state == state
    assert auth.record.serial == ""


# --- demais marcações ------------------------------------------------------------------------


def test_mark_needs_permission_clears_the_serial_and_is_idempotent(setup: Setup) -> None:
    auth = granted_record(setup, state=VERIFIED, serial="SER1")
    auth.mark_needs_permission()
    assert (auth.record.state, auth.record.serial) == (NEEDS_USER, "")
    stamp = (setup.state / STATE_FILE).stat().st_mtime_ns
    auth.note_serial("SER2")  # um serial novo sobrevive a um `needs_user` repetido
    auth.mark_needs_permission()
    assert auth.record.serial == "SER2"
    assert (setup.state / STATE_FILE).stat().st_mtime_ns >= stamp


def test_note_serial_does_not_rewrite_an_unchanged_serial(setup: Setup) -> None:
    auth = setup.auth()
    auth.note_serial("SER1")
    path = setup.state / STATE_FILE
    os.utime(path, (1, 1))
    auth.note_serial("SER1")
    assert path.stat().st_mtime == 1


def test_timeout_step_pending_stops_at_the_limit_or_when_disabled(setup: Setup) -> None:
    auth = setup.auth()
    assert auth.timeout_step_pending() is True
    for attempt in range(MAX_TIMEOUT_ATTEMPTS):
        assert auth.timeout_step_pending() is True, attempt
        auth.note_timeout_attempt()
    assert auth.timeout_step_pending() is False
    auth.mark_timeout_disabled()
    assert auth.timeout_step_pending() is False
    other = setup.auth()
    other.mark_timeout_disabled()
    assert other.timeout_step_pending() is False


def test_the_timeout_step_is_retried_after_the_refusals_once_per_interval(setup: Setup) -> None:
    # A TV that refused three times is asked again later: giving up would leave the 7-day expiry
    # on, and a TV unused through ADB for a week would ask for the permission again.
    auth = setup.auth()
    for _ in range(MAX_TIMEOUT_ATTEMPTS):
        auth.note_timeout_attempt()
    assert auth.timeout_step_pending() is False
    setup.clock += TIMEOUT_RETRY_SECONDS - 1
    assert auth.timeout_step_pending() is False
    setup.clock += 1
    assert auth.timeout_step_pending() is True
    assert setup.auth().timeout_step_pending() is True  # the interval survives a restart
    auth.note_timeout_attempt()
    assert auth.timeout_step_pending() is False
    setup.clock += TIMEOUT_RETRY_SECONDS
    assert auth.timeout_step_pending() is True
    auth.mark_timeout_disabled()
    assert auth.timeout_step_pending() is False


def test_the_timeout_step_limit_and_interval_are_parameters(setup: Setup) -> None:
    auth = AdbAuthorization(
        setup.state,
        setup.keys,
        ENDPOINT,
        wall_clock=lambda: setup.clock,
        max_timeout_attempts=1,
        timeout_retry_seconds=60.0,
    )
    auth.note_timeout_attempt()
    assert auth.timeout_step_pending() is False
    setup.clock += 60
    assert auth.timeout_step_pending() is True


def test_a_clock_moved_back_does_not_block_the_timeout_step_retry(setup: Setup) -> None:
    auth = setup.auth()
    for _ in range(MAX_TIMEOUT_ATTEMPTS):
        auth.note_timeout_attempt()
    setup.clock -= 1
    assert auth.timeout_step_pending() is True


def test_timeout_attempts_beyond_the_limit_read_back_clamped(setup: Setup) -> None:
    auth = setup.auth()
    for _ in range(MAX_TIMEOUT_ATTEMPTS + 2):
        auth.note_timeout_attempt()
    assert auth.record.timeout_attempts == MAX_TIMEOUT_ATTEMPTS + 2
    assert setup.auth().record.timeout_attempts == MAX_TIMEOUT_ATTEMPTS


def test_has_grant_and_key_and_endpoint_match(setup: Setup) -> None:
    auth = granted_record(setup)
    assert auth.has_grant() is True
    assert auth.key_and_endpoint_match() is False  # só `verified` conta
    assert setup.auth(OTHER_ENDPOINT).has_grant() is False
    verified = granted_record(setup, state=VERIFIED)
    assert verified.has_grant() is True
    assert verified.key_and_endpoint_match() is True
    assert setup.auth(OTHER_ENDPOINT).key_and_endpoint_match() is False
    granted_record(setup, state=NEEDS_USER)
    assert setup.auth().has_grant() is False


def test_key_and_endpoint_match_restores_a_vanished_key_first(setup: Setup) -> None:
    auth = granted_record(setup, state=VERIFIED)
    fingerprint = setup.keys.fingerprint()
    assert fingerprint
    assert setup.keys.back_up(fingerprint)
    (setup.android / KEY_FILE).unlink()
    assert auth.key_and_endpoint_match() is True
    assert setup.keys.fingerprint() == fingerprint


def test_snapshot_key_restores_then_reads_and_is_none_without_any_key(setup: Setup) -> None:
    auth = setup.auth()
    assert auth.snapshot_key() is None
    fingerprint = setup.write_key(pem())
    assert fingerprint
    assert setup.keys.back_up(fingerprint)
    (setup.android / KEY_FILE).write_bytes(b"")
    assert auth.snapshot_key() == fingerprint


def test_prepare_prefers_the_copy_of_the_registered_key(setup: Setup) -> None:
    first, second = pem("primeira"), pem("segunda")
    first_fp, second_fp = key_fingerprint(first), key_fingerprint(second)
    assert first_fp and second_fp
    for fingerprint, data, mtime in ((first_fp, first, 100), (second_fp, second, 200)):
        setup.write_key(data)
        assert setup.keys.back_up(fingerprint)
        os.utime(setup.backup / fingerprint, (mtime, mtime))
    setup.write_state(state=GRANTED, fingerprint=first_fp, endpoint=ENDPOINT)
    (setup.android / KEY_FILE).unlink()
    setup.auth().prepare()
    assert setup.keys.fingerprint() == first_fp


# --- _sync -----------------------------------------------------------------------------------


def test_a_state_file_that_disappears_is_read_as_empty(setup: Setup) -> None:
    auth = granted_record(setup, state=VERIFIED)
    assert auth.record.state == VERIFIED
    (setup.state / STATE_FILE).unlink()
    assert auth.record == AdbAuthRecord()


def test_a_state_file_that_turns_into_garbage_is_read_as_empty(setup: Setup) -> None:
    auth = granted_record(setup, state=VERIFIED)
    (setup.state / STATE_FILE).write_text("{ quebrado", encoding="utf-8")
    assert auth.record == AdbAuthRecord()
    assert auth.verified_for(MAC) is False


def test_a_successful_save_clears_a_pending_change(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    auth = setup.auth()
    real: Callable[..., Any] = file_swap.replace_file
    monkeypatch.setattr(
        "uniover_agent.adapters.adb_authorization.replace_file",
        lambda *_a, **_k: (_ for _ in ()).throw(OSError()),
    )
    auth.note_serial("SER1")  # fica pendente
    monkeypatch.setattr("uniover_agent.adapters.adb_authorization.replace_file", real)
    auth.note_serial("SER2")  # grava e zera a pendência
    state_file = setup.state / STATE_FILE
    seen = state_file.stat().st_mtime_ns
    other = setup.auth()
    other.note_timeout_attempt()  # outro processo grava depois
    # O tamanho não muda (0 vira 1) e duas gravações seguidas podem cair no mesmo instante do
    # relógio do sistema de arquivos: o horário posterior é fixado aqui, sem depender da sorte.
    os.utime(state_file, ns=(seen + 1_000_000_000, seen + 1_000_000_000))
    with caplog.at_level(logging.WARNING):
        assert auth.record.timeout_attempts == 1
    assert "descartada" not in caplog.text


def test_a_write_with_the_same_size_and_timestamp_is_still_read(setup: Setup) -> None:
    auth = granted_record(setup, timeout_attempts=0)
    state_file = setup.state / STATE_FILE
    auth.note_timeout_attempt()  # the attempt time is already written, so only the count changes
    before = state_file.stat()
    setup.auth().note_timeout_attempt()
    os.utime(state_file, ns=(before.st_atime_ns, before.st_mtime_ns))
    after = state_file.stat()
    assert (after.st_size, after.st_mtime_ns) == (before.st_size, before.st_mtime_ns)
    assert auth.record.timeout_attempts == 2


def test_a_state_file_that_cannot_be_read_for_a_moment_keeps_the_record(
    setup: Setup, monkeypatch: pytest.MonkeyPatch
) -> None:
    auth = granted_record(setup, state=VERIFIED)

    def locked(self: Path) -> bytes:
        raise PermissionError

    with monkeypatch.context() as patch:
        patch.setattr(Path, "read_bytes", locked)
        assert auth.record.state == VERIFIED
    setup.auth().mark_needs_permission()
    assert auth.record.state == NEEDS_USER
