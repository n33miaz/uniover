"""Rastro das execuções: como a anterior terminou e o que o Python registra quando algo cai."""

import asyncio
import json
import logging
import os
import subprocess
import sys
import textwrap
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from tests.test_diagnostics import MemoryStore
from uniover_agent.adapters import crash_trace, update_lock
from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.adapters.run_state import (
    STATE_FILE,
    STOP_REASON_FILE,
    SUPERVISOR_REASONS,
    RunState,
)
from uniover_agent.core.diagnostics import DiagnosticsRecorder

START = datetime(2026, 10, 31, 12, 0, tzinfo=UTC)


def state(
    runtime: Path, *, now: datetime = START, uptime: float | None = None, pid: int = 100
) -> RunState:
    return RunState(runtime, pid=pid, now=lambda: now, uptime=lambda: uptime)


def test_the_first_ever_run_has_no_previous_trace(tmp_path: Path) -> None:
    assert state(tmp_path).begin("0.1.0") is None
    written = json.loads((tmp_path / STATE_FILE).read_text(encoding="utf-8"))
    assert (written["state"], written["pid"], written["version"]) == ("running", 100, "0.1.0")


def test_an_orderly_stop_is_remembered_with_its_reason(tmp_path: Path) -> None:
    first = state(tmp_path)
    first.begin("0.1.0")
    first.end("credencial_recusada")
    previous = state(tmp_path, now=START + timedelta(hours=1), pid=200).begin("0.1.0")
    assert previous is not None and previous.outcome == "clean"
    assert "credencial_recusada" in previous.detail


def test_only_the_first_end_counts_and_a_later_run_is_not_closed_by_an_older_one(
    tmp_path: Path,
) -> None:
    old = state(tmp_path, pid=100)
    old.begin("0.1.0")
    state(tmp_path, pid=200).begin("0.1.0")  # outra execução assumiu o arquivo
    old.end("tardio")
    assert json.loads((tmp_path / STATE_FILE).read_text(encoding="utf-8"))["state"] == "running"
    new = state(tmp_path, pid=300)
    new.begin("0.1.0")
    new.end("primeiro")
    new.end("segundo")
    assert json.loads((tmp_path / STATE_FILE).read_text(encoding="utf-8"))["reason"] == "primeiro"


def test_a_run_that_vanished_without_a_word_is_an_abrupt_end(tmp_path: Path) -> None:
    state(tmp_path).begin("0.1.0")
    previous = state(tmp_path, now=START + timedelta(hours=2), uptime=9 * 3600.0).begin("0.1.0")
    assert previous is not None and previous.outcome == "abrupt"
    assert "terminou sem se despedir" in previous.detail


def test_a_recent_windows_boot_explains_the_missing_run(tmp_path: Path) -> None:
    state(tmp_path).begin("0.1.0")
    previous = state(tmp_path, now=START + timedelta(hours=2), uptime=300.0).begin("0.1.0")
    assert previous is not None and previous.outcome == "abrupt"
    assert "foi ligado ou reiniciado há 5 min" in previous.detail


@pytest.mark.parametrize("reason", sorted(SUPERVISOR_REASONS))
def test_a_stop_the_supervisor_asked_for_is_not_a_crash(tmp_path: Path, reason: str) -> None:
    state(tmp_path).begin("0.1.0")
    (tmp_path / STOP_REASON_FILE).write_text(reason, encoding="ascii")
    previous = state(tmp_path, now=START + timedelta(minutes=5)).begin("0.1.0")
    assert previous is not None and previous.outcome == "supervisor"
    assert SUPERVISOR_REASONS[reason] in previous.detail
    # O pedido é lido uma vez: na subida seguinte não vale mais.
    assert not (tmp_path / STOP_REASON_FILE).exists()


def test_an_unknown_stop_reason_is_ignored_and_a_broken_state_file_is_no_trace(
    tmp_path: Path,
) -> None:
    state(tmp_path).begin("0.1.0")
    (tmp_path / STOP_REASON_FILE).write_text("qualquer coisa", encoding="ascii")
    previous = state(tmp_path).begin("0.1.0")
    assert previous is not None and previous.outcome == "abrupt"
    (tmp_path / STATE_FILE).write_text("{quebrado", encoding="utf-8")
    assert state(tmp_path).begin("0.1.0") is None


