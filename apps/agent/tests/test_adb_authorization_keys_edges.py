import logging
import os
import shutil
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import adb_authorization as module
from uniover_agent.adapters.adb_authorization import (
    KEY_BROKEN,
    KEY_FILE,
    KEY_UNKNOWN,
    KEY_VALID,
    PUBLIC_KEY_FILE,
    AdbKeys,
    classify_key,
    default_android_dir,
    key_fingerprint,
)

from .support_adb_authorization import (
    Setup,
    make_setup,
    pem,
)


@pytest.fixture
def setup(tmp_path: Path) -> Setup:
    return make_setup(tmp_path)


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
