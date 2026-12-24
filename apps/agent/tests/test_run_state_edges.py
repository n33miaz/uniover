"""Bordas do rastro das execuções: arquivo ausente, estragado, truncado e dono antigo."""

import json
import logging
import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from uniover_agent.adapters.run_state import (
    LOCK_FILE,
    OWNER_FILE,
    STATE_FILE,
    STOP_REASON_FILE,
    RunState,
)

START = datetime(2026, 10, 31, 12, 0, tzinfo=UTC)
RECORD = {"state": "stopped", "reason": "pedido_do_dono", "pid": 7, "run": "abc"}


def state(runtime: Path, *, now: datetime = START, pid: int = 100) -> RunState:
    return RunState(runtime, pid=pid, now=lambda: now, uptime=lambda: None)


def written(runtime: Path) -> dict[str, object]:
    data: dict[str, object] = json.loads((runtime / STATE_FILE).read_text(encoding="utf-8"))
    return data


def test_a_missing_runtime_folder_is_created_and_has_no_previous_trace(tmp_path: Path) -> None:
    runtime = tmp_path / "nao" / "existe"
    assert state(runtime).begin("0.1.0") is None
    assert written(runtime)["state"] == "running"


def test_end_without_begin_leaves_a_stopped_record_the_next_run_reads_as_clean(
    tmp_path: Path,
) -> None:
    state(tmp_path).end("pedido_do_dono")
    assert written(tmp_path)["state"] == "stopped"
    previous = state(tmp_path, now=START + timedelta(minutes=1)).begin("0.1.0")
    assert previous is not None and previous.outcome == "clean"


def test_a_missing_stop_reason_file_is_no_supervisor_stop(tmp_path: Path) -> None:
    state(tmp_path).begin("0.1.0")
    assert not (tmp_path / STOP_REASON_FILE).exists()
    previous = state(tmp_path, now=START + timedelta(hours=1)).begin("0.1.0")
    assert previous is not None and previous.outcome == "abrupt"


@pytest.mark.parametrize(
    "content",
    [
        b"",
        b"   \n",
        b"[1, 2, 3]",
        b'"texto"',
        b"null",
        b"42",
        b'{"state": "stopped", "reason": ',
        b'{"state": "stopped", "reason": "x"',
        b"\xff\xfe\x00\x01 lixo binario",
        '{"reason": "ação"}'.encode()[:-3],
    ],
    ids=[
        "empty",
        "blank",
        "list",
        "string",
        "null",
        "number",
        "truncated-in-value",
        "truncated-before-brace",
        "binary",
        "cut-inside-multibyte",
    ],
)
def test_an_unreadable_state_file_is_no_trace_and_is_replaced(
    tmp_path: Path, content: bytes
) -> None:
    (tmp_path / STATE_FILE).write_bytes(content)
    assert state(tmp_path).begin("0.1.0") is None
    assert (written(tmp_path)["state"], written(tmp_path)["pid"]) == ("running", 100)


def test_a_state_file_over_the_size_limit_is_ignored(tmp_path: Path) -> None:
    big = dict(RECORD, padding="x" * 5000)
    (tmp_path / STATE_FILE).write_text(json.dumps(big), encoding="utf-8")
    assert state(tmp_path).begin("0.1.0") is None


def test_a_state_file_with_a_utf8_bom_is_still_read(tmp_path: Path) -> None:
    (tmp_path / STATE_FILE).write_text(json.dumps(RECORD), encoding="utf-8-sig")
    previous = state(tmp_path).begin("0.1.0")
    assert previous is not None and previous.outcome == "clean"
    assert "pedido_do_dono" in previous.detail


def test_a_stopped_record_without_reason_still_reads_as_clean(tmp_path: Path) -> None:
    (tmp_path / STATE_FILE).write_text(json.dumps({"state": "stopped"}), encoding="utf-8")
    previous = state(tmp_path).begin("0.1.0")
    assert previous is not None and previous.outcome == "clean"
    assert "sem motivo" in previous.detail