# --- crash_trace --------------------------------------------------------------------------------


@pytest.fixture
def traced(tmp_path: Path) -> tuple[DiagnosticsRecorder, MemoryStore, Path]:
    store = MemoryStore()
    recorder = DiagnosticsRecorder(store, FakeClock(START))
    logs = tmp_path / "logs"
    crash_trace.install_crash_trace(logs, recorder)
    return recorder, store, logs


def test_the_crash_file_is_created_and_marks_each_run(
    traced: tuple[DiagnosticsRecorder, MemoryStore, Path],
) -> None:
    _, _, logs = traced
    assert "execução iniciada" in (logs / crash_trace.CRASH_FILE).read_text(encoding="utf-8")


def test_an_unhandled_exception_is_logged_with_its_stack_recorded_and_chained(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    chained: list[type[BaseException]] = []
    monkeypatch.setattr(sys, "excepthook", lambda kind, error, trace: chained.append(kind))
    store = MemoryStore()
    crash_trace.install_crash_trace(tmp_path / "logs", DiagnosticsRecorder(store, FakeClock(START)))
    try:
        raise OSError("segredo C:\\Users\\x")
    except OSError as error:
        with caplog.at_level(logging.CRITICAL, logger="uniover_agent.crash"):
            sys.excepthook(type(error), error, error.__traceback__)
    [event] = store.events
    assert (event.kind, event.severity, event.component) == ("process.crashed", "error", "main")
    assert "segredo" not in event.detail and "OSError" in event.detail
    assert any(record.exc_info for record in caplog.records)
    # O gancho que já existia (o do interpretador, o do pytest) continua sendo chamado.
    assert chained == [OSError]


def test_installing_again_in_the_same_process_swaps_the_recorder_instead_of_wrapping_twice(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`run` roda de novo se a TV muda de endereço: a queda não pode sair registrada duas vezes."""
    monkeypatch.setattr(sys, "excepthook", lambda kind, error, trace: None)
    first, second = MemoryStore(), MemoryStore()
    logs = tmp_path / "logs"
    crash_trace.install_crash_trace(logs, DiagnosticsRecorder(first, FakeClock(START)))
    hook = sys.excepthook
    crash_trace.install_crash_trace(logs, DiagnosticsRecorder(second, FakeClock(START)))

    assert sys.excepthook is hook
    error = OSError("x")
    sys.excepthook(OSError, error, None)
    assert first.events == []
    assert len(second.events) == 1
    assert (logs / crash_trace.CRASH_FILE).read_text(encoding="utf-8").count(
        "execução iniciada"
    ) == 1


def test_ctrl_c_is_not_reported_as_a_crash(
    traced: tuple[DiagnosticsRecorder, MemoryStore, Path],
) -> None:
    _, store, _ = traced
    sys.excepthook(KeyboardInterrupt, KeyboardInterrupt(), None)
    assert store.events == []


def test_an_exception_that_kills_a_thread_is_recorded(
    traced: tuple[DiagnosticsRecorder, MemoryStore, Path],
) -> None:
    _, store, _ = traced

    def boom() -> None:
        raise ValueError("de dentro da thread")

    worker = threading.Thread(target=boom, name="leitor")
    worker.start()
    worker.join()
    [event] = store.events
    assert event.kind == "thread.failed"
    assert "leitor" in event.detail and "de dentro" not in event.detail


async def test_a_task_nobody_waited_for_is_recorded_by_the_loop_handler(
    traced: tuple[DiagnosticsRecorder, MemoryStore, Path],
) -> None:
    recorder, store, _ = traced
    handler = crash_trace.loop_exception_handler(recorder)
    handler(
        asyncio.get_running_loop(),
        {"message": "Task exception was never retrieved", "exception": KeyError("x")},
    )
    handler(asyncio.get_running_loop(), {"message": "sem exceção"})
    assert [e.kind for e in store.events] == ["loop.error", "loop.error"]
    assert "KeyError" in store.events[0].detail
    assert "KeyError" not in store.events[1].detail


def test_a_swap_refused_for_longer_than_any_short_retry_still_lands_the_stop(
    tmp_path: Path,
) -> None:
    # Enquanto roda, o `running` espera uma leitura de 10 s (40 recusas); o `stopped` espera uma de
    # 1,5 s (6 recusas), dentro do prazo de saída.
    run = RunState(
        tmp_path,
        pid=100,
        now=lambda: START,
        uptime=lambda: None,
        replace=refusing(set(range(1, 41)) | set(range(42, 48))),
        sleep=lambda _seconds: None,
    )
    run.begin("0.1.0")
    run.flush(timeout=5)
    assert written(tmp_path)["state"] == "running"
    run.end("pedido_do_dono")
    run.flush(timeout=5)
    assert (written(tmp_path)["state"], written(tmp_path).get("reason")) == (
        "stopped",
        "pedido_do_dono",
    )
    assert not list(tmp_path.glob("*.tmp"))


def refusing(calls: set[int]) -> Callable[[Path, Path], None]:
    """Troca recusada (a bandeja lendo o arquivo) nas chamadas de número dado, contadas de 1."""
    count = 0

    def replace(source: Path, target: Path) -> None:
        nonlocal count
        count += 1
        if count in calls:
            raise PermissionError(13, "Access is denied", None, 5)
        os.replace(source, target)

    return replace


def written(runtime: Path) -> dict[str, object]:
    data: dict[str, object] = json.loads((runtime / STATE_FILE).read_text(encoding="utf-8"))
    return data


def test_an_older_retry_never_replaces_the_stop_that_already_landed(tmp_path: Path) -> None:
    storing = threading.Event()
    resume = threading.Event()
    resumed: list[bool] = []

    class PausedRetry(RunState):
        def _store(self, data: dict[str, Any]) -> None:
            if threading.current_thread() is not threading.main_thread() and not storing.is_set():
                # A repetição já escolheu o `running` e está prestes a gravá-lo.
                storing.set()
                resumed.append(resume.wait(5))
            super()._store(data)

    run = PausedRetry(
        tmp_path,
        pid=100,
        now=lambda: START,
        uptime=lambda: None,
        replace=refusing({1}),
        sleep=lambda _seconds: None,
    )
    run.begin("0.1.0")
    assert storing.wait(5)
    run.end("pedido_do_dono")
    resume.set()
    run.flush(timeout=5)
    # Liberada pelo teste, não pelo prazo: o `end()` não esperou a repetição pausada.
    assert resumed == [True]
    assert (written(tmp_path)["state"], written(tmp_path).get("reason")) == (
        "stopped",
        "pedido_do_dono",
    )


def test_a_stop_refused_right_after_a_retry_decided_to_leave_still_gets_its_own_retry(
    tmp_path: Path,
) -> None:
    left = threading.Event()
    release = threading.Event()

    class LingeringRetry(RunState):
        def _retry_unsaved(self) -> None:
            super()._retry_unsaved()
            # A thread que já decidiu sair ainda está viva por um instante.
            left.set()
            release.wait(5)

    run = LingeringRetry(
        tmp_path,
        pid=100,
        now=lambda: START,
        uptime=lambda: None,
        replace=refusing({1, 3}),
        sleep=lambda _seconds: None,
    )
    run.begin("0.1.0")
    assert left.wait(5)
    run.end("pedido_do_dono")
    release.set()
    run.flush(timeout=5)
    assert (written(tmp_path)["state"], written(tmp_path).get("reason")) == (
        "stopped",
        "pedido_do_dono",
    )


def test_a_held_record_never_replaces_the_one_a_newer_owner_wrote(tmp_path: Path) -> None:
    # Passagem sem queda: a antiga ainda tem o `running` retido quando a nova grava o dela.
    held = threading.Event()
    release = threading.Event()

    def paused(_seconds: float) -> None:
        held.set()
        release.wait(5)

    old = RunState(
        tmp_path,
        pid=100,
        now=lambda: START,
        uptime=lambda: None,
        replace=refusing({1}),
        sleep=paused,
    )
    old.begin("0.1.0")
    assert held.wait(5)
    state(tmp_path, now=START + timedelta(minutes=1), pid=200).begin("0.2.0")
    old.end("handover")
    release.set()
    old.flush(timeout=5)
    assert (written(tmp_path)["state"], written(tmp_path)["pid"]) == ("running", 200)


def test_a_deferred_stop_never_closes_the_next_scope_of_the_same_process(tmp_path: Path) -> None:
    # A TV mudou de endereço: o mesmo processo abre outro escopo enquanto o `stopped` do anterior
    # ainda espera a troca.
    held = threading.Event()
    release = threading.Event()

    def paused(_seconds: float) -> None:
        held.set()
        release.wait(5)

    first = RunState(
        tmp_path,
        pid=100,
        now=lambda: START,
        uptime=lambda: None,
        replace=refusing({2}),
        sleep=paused,
    )
    first.begin("0.1.0")
    first.end("tv_mudou_de_endereco")
    assert held.wait(5)
    # Mesmo PID e mesmo segundo: só o escopo distingue um registro do outro.
    state(tmp_path, now=START, pid=100).begin("0.2.0")
    release.set()
    first.flush(timeout=5)
    assert (written(tmp_path)["state"], written(tmp_path)["version"]) == ("running", "0.2.0")


def test_a_stop_still_refused_gives_up_within_the_supervisor_exit_budget(tmp_path: Path) -> None:
    # O supervisor pede a saída e derruba o processo 10 s depois (`run-agent.ps1`); a thread da
    # repetição não pode segurar o processo além disso.
    ended = threading.Event()
    slept_after_end = 0.0

    def pause(seconds: float) -> None:
        nonlocal slept_after_end
        ended.wait(5)
        slept_after_end += seconds

    run = RunState(
        tmp_path,
        pid=100,
        now=lambda: START,
        uptime=lambda: None,
        replace=refusing(set(range(1, 1000))),
        sleep=pause,
    )
    run.begin("0.1.0")
    run.end("pedido_do_dono")
    ended.set()
    run.flush(timeout=5)
    assert slept_after_end <= 5.0


def test_a_refused_first_read_does_not_make_this_run_drop_its_own_record(tmp_path: Path) -> None:
    (tmp_path / STATE_FILE).write_text(
        json.dumps({"state": "stopped", "pid": 7, "startedAt": "2026-10-30T08:00:00Z"}),
        encoding="utf-8",
    )
    refused = [True]

    class TrayReadingAtStart(RunState):
        def _on_disk(self) -> dict[str, Any]:
            if refused.pop() if refused else False:
                raise PermissionError(13, "Access is denied", None, 5)
            return super()._on_disk()

    run = TrayReadingAtStart(tmp_path, pid=100, now=lambda: START, uptime=lambda: None)
    run.begin("0.1.0")
    run.flush(timeout=5)
    assert (written(tmp_path)["state"], written(tmp_path)["pid"]) == ("running", 100)


def test_an_older_write_in_progress_never_lands_over_a_newer_run(tmp_path: Path) -> None:
    storing = threading.Event()
    resume = threading.Event()

    class PausedRetry(RunState):
        def _store(self, data: dict[str, Any]) -> None:
            if threading.current_thread() is not threading.main_thread() and not storing.is_set():
                # A repetição antiga já conferiu o arquivo e ainda não gravou.
                storing.set()
                resume.wait(5)
            super()._store(data)

    old = PausedRetry(
        tmp_path,
        pid=100,
        now=lambda: START,
        uptime=lambda: None,
        replace=refusing({1}),
        sleep=lambda _seconds: None,
    )
    old.begin("0.1.0")
    assert storing.wait(5)
    old.end("handover")
    new = state(tmp_path, now=START + timedelta(minutes=1), pid=200)
    new.begin("0.2.0")
    resume.set()
    old.flush(timeout=5)
    new.flush(timeout=5)
    assert (written(tmp_path)["state"], written(tmp_path)["pid"]) == ("running", 200)


def test_an_older_record_landing_late_does_not_block_the_newer_run(tmp_path: Path) -> None:
    # As duas trocas são recusadas de início e a antiga consegue entrar primeiro.
    release_old = threading.Event()
    release_new = threading.Event()

    def held_until(release: threading.Event) -> Callable[[float], None]:
        def pause(_seconds: float) -> None:
            release.wait(5)

        return pause

    old = RunState(
        tmp_path,
        pid=100,
        now=lambda: START,
        uptime=lambda: None,
        replace=refusing({1}),
        sleep=held_until(release_old),
    )
    old.begin("0.1.0")
    old.end("handover")
    new = RunState(
        tmp_path,
        pid=200,
        now=lambda: START + timedelta(minutes=1),
        uptime=lambda: None,
        replace=refusing({1}),
        sleep=held_until(release_new),
    )
    new.begin("0.2.0")
    release_old.set()
    old.flush(timeout=5)
    release_new.set()
    new.flush(timeout=5)
    assert (written(tmp_path)["state"], written(tmp_path)["pid"]) == ("running", 200)


def test_a_first_claim_delayed_by_a_busy_lock_never_replaces_a_newer_owner(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    real_lock = update_lock.named_lock
    busy = [True]

    @contextmanager
    def busy_once(name: str, path: Path) -> Iterator[bool]:
        if busy:
            busy.pop()
            yield False
            return
        with real_lock(name, path) as held:
            yield held

    monkeypatch.setattr("uniover_agent.adapters.run_state.named_lock", busy_once)
    release = threading.Event()
    clock = [START]

    def paused(_seconds: float) -> None:
        release.wait(5)

    old = RunState(tmp_path, pid=100, now=lambda: clock[0], uptime=lambda: None, sleep=paused)
    old.begin("0.1.0")
    clock[0] = START + timedelta(minutes=1)
    new = state(tmp_path, now=clock[0], pid=200)
    new.begin("0.2.0")
    release.set()
    old.flush(timeout=5)
    assert (written(tmp_path)["state"], written(tmp_path)["pid"]) == ("running", 200)
    # A nova segue dona: o encerramento dela ainda entra no arquivo.
    new.end("pedido_do_dono")
    assert (written(tmp_path)["state"], written(tmp_path)["pid"]) == ("stopped", 200)


def test_a_clock_set_back_does_not_keep_a_new_run_from_owning_the_trace(tmp_path: Path) -> None:
    state(tmp_path, now=START + timedelta(hours=1)).begin("0.1.0")
    state(tmp_path, now=START, pid=200).begin("0.2.0")
    assert written(tmp_path)["pid"] == 200


def test_each_run_writes_through_its_own_temporary_file(tmp_path: Path) -> None:
    sources: list[str] = []

    def replace(source: Path, target: Path) -> None:
        sources.append(source.name)
        os.replace(source, target)

    for pid in (100, 200):
        RunState(tmp_path, pid=pid, uptime=lambda: None, replace=replace).begin("0.1.0")
    assert len(set(sources)) == 2
    assert all(name.endswith(".tmp") for name in sources)


def test_a_swap_refused_past_the_retry_window_is_not_dropped(tmp_path: Path) -> None:
    # A leitura dura mais que a janela de repetição: o registro segue retido até entrar.
    run = RunState(
        tmp_path,
        pid=100,
        now=lambda: START,
        uptime=lambda: None,
        replace=refusing(set(range(1, 20))),
        sleep=lambda _seconds: None,
        retry_seconds=1.0,
    )
    run.begin("0.1.0")
    run.flush(timeout=5)
    assert (tmp_path / STATE_FILE).exists()
    assert written(tmp_path)["state"] == "running"


def test_a_stop_after_the_retry_window_still_gets_the_exit_budget(tmp_path: Path) -> None:
    past_window = threading.Event()
    ended = threading.Event()
    pauses = 0

    def pause(_seconds: float) -> None:
        nonlocal pauses
        pauses += 1
        if pauses > 4:
            past_window.set()
            ended.wait(5)

    # Recusadas: a primeira troca, as 4 da janela, a 1ª depois dela e mais três já no `end()`.
    run = RunState(
        tmp_path,
        pid=100,
        now=lambda: START,
        uptime=lambda: None,
        replace=refusing(set(range(1, 10))),
        sleep=pause,
        retry_seconds=1.0,
    )
    run.begin("0.1.0")
    assert past_window.wait(5)
    run.end("pedido_do_dono")
    ended.set()
    run.flush(timeout=5)
    assert (tmp_path / STATE_FILE).exists()
    assert (written(tmp_path)["state"], written(tmp_path)["pid"]) == ("stopped", 100)
    assert written(tmp_path)["version"] == "0.1.0"


def test_a_process_leaving_without_end_is_not_held_by_the_retry(tmp_path: Path) -> None:
    script = textwrap.dedent(
        """
        import sys
        from pathlib import Path

        from uniover_agent.adapters.run_state import RunState

        def refuse(source, target):
            raise PermissionError(13, "Access is denied")

        RunState(Path(sys.argv[1]), uptime=lambda: None, replace=refuse).begin("0.1.0")
        """
    )
    subprocess.run([sys.executable, "-c", script, str(tmp_path)], check=True, timeout=30)  # noqa: S603
