"""Bordas do log de partida: rotação, janela por motivo e marca de sessão."""

from pathlib import Path

import pytest

from tests.support_crash_startup import queued
from uniover_agent.adapters import startup_trace
from uniover_agent.adapters.startup_trace import (
    LOG_FILE,
    REPEAT_SECONDS,
    log_once,
    mark_session_started,
    session_started,
)

LOG_LIMIT = 64 * 1024


# --- startup_trace: só o log e o log com janela ---------------------------------------------------


def test_the_startup_log_rotates_only_past_the_exact_size(tmp_path: Path) -> None:
    logs = tmp_path / "logs"
    logs.mkdir()
    log = logs / LOG_FILE
    log.write_bytes(b"x" * LOG_LIMIT)

    log_once("limite", "no limite", base=tmp_path)
    assert not (logs / (LOG_FILE + ".1")).exists()
    assert log.stat().st_size > LOG_LIMIT

    log.write_bytes(b"y" * (LOG_LIMIT + 1))
    log_once("passou", "passou", base=tmp_path)
    assert (logs / (LOG_FILE + ".1")).stat().st_size == LOG_LIMIT + 1
    assert log.read_text(encoding="utf-8").endswith("ERROR startup: passou\n")


def log_lines(base: Path) -> list[str]:
    path = base / "logs" / LOG_FILE
    return path.read_text(encoding="utf-8").splitlines() if path.exists() else []


def test_log_once_sanitizes_an_empty_and_a_secret_detail(tmp_path: Path) -> None:
    log_once("vazio", "", base=tmp_path)
    log_once("segredo", "senha=hunter2", base=tmp_path)

    text = (tmp_path / "logs" / LOG_FILE).read_text(encoding="utf-8")
    assert "hunter2" not in text
    assert text.splitlines()[0].endswith("ERROR startup: ")


def test_log_once_with_a_logs_folder_that_is_a_file_does_not_raise(tmp_path: Path) -> None:
    (tmp_path / "logs").write_text("não é pasta", encoding="utf-8")
    log_once("x", "x", base=tmp_path)


def test_log_once_repeats_only_at_exactly_the_repeat_interval(tmp_path: Path) -> None:
    log_once("ja_rodando", "um", base=tmp_path, clock=lambda: 1000.0)
    log_once("ja_rodando", "dois", base=tmp_path, clock=lambda: 1000.0 + REPEAT_SECONDS - 0.001)
    assert len(log_lines(tmp_path)) == 1

    log_once("ja_rodando", "tres", base=tmp_path, clock=lambda: 1000.0 + REPEAT_SECONDS)
    assert [line.split("startup: ")[1] for line in log_lines(tmp_path)] == ["um", "tres"]


def test_log_once_keeps_one_window_per_reason_and_never_touches_the_queue(tmp_path: Path) -> None:
    log_once("a", "x", base=tmp_path, clock=lambda: 1000.0)
    log_once("b", "y", base=tmp_path, clock=lambda: 1000.0)
    log_once("a", "z", base=tmp_path, clock=lambda: 1001.0)

    assert len(log_lines(tmp_path)) == 2
    assert queued(tmp_path) == []


def test_log_once_with_an_unwritable_marker_writes_the_line_each_time(tmp_path: Path) -> None:
    (tmp_path / "runtime" / "startup-failure.a.txt").mkdir(parents=True)

    log_once("a", "x", base=tmp_path, clock=lambda: 1000.0)
    log_once("a", "x", base=tmp_path, clock=lambda: 1001.0)

    assert len(log_lines(tmp_path)) == 2


def test_log_once_refuses_a_reason_that_would_build_a_path(tmp_path: Path) -> None:
    log_once("a/b", "x", base=tmp_path, clock=lambda: 1000.0)

    assert not (tmp_path / "runtime" / "startup-failure.a").exists()


# --- startup_trace: marca de sessão --------------------------------------------------------------


def test_the_session_mark_starts_unset_and_marking_twice_changes_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setitem(startup_trace._session, "started", False)
    assert session_started() is False
    mark_session_started()
    mark_session_started()
    assert session_started() is True
