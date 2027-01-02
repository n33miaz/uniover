"""Bordas do arquivo de queda: limite de tamanho, rotação, cabeçalho e falha de E/S."""

import errno
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import crash_trace

CRASH_LIMIT = 256 * 1024


def open_crash(logs: Path) -> Any:
    handle = crash_trace._open_crash_file(logs)
    assert handle is not None
    handle.close()
    return handle


def test_a_crash_file_exactly_at_the_limit_is_kept_and_one_byte_more_is_rotated(
    tmp_path: Path,
) -> None:
    logs = tmp_path / "logs"
    logs.mkdir()
    crash = logs / crash_trace.CRASH_FILE
    crash.write_bytes(b"x" * CRASH_LIMIT)

    open_crash(logs)

    assert not (logs / (crash_trace.CRASH_FILE + ".1")).exists()
    assert crash.stat().st_size > CRASH_LIMIT  # o cabeçalho foi acrescentado, nada girou

    crash.write_bytes(b"y" * (CRASH_LIMIT + 1))
    open_crash(logs)

    rotated = logs / (crash_trace.CRASH_FILE + ".1")
    assert rotated.stat().st_size == CRASH_LIMIT + 1
    assert "execução iniciada" in crash.read_text(encoding="utf-8")
    assert crash.stat().st_size < 1024


def test_rotation_replaces_an_older_rotated_crash_file(tmp_path: Path) -> None:
    logs = tmp_path / "logs"
    logs.mkdir()
    rotated = logs / (crash_trace.CRASH_FILE + ".1")
    rotated.write_text("antigo", encoding="utf-8")
    (logs / crash_trace.CRASH_FILE).write_bytes(b"z" * (CRASH_LIMIT + 1))

    open_crash(logs)

    assert rotated.stat().st_size == CRASH_LIMIT + 1


def test_an_empty_crash_file_just_gets_the_header(tmp_path: Path) -> None:
    logs = tmp_path / "logs"
    logs.mkdir()
    (logs / crash_trace.CRASH_FILE).write_bytes(b"")

    open_crash(logs)

    lines = (logs / crash_trace.CRASH_FILE).read_text(encoding="utf-8").splitlines()
    assert len(lines) == 1 and lines[0].startswith("--- execução iniciada ")


def test_each_run_appends_its_own_header_to_the_same_file(tmp_path: Path) -> None:
    for _ in range(3):
        open_crash(tmp_path / "logs")
    text = (tmp_path / "logs" / crash_trace.CRASH_FILE).read_text(encoding="utf-8")
    assert text.count("execução iniciada") == 3


def test_a_logs_folder_that_is_a_file_gives_no_crash_file(tmp_path: Path) -> None:
    (tmp_path / "logs").write_text("não é pasta", encoding="utf-8")
    assert crash_trace._open_crash_file(tmp_path / "logs") is None


def test_a_crash_file_that_is_a_folder_gives_no_crash_file(tmp_path: Path) -> None:
    (tmp_path / "logs" / crash_trace.CRASH_FILE).mkdir(parents=True)
    assert crash_trace._open_crash_file(tmp_path / "logs") is None


class _HeaderRefused:
    """Arquivo que abre e recusa a primeira escrita (disco cheio): lembra se foi fechado."""

    closed = False

    def write(self, _text: str) -> int:
        raise OSError(errno.ENOSPC, "No space left on device")

    def close(self) -> None:
        self.closed = True


def test_a_refused_header_write_does_not_leak_the_open_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    handle = _HeaderRefused()
    monkeypatch.setattr(Path, "open", lambda self, *args, **kwargs: handle)

    assert crash_trace._open_crash_file(tmp_path / "logs") is None
    assert handle.closed
