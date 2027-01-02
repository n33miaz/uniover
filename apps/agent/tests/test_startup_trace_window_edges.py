"""Bordas da janela de repetição e das gravações independentes do rastro de partida."""

from pathlib import Path

import pytest

from tests.support_crash_startup import queued
from uniover_agent.adapters import startup_trace
from uniover_agent.adapters.diagnostics_file import FileDiagnosticStore
from uniover_agent.adapters.startup_trace import (
    LOG_FILE,
    REPEAT_SECONDS,
    log_once,
    record_startup_failure,
)


def drain(base: Path) -> None:
    store = FileDiagnosticStore(base / "runtime")
    while batch := store.take(100):
        store.confirm(batch)


# --- startup_trace: janela de repetição ---------------------------------------------------------


def test_the_window_closes_at_exactly_the_repeat_interval(tmp_path: Path) -> None:
    assert record_startup_failure("cofre", "a", base=tmp_path, clock=lambda: 1000.0)
    drain(tmp_path)  # só a regra do marcador conta: a fila já não tem o mesmo motivo

    just_inside = 1000.0 + REPEAT_SECONDS - 0.001
    assert not record_startup_failure("cofre", "b", base=tmp_path, clock=lambda: just_inside)
    assert record_startup_failure(
        "cofre", "c", base=tmp_path, clock=lambda: 1000.0 + REPEAT_SECONDS
    )


def test_a_clock_set_back_reopens_the_window(tmp_path: Path) -> None:
    assert record_startup_failure("cofre", "a", base=tmp_path, clock=lambda: 1000.0)
    drain(tmp_path)

    assert record_startup_failure("cofre", "b", base=tmp_path, clock=lambda: 500.0)


@pytest.mark.parametrize("content", ["", "   ", "abc", "nan", "inf", "-inf", "1e999x"])
def test_an_unreadable_or_odd_marker_does_not_hold_the_window(tmp_path: Path, content: str) -> None:
    runtime = tmp_path / "runtime"
    runtime.mkdir()
    (runtime / "startup-failure.cofre.txt").write_text(content, encoding="utf-8")

    assert record_startup_failure("cofre", "a", base=tmp_path, clock=lambda: 1000.0)


def test_a_queued_event_holds_the_reason_even_when_the_marker_is_gone(tmp_path: Path) -> None:
    assert record_startup_failure("cofre", "a", base=tmp_path, clock=lambda: 1000.0)
    (tmp_path / "runtime" / "startup-failure.cofre.txt").unlink()

    assert not record_startup_failure(
        "cofre", "b", base=tmp_path, clock=lambda: 1000.0 + 10 * REPEAT_SECONDS
    )


def test_a_marker_that_cannot_be_written_does_not_undo_the_queued_event(tmp_path: Path) -> None:
    runtime = tmp_path / "runtime"
    (runtime / "startup-failure.cofre.txt").mkdir(parents=True)

    assert record_startup_failure("cofre", "a", base=tmp_path, clock=lambda: 1000.0) is True

    assert len(queued(tmp_path)) == 1
    assert not record_startup_failure("cofre", "b", base=tmp_path, clock=lambda: 1001.0)


def test_a_marker_swap_that_fails_leaves_no_temporary_file(tmp_path: Path) -> None:
    runtime = tmp_path / "runtime"
    (runtime / "startup-failure.cofre.txt").mkdir(parents=True)

    record_startup_failure("cofre", "a", base=tmp_path, clock=lambda: 1000.0)

    assert list(runtime.glob("*.tmp")) == []


# --- startup_trace: gravações independentes ------------------------------------------------------


def test_a_log_that_cannot_be_written_does_not_stop_the_queue(tmp_path: Path) -> None:
    (tmp_path / "logs").write_text("não é pasta", encoding="utf-8")

    assert record_startup_failure("cofre", "a", base=tmp_path, clock=lambda: 1000.0) is True

    assert len(queued(tmp_path)) == 1
    assert (tmp_path / "runtime" / "startup-failure.cofre.txt").exists()


def test_the_clock_or_the_install_folder_failing_never_raises(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken_clock() -> float:
        raise OSError("relógio")

    assert record_startup_failure("cofre", "a", base=tmp_path, clock=broken_clock) is False

    def broken_base() -> Path:
        raise OSError("sem instalação")

    monkeypatch.setattr(startup_trace, "installation_base", broken_base)
    assert record_startup_failure("cofre", "a") is False
    log_once("cofre", "a")


def test_the_default_base_is_the_installation_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(startup_trace, "installation_base", lambda: tmp_path)

    assert record_startup_failure("cofre", "a", clock=lambda: 1000.0)
    log_once("outro", "uma vez", clock=lambda: 1000.0)

    text = (tmp_path / "logs" / LOG_FILE).read_text(encoding="utf-8")
    assert [line.split("startup: ")[1] for line in text.splitlines()] == [
        "cofre: a",
        "uma vez",
    ]
