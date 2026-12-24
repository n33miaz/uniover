"""Bordas e erros do módulo `adb_authorization` que os testes do canal ADB não exercitam.

Aqui só entram unidades puras (sem `adb` falso, sem rede): classificação de chave, leitura
defensiva do arquivo de estado, cópias de chave, e cada ramo das perguntas de identidade da TV.
"""

import json
import logging
import os
import shutil
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import adb_authorization as module
from uniover_agent.adapters import file_swap
from uniover_agent.adapters.adb_authorization import (
    GATE_ADDRESS_CHANGED,
    GATE_DEVICE_CHANGED,
    GATE_KEY_CHANGED,
    GATE_MAC_UNKNOWN,
    GATE_NEVER,
    GATE_OTHER,
    GATE_TV_REFUSED,
    GATE_UNPROVEN,
    GRANTED,
    KEY_BROKEN,
    KEY_FILE,
    KEY_UNKNOWN,
    KEY_VALID,
    MAX_TIMEOUT_ATTEMPTS,
    NEEDS_USER,
    PUBLIC_KEY_FILE,
    REBIND_DONE,
    REBIND_KEY_CHANGED,
    REBIND_NO_MAC,
    STATE_FILE,
    TIMEOUT_RETRY_SECONDS,
    VERIFIED,
    AdbAuthorization,
    AdbAuthRecord,
    AdbKeys,
    classify_key,
    default_android_dir,
    key_fingerprint,
)

ENDPOINT = "192.168.1.6:5555"
OTHER_ENDPOINT = "192.168.1.9:5555"
MAC = "aa:bb:cc:dd:ee:01"
OTHER_MAC = "aa:bb:cc:dd:ee:02"


def pem(body: str = "abc") -> bytes:
    """Uma chave PEM inteira (conteúdo de mentira, só o formato importa)."""
    return f"-----BEGIN PRIVATE KEY-----\n{body}\n-----END PRIVATE KEY-----\n".encode()


class Setup:
    """Pastas isoladas e uma fábrica de `AdbAuthorization` sobre elas."""

    def __init__(self, root: Path) -> None:
        self.android = root / "android"
        self.backup = root / "backup"
        self.state = root / "state"
        self.android.mkdir()
        self.clock = 1000.0
        self.keys = AdbKeys(self.backup, self.android)

    def write_key(self, data: bytes) -> str | None:
        (self.android / KEY_FILE).write_bytes(data)
        return key_fingerprint(data)

    def auth(self, endpoint: str = ENDPOINT) -> AdbAuthorization:
        return AdbAuthorization(self.state, self.keys, endpoint, wall_clock=lambda: self.clock)

    def write_state(self, **fields: Any) -> None:
        self.state.mkdir(exist_ok=True)
        (self.state / STATE_FILE).write_text(json.dumps(fields), encoding="utf-8")


@pytest.fixture
def setup(tmp_path: Path) -> Setup:
    return Setup(tmp_path)


def granted_record(setup: Setup, **overrides: Any) -> AdbAuthorization:
    """Uma permissão `granted` gravada para a chave de agora, neste endereço, com MAC anotado."""
    fingerprint = setup.write_key(pem())
    fields: dict[str, Any] = {
        "state": GRANTED,
        "fingerprint": fingerprint,
        "endpoint": ENDPOINT,
        "mac": MAC,
    }
    fields.update(overrides)
    setup.write_state(**fields)
    return setup.auth()


# --- classify_key e key_fingerprint ---------------------------------------------------------


@pytest.mark.parametrize(
    ("data", "expected"),
    [
        (b"", KEY_BROKEN),
        (b"   \r\n\t ", KEY_BROKEN),
        (b"\xef\xbb\xbf", KEY_BROKEN),
        (b"-----BEGIN PRIVATE KEY-----\nabc", KEY_BROKEN),
        (b"-----END PRIVATE KEY-----\n", KEY_UNKNOWN),
        (b"ssh-rsa AAAA", KEY_UNKNOWN),
        (b"\xff\xfe\x00\x01", KEY_UNKNOWN),
        (b"\r\n  " + pem(), KEY_VALID),
        (pem() + b"lixo depois do fim", KEY_VALID),
    ],
)
def test_classify_key_edges(data: bytes, expected: str) -> None:
    """Vazia e truncada são `broken`; o que não parece PEM é `unknown` e nunca se toca."""
    assert classify_key(data) == expected