def test_a_running_record_with_a_broken_start_time_is_still_an_abrupt_end(tmp_path: Path) -> None:
    (tmp_path / STATE_FILE).write_text(
        json.dumps({"state": "running", "startedAt": "ontem"}), encoding="utf-8"
    )
    previous = state(tmp_path).begin("0.1.0")
    assert previous is not None and previous.outcome == "abrupt"


def test_a_stop_reason_with_a_bom_and_padding_is_read_and_consumed(tmp_path: Path) -> None:
    state(tmp_path).begin("0.1.0")
    (tmp_path / STOP_REASON_FILE).write_text("  UPDATE \r\n", encoding="utf-8-sig")
    previous = state(tmp_path, now=START + timedelta(minutes=1)).begin("0.2.0")
    assert previous is not None and previous.outcome == "supervisor"
    assert not (tmp_path / STOP_REASON_FILE).exists()


def test_reading_the_trace_twice_changes_nothing(tmp_path: Path) -> None:
    (tmp_path / STATE_FILE).write_text(json.dumps(RECORD), encoding="utf-8")
    run = state(tmp_path)
    before = (tmp_path / STATE_FILE).read_bytes()
    assert run._on_disk() == run._on_disk() == RECORD
    assert (tmp_path / STATE_FILE).read_bytes() == before
    assert not (tmp_path / OWNER_FILE).exists()


def test_a_second_begin_sees_the_first_as_abrupt_not_as_the_old_trace(tmp_path: Path) -> None:
    (tmp_path / STATE_FILE).write_text(json.dumps(RECORD), encoding="utf-8")
    first = state(tmp_path, pid=100)
    second = state(tmp_path, now=START + timedelta(minutes=1), pid=200)
    one = first.begin("0.1.0")
    assert one is not None and one.outcome == "clean"
    two = second.begin("0.2.0")
    assert two is not None and two.outcome == "abrupt"
    assert written(tmp_path)["pid"] == 200


def test_end_twice_keeps_the_first_stop_on_disk(tmp_path: Path) -> None:
    run = state(tmp_path)
    run.begin("0.1.0")
    run.end("primeiro")
    snapshot = (tmp_path / STATE_FILE).read_bytes()
    run.end("segundo")
    assert (tmp_path / STATE_FILE).read_bytes() == snapshot


def test_an_older_owner_is_taken_over_by_a_newer_run(tmp_path: Path) -> None:
    (tmp_path / OWNER_FILE).write_text(f"velho {(START - timedelta(days=1)).timestamp()}")
    state(tmp_path, pid=200).begin("0.2.0")
    assert (tmp_path / OWNER_FILE).read_text().split()[0] != "velho"
    assert written(tmp_path)["pid"] == 200


def test_a_newer_owner_keeps_an_older_run_from_writing(tmp_path: Path) -> None:
    (tmp_path / OWNER_FILE).write_text(f"novo {(START + timedelta(seconds=30)).timestamp()}")
    calls = 0

    def clock() -> datetime:
        # A construção e o `begin()` leem a hora cedo; a conferência da dona, já depois da partida
        # dela.
        nonlocal calls
        calls += 1
        return START - timedelta(minutes=1) if calls <= 2 else START + timedelta(minutes=1)

    old = RunState(tmp_path, pid=100, now=clock, uptime=lambda: None)
    old.begin("0.1.0")
    old.end("tardio")
    assert not (tmp_path / STATE_FILE).exists()
    assert (tmp_path / OWNER_FILE).read_text().split()[0] == "novo"


@pytest.mark.parametrize("owner", ["", "so-um-campo", "run nao-e-numero", "run"])
def test_a_malformed_owner_file_is_replaced_by_the_run_starting(tmp_path: Path, owner: str) -> None:
    (tmp_path / OWNER_FILE).write_text(owner)
    state(tmp_path).begin("0.1.0")
    assert written(tmp_path)["pid"] == 100


