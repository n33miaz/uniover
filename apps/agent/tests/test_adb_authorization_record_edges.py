import json
import logging
from pathlib import Path

import pytest

from uniover_agent.adapters.adb_authorization import (
    GRANTED,
    KEY_FILE,
    NEEDS_USER,
    STATE_FILE,
    VERIFIED,
    AdbAuthorization,
    AdbAuthRecord,
)

from .support_adb_authorization import (
    ENDPOINT,
    MAC,
    OTHER_ENDPOINT,
    OTHER_MAC,
    Setup,
    make_setup,
    pem,
)


@pytest.fixture
def setup(tmp_path: Path) -> Setup:
    return make_setup(tmp_path)


# --- gravação --------------------------------------------------------------------------------


def test_save_failure_keeps_the_state_in_memory_and_warns(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    auth = setup.auth()

    def boom(*_args: object, **_kwargs: object) -> None:
        raise PermissionError

    monkeypatch.setattr("uniover_agent.adapters.adb_authorization.replace_file", boom)
    with caplog.at_level(logging.WARNING):
        auth.mark_needs_permission()
    assert "PermissionError" in caplog.text
    assert auth.record.state == NEEDS_USER  # a memória segue, mesmo sem disco
    assert not (setup.state / STATE_FILE).exists()


def test_a_write_that_cannot_create_the_folder_still_updates_memory(
    setup: Setup, tmp_path: Path
) -> None:
    blocker = tmp_path / "arquivo"
    blocker.write_text("x")
    auth = AdbAuthorization(blocker / "dentro", setup.keys, ENDPOINT)
    auth.note_serial("SER123")
    assert auth.record.serial == "SER123"


def test_the_saved_file_is_json_with_every_field_and_no_key_material(setup: Setup) -> None:
    fingerprint = setup.write_key(pem("conteudo-secreto"))
    auth = setup.auth()
    assert auth.mark_granted(fingerprint, MAC)
    text = (setup.state / STATE_FILE).read_text(encoding="utf-8")
    saved = json.loads(text)
    assert set(saved) == set(AdbAuthRecord.__dataclass_fields__)
    assert "conteudo-secreto" not in text
    assert not list(setup.state.glob("*.tmp"))


# --- _record_grant ---------------------------------------------------------------------------


def test_a_grant_with_a_missing_snapshot_is_refused(setup: Setup) -> None:
    setup.write_key(pem())
    auth = setup.auth()
    assert auth.mark_granted(None, MAC) is False
    assert auth.mark_verified(None, MAC) is False
    assert auth.record == AdbAuthRecord()


def test_a_grant_is_refused_when_the_key_vanished_after_the_snapshot(setup: Setup) -> None:
    fingerprint = setup.write_key(pem())
    (setup.android / KEY_FILE).unlink()
    assert setup.auth().mark_granted(fingerprint, MAC) is False


def test_a_grant_without_a_mac_warns_and_does_not_open_the_door(
    setup: Setup, caplog: pytest.LogCaptureFixture
) -> None:
    fingerprint = setup.write_key(pem())
    auth = setup.auth()
    with caplog.at_level(logging.WARNING):
        assert auth.mark_verified(fingerprint, None) is True
    assert "MAC" in caplog.text
    assert auth.verified_for(None) is False
    assert auth.verified_for("") is False
    assert auth.verified_for(MAC) is False


def test_a_first_grant_stamps_the_times_and_backs_up_the_key(setup: Setup) -> None:
    fingerprint = setup.write_key(pem())
    auth = setup.auth()
    assert auth.mark_granted(fingerprint, MAC)
    record = auth.record
    assert record.state == GRANTED
    assert (record.granted_at, record.last_handshake_at) == (1000.0, 1000.0)
    assert fingerprint in setup.keys.backups()


def test_a_later_grant_keeps_the_first_granted_at_and_moves_the_handshake(setup: Setup) -> None:
    fingerprint = setup.write_key(pem())
    auth = setup.auth()
    auth.mark_granted(fingerprint, MAC)
    setup.clock = 5000.0
    auth.mark_verified(fingerprint, MAC)
    record = auth.record
    assert (record.granted_at, record.last_handshake_at) == (1000.0, 5000.0)
    assert record.state == VERIFIED


def test_a_granted_read_never_demotes_a_verified_record(setup: Setup) -> None:
    fingerprint = setup.write_key(pem())
    auth = setup.auth()
    auth.mark_verified(fingerprint, MAC)
    setup.clock = 9999.0
    assert auth.mark_granted(fingerprint, MAC) is True
    assert auth.record.state == VERIFIED
    assert auth.record.last_handshake_at == 1000.0  # nada foi regravado


def test_a_granted_read_for_another_tv_does_replace_a_verified_record(setup: Setup) -> None:
    fingerprint = setup.write_key(pem())
    auth = setup.auth()
    auth.mark_verified(fingerprint, MAC)
    assert auth.mark_granted(fingerprint, OTHER_MAC) is True
    record = auth.record
    assert (record.state, record.mac) == (GRANTED, OTHER_MAC)


def test_an_empty_mac_never_erases_the_mac_of_the_same_tv(setup: Setup) -> None:
    fingerprint = setup.write_key(pem())
    auth = setup.auth()
    auth.mark_granted(fingerprint, MAC)
    auth.mark_granted(fingerprint, "")
    assert auth.record.mac == MAC


def test_another_tv_does_not_inherit_serial_or_timeout(setup: Setup) -> None:
    fingerprint = setup.write_key(pem())
    auth = setup.auth()
    auth.mark_granted(fingerprint, MAC)
    auth.note_serial("SER1")
    auth.mark_timeout_disabled()
    auth.note_timeout_attempt()
    auth.mark_granted(fingerprint, OTHER_MAC)
    record = auth.record
    assert (record.serial, record.timeout_disabled, record.timeout_attempts) == ("", False, 0)
    assert record.mac == OTHER_MAC


def test_a_new_endpoint_is_another_tv_for_a_grant(setup: Setup) -> None:
    fingerprint = setup.write_key(pem())
    setup.auth().mark_granted(fingerprint, MAC)
    moved = setup.auth(OTHER_ENDPOINT)
    moved.note_serial("SER1")
    moved.mark_granted(fingerprint, MAC)
    assert moved.record.serial == ""
    assert moved.record.endpoint == OTHER_ENDPOINT