def test_fingerprint_is_short_and_depends_on_the_exact_bytes() -> None:
    first = key_fingerprint(pem("um"))
    assert first is not None
    assert len(first) == module.FINGERPRINT_LENGTH
    assert key_fingerprint(pem("um")) == first
    assert key_fingerprint(pem("dois")) != first
    # Com a marca de ordem de bytes o arquivo é outro: o resumo cobre os bytes, não o texto.
    assert key_fingerprint(b"\xef\xbb\xbf" + pem("um")) != first


@pytest.mark.parametrize("data", [b"", b"-----BEGIN X-----", b"nada de PEM"])
def test_fingerprint_is_none_for_a_key_that_is_not_whole(data: bytes) -> None:
    assert key_fingerprint(data) is None


def test_default_android_dir_is_under_the_home(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    assert default_android_dir() == tmp_path / ".android"
    assert AdbKeys(tmp_path / "b").key_path == tmp_path / ".android" / KEY_FILE


# --- AdbKeys ---------------------------------------------------------------------------------


def test_fingerprint_of_a_missing_or_directory_key_is_none(setup: Setup) -> None:
    assert setup.keys.fingerprint() is None
    (setup.android / KEY_FILE).mkdir()  # ler um diretório dá OSError
    assert setup.keys.fingerprint() is None


def test_backups_is_empty_without_a_backup_dir_and_ignores_stray_files(setup: Setup) -> None:
    assert setup.keys.backups() == []
    setup.backup.mkdir()
    (setup.backup / "solto.txt").write_text("x")
    assert setup.keys.backups() == []


def test_backups_lists_newest_first_and_skips_a_copy_with_the_wrong_name(setup: Setup) -> None:
    old_key, new_key = pem("velha"), pem("nova")
    old, new = key_fingerprint(old_key), key_fingerprint(new_key)
    assert old and new
    for name, data, mtime in ((old, old_key, 100), (new, new_key, 200)):
        folder = setup.backup / name
        folder.mkdir(parents=True)
        (folder / KEY_FILE).write_bytes(data)
        os.utime(folder, (mtime, mtime))
    wrong = setup.backup / "0123456789abcdef"
    wrong.mkdir()
    (wrong / KEY_FILE).write_bytes(pem("outra"))
    os.utime(wrong, (300, 300))
    empty = setup.backup / "semchave"
    empty.mkdir()
    assert setup.keys.backups() == [new, old]


def test_restore_does_nothing_without_candidates(setup: Setup) -> None:
    (setup.android / KEY_FILE).write_bytes(b"")
    assert setup.keys.restore_if_missing() is False
    assert (setup.android / KEY_FILE).read_bytes() == b""
    assert not (setup.android / (KEY_FILE + ".invalido")).exists()


def test_restore_leaves_an_unknown_format_and_a_valid_key_alone(setup: Setup) -> None:
    original = pem("nova")
    fingerprint = setup.write_key(original)
    assert fingerprint
    assert setup.keys.back_up(fingerprint)
    (setup.android / KEY_FILE).write_bytes(b"ssh-rsa AAAA")
    assert setup.keys.restore_if_missing() is False
    assert (setup.android / KEY_FILE).read_bytes() == b"ssh-rsa AAAA"
    (setup.android / KEY_FILE).write_bytes(pem("outra"))
    assert setup.keys.restore_if_missing() is False


def test_restore_prefers_the_registered_copy_else_the_newest(setup: Setup) -> None:
    first, second = pem("primeira"), pem("segunda")
    first_fp, second_fp = key_fingerprint(first), key_fingerprint(second)
    assert first_fp and second_fp
    for fingerprint, data, mtime in ((first_fp, first, 100), (second_fp, second, 200)):
        setup.write_key(data)
        assert setup.keys.back_up(fingerprint)
        os.utime(setup.backup / fingerprint, (mtime, mtime))
    (setup.android / KEY_FILE).unlink()
    assert setup.keys.restore_if_missing(prefer="naoexiste") is True
    assert setup.keys.fingerprint() == second_fp
    (setup.android / KEY_FILE).write_bytes(b"")
    assert setup.keys.restore_if_missing(prefer=first_fp) is True
    assert setup.keys.fingerprint() == first_fp
    # O arquivo truncado foi posto de lado, não apagado.
    assert (setup.android / (KEY_FILE + ".invalido")).exists()


def test_restore_creates_the_android_dir_when_it_is_gone(setup: Setup, tmp_path: Path) -> None:
    fingerprint = setup.write_key(pem())
    assert fingerprint
    assert setup.keys.back_up(fingerprint)
    fresh = AdbKeys(setup.backup, tmp_path / "novo" / ".android")
    assert fresh.restore_if_missing() is True
    assert fresh.fingerprint() == fingerprint


def test_restore_reports_false_when_the_key_cannot_be_read(
    setup: Setup, monkeypatch: pytest.MonkeyPatch
) -> None:
    (setup.android / KEY_FILE).write_bytes(b"")

    def boom(self: Path) -> bytes:
        raise PermissionError

    monkeypatch.setattr(Path, "read_bytes", boom)
    assert setup.keys.restore_if_missing() is False


def test_restore_survives_a_failing_copy_and_logs_without_the_key(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    fingerprint = setup.write_key(pem("segredo-xyz"))
    assert fingerprint
    assert setup.keys.back_up(fingerprint)
    (setup.android / KEY_FILE).write_bytes(b"")

    def boom(*_args: object, **_kwargs: object) -> None:
        raise PermissionError

    monkeypatch.setattr(shutil, "copyfile", boom)
    with caplog.at_level(logging.WARNING):
        assert setup.keys.restore_if_missing() is False
    assert "PermissionError" in caplog.text
    assert "segredo-xyz" not in caplog.text


def test_back_up_refuses_a_key_that_is_not_the_expected_one(setup: Setup) -> None:
    fingerprint = setup.write_key(pem("a"))
    assert fingerprint
    assert setup.keys.back_up("0" * 16) is False
    assert setup.keys.back_up("") is False
    assert not setup.backup.exists()
    (setup.android / KEY_FILE).unlink()
    assert setup.keys.back_up(fingerprint) is False


def test_back_up_copies_the_public_part_only_when_it_exists(setup: Setup) -> None:
    fingerprint = setup.write_key(pem())
    assert fingerprint
    assert setup.keys.back_up(fingerprint) is True
    folder = setup.backup / fingerprint
    assert (folder / KEY_FILE).is_file()
    assert not (folder / PUBLIC_KEY_FILE).exists()
    other = setup.write_key(pem("com-publica"))
    assert other
    (setup.android / PUBLIC_KEY_FILE).write_text("publica")
    assert setup.keys.back_up(other) is True
    assert (setup.backup / other / PUBLIC_KEY_FILE).read_text() == "publica"


def test_back_up_is_a_noop_when_a_good_copy_already_exists(setup: Setup) -> None:
    fingerprint = setup.write_key(pem())
    assert fingerprint
    assert setup.keys.back_up(fingerprint) is True
    assert setup.keys.back_up(fingerprint) is False
    assert [entry.name for entry in setup.backup.iterdir()] == [fingerprint]


def test_back_up_leaves_no_scratch_folder_when_the_copy_fails(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    fingerprint = setup.write_key(pem())
    assert fingerprint
    setup.backup.mkdir()

    def boom(*_args: object, **_kwargs: object) -> None:
        raise OSError("disco cheio")

    monkeypatch.setattr(shutil, "copyfile", boom)
    with caplog.at_level(logging.WARNING):
        assert setup.keys.back_up(fingerprint) is False
    assert list(setup.backup.iterdir()) == []
    assert "OSError" in caplog.text


def test_back_up_does_not_warn_when_another_process_wins_the_race(
    setup: Setup, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    key = pem()
    fingerprint = setup.write_key(key)
    assert fingerprint
    setup.backup.mkdir()
    real_copy = shutil.copyfile

    def copy_then_lose_the_race(source: Any, destination: Any) -> Any:
        # Outro processo guarda uma cópia que confere logo depois desta cópia provisória.
        winner = setup.backup / fingerprint
        winner.mkdir(exist_ok=True)
        (winner / KEY_FILE).write_bytes(key)
        return real_copy(source, destination)

    monkeypatch.setattr(shutil, "copyfile", copy_then_lose_the_race)
    with caplog.at_level(logging.WARNING):
        # `expected in backups()` já é verdade na checagem inicial? Não: a cópia só aparece no meio.
        assert setup.keys.back_up(fingerprint) is False
    assert caplog.text == ""
    assert [entry.name for entry in setup.backup.iterdir()] == [fingerprint]


def test_back_up_sets_aside_a_truncated_copy_instead_of_deleting_it(setup: Setup) -> None:
    fingerprint = setup.write_key(pem())
    assert fingerprint
    ruined = setup.backup / fingerprint
    ruined.mkdir(parents=True)
    (ruined / KEY_FILE).write_bytes(b"-----BEGIN truncada")
    assert setup.keys.back_up(fingerprint) is True
    assert setup.keys.backups() == [fingerprint]
    aside = [entry for entry in setup.backup.iterdir() if entry.name.startswith(".ruim-")]
    assert len(aside) == 1
    assert (aside[0] / KEY_FILE).read_bytes() == b"-----BEGIN truncada"


# --- leitura defensiva do arquivo de estado --------------------------------------------------


@pytest.mark.parametrize("content", ["", "não é json", "[1, 2]", "null", '"texto"', "42", "{"])
def test_a_state_file_that_is_not_an_object_starts_clean(setup: Setup, content: str) -> None:
    setup.state.mkdir()
    (setup.state / STATE_FILE).write_text(content, encoding="utf-8")
    assert setup.auth().record == AdbAuthRecord()


def test_a_state_path_that_is_a_directory_starts_clean(setup: Setup) -> None:
    (setup.state / STATE_FILE).mkdir(parents=True)
    assert setup.auth().record == AdbAuthRecord()


def test_a_state_file_with_invalid_utf8_starts_clean(setup: Setup) -> None:
    setup.state.mkdir()
    (setup.state / STATE_FILE).write_bytes(b"\xff\xfe{")
    assert setup.auth().record == AdbAuthRecord()


def test_an_unknown_state_name_falls_back_to_none(setup: Setup) -> None:
    setup.write_state(state="admin", fingerprint="abc", endpoint=ENDPOINT)
    record = setup.auth().record
    assert record.state == ""
    assert record.fingerprint == "abc"


@pytest.mark.parametrize(
    ("raw", "expected"),
    [(-5, 0), (0, 0), (2, 2), (99, MAX_TIMEOUT_ATTEMPTS), ("2", 2), (2.9, 2), (True, 1)],
)
def test_timeout_attempts_is_clamped_into_range(setup: Setup, raw: Any, expected: int) -> None:
    setup.write_state(state=GRANTED, timeout_attempts=raw)
    assert setup.auth().record.timeout_attempts == expected


@pytest.mark.parametrize("raw", ["muitas", None, [3], {"n": 1}])
def test_a_timeout_attempts_of_the_wrong_type_discards_the_whole_record(
    setup: Setup, raw: Any
) -> None:
    setup.write_state(state=VERIFIED, fingerprint="abc", timeout_attempts=raw)
    assert setup.auth().record == AdbAuthRecord()


@pytest.mark.parametrize("raw", [1, "true", "True", 1.0, None, [True]])
def test_timeout_disabled_is_only_true_for_a_json_true(setup: Setup, raw: Any) -> None:
    setup.write_state(state=GRANTED, timeout_disabled=raw)
    assert setup.auth().record.timeout_disabled is False


def test_timeout_disabled_true_is_kept(setup: Setup) -> None:
    setup.write_state(state=GRANTED, timeout_disabled=True)
    assert setup.auth().record.timeout_disabled is True


def test_long_text_fields_are_truncated(setup: Setup) -> None:
    setup.write_state(
        state=GRANTED,
        fingerprint="f" * 100,
        endpoint="e" * 100,
        mac="m" * 100,
        serial="s" * 100,
    )
    record = setup.auth().record
    assert len(record.fingerprint) == module.FINGERPRINT_LENGTH
    assert len(record.endpoint) == 64
    assert len(record.mac) == 32
    assert len(record.serial) == 64


@pytest.mark.parametrize("text", ["1e400", "NaN", "Infinity", "-Infinity"])
def test_non_finite_times_become_zero_and_keep_the_rest(setup: Setup, text: str) -> None:
    setup.state.mkdir()
    (setup.state / STATE_FILE).write_text(
        f'{{"state": "granted", "granted_at": {text}, "last_handshake_at": {text}}}',
        encoding="utf-8",
    )
    record = setup.auth().record
    assert (record.state, record.granted_at, record.last_handshake_at) == (GRANTED, 0.0, 0.0)


@pytest.mark.parametrize("raw", ['"ontem"', "null", "[1]", "{}"])
def test_non_numeric_times_discard_the_record(setup: Setup, raw: str) -> None:
    setup.state.mkdir()
    (setup.state / STATE_FILE).write_text(
        f'{{"state": "granted", "granted_at": {raw}}}', encoding="utf-8"
    )
    assert setup.auth().record == AdbAuthRecord()


def test_a_numeric_string_time_is_accepted(setup: Setup) -> None:
    setup.write_state(state=GRANTED, granted_at="12.5", last_handshake_at=7)
    record = setup.auth().record
    assert (record.granted_at, record.last_handshake_at) == (12.5, 7.0)


def test_missing_fields_use_the_defaults(setup: Setup) -> None:
    setup.write_state(state=VERIFIED)
    assert setup.auth().record == AdbAuthRecord(state=VERIFIED)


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


# --- perguntas de identidade -----------------------------------------------------------------


def test_verified_for_needs_every_condition(setup: Setup) -> None:
    auth = granted_record(setup, state=VERIFIED)
    assert auth.verified_for(MAC) is True
    assert auth.verified_for(OTHER_MAC) is False
    assert auth.verified_for(None) is False
    assert auth.verified_for("") is False
    assert setup.auth(OTHER_ENDPOINT).verified_for(MAC) is False
    setup.write_key(pem("outra-chave"))
    assert auth.verified_for(MAC) is False
    (setup.android / KEY_FILE).unlink()
    assert auth.verified_for(MAC) is False


def test_verified_for_is_false_when_the_record_has_no_mac(setup: Setup) -> None:
    auth = granted_record(setup, state=VERIFIED, mac="")
    assert auth.verified_for(MAC) is False
    assert auth.verified_for("") is False


def test_keeps_channel_needs_the_expiry_switched_off(setup: Setup) -> None:
    auth = granted_record(setup, state=VERIFIED)
    assert auth.keeps_channel(MAC) is False
    auth.mark_timeout_disabled()
    assert auth.keeps_channel(MAC) is True
    assert auth.keeps_channel(OTHER_MAC) is False
    assert auth.keeps_channel(None) is False


def test_keeps_channel_is_false_for_a_granted_record_even_with_the_expiry_off(
    setup: Setup,
) -> None:
    auth = granted_record(setup, timeout_disabled=True)
    assert auth.keeps_channel(MAC) is False


@pytest.mark.parametrize(
    ("record_mac", "mac", "expected"),
    [
        (MAC, MAC, True),
        (MAC, None, True),
        (MAC, "", True),
        ("", MAC, True),
        ("", "", True),
        (MAC, OTHER_MAC, False),
    ],
)
def test_granted_for_treats_an_unknown_mac_as_compatible(
    setup: Setup, record_mac: str, mac: str | None, expected: bool
) -> None:
    assert granted_record(setup, mac=record_mac).granted_for(mac) is expected


def test_granted_for_is_only_for_the_granted_state(setup: Setup) -> None:
    assert granted_record(setup, state=VERIFIED).granted_for(MAC) is False
    assert granted_record(setup, state=NEEDS_USER).granted_for(MAC) is False
    assert granted_record(setup, state="").granted_for(MAC) is False


def test_granted_for_fails_on_another_key_or_endpoint(setup: Setup) -> None:
    auth = granted_record(setup)
    assert setup.auth(OTHER_ENDPOINT).granted_for(MAC) is False
    setup.write_key(pem("outra"))
    assert auth.granted_for(MAC) is False


@pytest.mark.parametrize(
    ("record_mac", "mac", "expected"),
    [
        (MAC, MAC, True),
        (MAC, "", True),
        (MAC, None, True),
        ("", "", True),
        ("", None, True),
        ("", MAC, False),
        (MAC, OTHER_MAC, False),
    ],
)
def test_proven_for_mac_matrix(
    setup: Setup, record_mac: str, mac: str | None, expected: bool
) -> None:
    assert granted_record(setup, state=VERIFIED, mac=record_mac).proven_for(mac) is expected


def test_proven_for_is_false_for_granted_and_for_another_endpoint(setup: Setup) -> None:
    assert granted_record(setup).proven_for(MAC) is False
    verified = granted_record(setup, state=VERIFIED)
    assert setup.auth(OTHER_ENDPOINT).proven_for(MAC) is False
    assert verified.proven_for(MAC) is True


def test_can_adopt_needs_grant_key_and_a_recorded_mac(setup: Setup) -> None:
    granted_record(setup)
    assert setup.auth(OTHER_ENDPOINT).can_adopt() is True
    assert setup.auth().can_adopt() is False  # mesmo endereço: nada a adotar
    granted_record(setup, state=VERIFIED)
    assert setup.auth(OTHER_ENDPOINT).can_adopt() is True
    granted_record(setup, state=NEEDS_USER)
    assert setup.auth(OTHER_ENDPOINT).can_adopt() is False
    granted_record(setup, mac="")
    assert setup.auth(OTHER_ENDPOINT).can_adopt() is False
    granted_record(setup, endpoint="")
    assert setup.auth(OTHER_ENDPOINT).can_adopt() is False
    granted_record(setup)
    setup.write_key(pem("outra"))
    assert setup.auth(OTHER_ENDPOINT).can_adopt() is False
    (setup.android / KEY_FILE).unlink()
    assert setup.auth(OTHER_ENDPOINT).can_adopt() is False


@pytest.mark.parametrize(
    ("record_mac", "mac", "expected"),
    [
        (MAC, OTHER_MAC, True),
        (MAC, MAC, False),
        (MAC, "", False),
        (MAC, None, False),
        ("", OTHER_MAC, False),
    ],
)
def test_another_device_at_needs_two_read_macs(
    setup: Setup, record_mac: str, mac: str | None, expected: bool
) -> None:
    assert granted_record(setup, mac=record_mac).another_device_at(mac) is expected


def test_another_device_at_ignores_needs_user_and_a_changed_key(setup: Setup) -> None:
    assert granted_record(setup, state=NEEDS_USER).another_device_at(OTHER_MAC) is False
    auth = granted_record(setup)
    setup.write_key(pem("outra"))
    assert auth.another_device_at(OTHER_MAC) is False


# --- adopt_endpoint --------------------------------------------------------------------------


def test_adopt_endpoint_carries_the_whole_record(
    setup: Setup, caplog: pytest.LogCaptureFixture
) -> None:
    granted_record(setup, state=VERIFIED, serial="SER1", timeout_disabled=True, granted_at=5.0)
    moved = setup.auth(OTHER_ENDPOINT)
    with caplog.at_level(logging.INFO):
        assert moved.adopt_endpoint(MAC) is True
    record = moved.record
    assert record.endpoint == OTHER_ENDPOINT
    assert (record.state, record.serial, record.timeout_disabled) == (VERIFIED, "SER1", True)
    assert record.granted_at == 5.0
    assert MAC not in caplog.text
    assert moved.verified_for(MAC) is True


@pytest.mark.parametrize(
    "mac",
    [None, "", OTHER_MAC],
)
def test_adopt_endpoint_refuses_an_unread_or_different_mac(setup: Setup, mac: str | None) -> None:
    granted_record(setup)
    moved = setup.auth(OTHER_ENDPOINT)
    assert moved.adopt_endpoint(mac) is False
    assert moved.record.endpoint == ENDPOINT


def test_adopt_endpoint_refuses_every_other_precondition(setup: Setup) -> None:
    assert setup.auth(OTHER_ENDPOINT).adopt_endpoint(MAC) is False  # sem registro
    granted_record(setup)
    assert setup.auth().adopt_endpoint(MAC) is False  # mesmo endereço
    granted_record(setup, state=NEEDS_USER)
    assert setup.auth(OTHER_ENDPOINT).adopt_endpoint(MAC) is False
    granted_record(setup, mac="")
    assert setup.auth(OTHER_ENDPOINT).adopt_endpoint(MAC) is False
    granted_record(setup)
    setup.write_key(pem("outra"))
    assert setup.auth(OTHER_ENDPOINT).adopt_endpoint(MAC) is False


# --- gate_reason -----------------------------------------------------------------------------


def test_gate_reason_covers_every_reason(setup: Setup) -> None:
    assert setup.auth().gate_reason(MAC) == GATE_NEVER
    granted_record(setup, state=NEEDS_USER)
    assert setup.auth().gate_reason(MAC) == GATE_TV_REFUSED
    granted_record(setup)
    assert setup.auth().gate_reason(MAC) == GATE_UNPROVEN
    assert setup.auth().gate_reason(None) == GATE_UNPROVEN
    assert setup.auth().gate_reason(OTHER_MAC) == GATE_DEVICE_CHANGED
    assert setup.auth(OTHER_ENDPOINT).gate_reason(MAC) == GATE_ADDRESS_CHANGED
    assert setup.auth(OTHER_ENDPOINT).gate_reason(None) == GATE_ADDRESS_CHANGED
    assert setup.auth(OTHER_ENDPOINT).gate_reason("") == GATE_MAC_UNKNOWN
    assert setup.auth(OTHER_ENDPOINT).gate_reason(OTHER_MAC) == GATE_DEVICE_CHANGED
    granted_record(setup, state=VERIFIED)
    assert setup.auth().gate_reason(MAC) == GATE_OTHER
    assert setup.auth().gate_reason(None) == GATE_MAC_UNKNOWN
    assert setup.auth().gate_reason("") == GATE_MAC_UNKNOWN
    granted_record(setup, state=VERIFIED, mac="")
    assert setup.auth().gate_reason(MAC) == GATE_MAC_UNKNOWN


def test_gate_reason_key_change_wins_over_a_refusal_and_a_missing_key_counts_too(
    setup: Setup,
) -> None:
    auth = granted_record(setup, state=NEEDS_USER)
    setup.write_key(pem("outra"))
    assert auth.gate_reason(MAC) == GATE_KEY_CHANGED
    (setup.android / KEY_FILE).unlink()
    assert auth.gate_reason(MAC) == GATE_KEY_CHANGED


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