def test_a_record_from_an_agent_that_does_not_know_the_owner_file_is_not_overwritten(
    tmp_path: Path,
) -> None:
    run = state(tmp_path)
    run.begin("0.1.0")
    foreign = {"state": "running", "pid": 9, "startedAt": "2026-10-31T12:00:05Z"}
    (tmp_path / STATE_FILE).write_text(json.dumps(foreign), encoding="utf-8")
    run.end("pedido_do_dono")
    assert written(tmp_path) == foreign


def test_a_lock_file_left_behind_does_not_block_the_next_run(tmp_path: Path) -> None:
    (tmp_path / LOCK_FILE).write_text("sobra de uma execucao morta")
    assert state(tmp_path).begin("0.1.0") is None
    assert written(tmp_path)["state"] == "running"


@pytest.mark.xfail(
    strict=True,
    raises=UnicodeDecodeError,
    reason="`_store_if_latest` lê o dono em ascii estrito e só `OSError` é capturado (#2084)",
)
def test_an_owner_file_corrupted_after_the_claim_does_not_raise(tmp_path: Path) -> None:
    run = state(tmp_path)
    run.begin("0.1.0")
    run.flush(timeout=5)
    (tmp_path / OWNER_FILE).write_bytes(b"\xff\xfe\x00 lixo")
    run.end("pedido_do_dono")  # o módulo promete que nada aqui levanta erro
    run.flush(timeout=5)


def test_a_refused_read_while_loading_is_treated_as_no_record(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    run = state(tmp_path)

    def refuse() -> dict[str, object]:
        raise PermissionError(13, "sharing violation")

    monkeypatch.setattr(run, "_on_disk", refuse)
    assert run._load() == {}


def test_a_non_transient_replace_failure_is_logged_and_not_retried(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    def broken(_source: Path, _target: Path) -> None:
        raise OSError(5, "input/output error")

    run = RunState(tmp_path, pid=1, now=lambda: START, uptime=lambda: None, replace=broken)
    with caplog.at_level(logging.WARNING):
        assert run.begin("0.1.0") is None
    run.flush(timeout=5)
    assert not (tmp_path / STATE_FILE).exists()
    assert list(tmp_path.glob("*.tmp")) == []
    assert any("não consegui gravar" in record.message for record in caplog.records)


def test_a_failed_cleanup_of_the_temporary_file_keeps_the_original_error_handled(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    def broken(_source: Path, _target: Path) -> None:
        raise OSError(5, "input/output error")

    def refuse_unlink(self: Path, missing_ok: bool = False) -> None:
        raise PermissionError(13, "cannot remove")

    monkeypatch.setattr(Path, "unlink", refuse_unlink)
    run = RunState(tmp_path, pid=1, now=lambda: START, uptime=lambda: None, replace=broken)
    with caplog.at_level(logging.WARNING):
        run.begin("0.1.0")
    run.flush(timeout=5)
    assert not (tmp_path / STATE_FILE).exists()
    assert any("não consegui gravar" in record.message for record in caplog.records)


def test_a_retry_gives_up_when_the_main_thread_is_gone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    class Gone:
        def is_alive(self) -> bool:
            return False

    def locked(_source: Path, _target: Path) -> None:
        raise PermissionError(13, "in use")

    monkeypatch.setattr(threading, "main_thread", Gone)
    run = RunState(
        tmp_path,
        pid=1,
        now=lambda: START,
        uptime=lambda: None,
        replace=locked,
        sleep=lambda _seconds: None,
        exit_retry_seconds=0.5,
    )
    with caplog.at_level(logging.WARNING):
        run.begin("0.1.0")
        run.flush(timeout=5)
    assert not (tmp_path / STATE_FILE).exists()
    assert any("arquivo preso por outro processo" in r.message for r in caplog.records)
