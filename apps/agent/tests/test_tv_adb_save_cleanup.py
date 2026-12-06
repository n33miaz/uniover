"""Falha ao gravar o estado do ADB: a limpeza do temporário não mascara o erro original."""

from __future__ import annotations

import logging
from pathlib import Path

import pytest

from uniover_agent.adapters.adb_authorization import AdbAuthorization, AdbAuthRecord, AdbKeys


def _authorization(tmp_path: Path) -> AdbAuthorization:
    blocker = tmp_path / "arquivo-comum"
    blocker.write_text("não é pasta", encoding="utf-8")
    keys = AdbKeys(tmp_path / ".adb-key", tmp_path / "android")
    return AdbAuthorization(blocker / "tv", keys, "192.168.0.10:5555")


def test_a_failed_save_survives_a_cleanup_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    def broken_unlink(self: Path, missing_ok: bool = False) -> None:
        raise NotADirectoryError("a pasta de estado está sob um arquivo")

    # No Linux o `unlink` já falha assim; no Windows força o mesmo erro de limpeza.
    monkeypatch.setattr(Path, "unlink", broken_unlink)
    authorization = _authorization(tmp_path)
    record = AdbAuthRecord(state="granted")

    with caplog.at_level(logging.WARNING):
        authorization._save(record)  # não pode levantar o erro da limpeza

    assert authorization._pending == record
    assert "não consegui gravar o estado da permissão do ADB" in caplog.text


def test_a_failed_save_under_a_regular_file_keeps_the_state_in_memory(tmp_path: Path) -> None:
    authorization = _authorization(tmp_path)
    record = AdbAuthRecord(state="granted")

    authorization._save(record)

    assert authorization._pending == record
