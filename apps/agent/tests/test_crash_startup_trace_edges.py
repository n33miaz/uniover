"""Bordas do rastro de queda e do de partida: limites exatos, vazio, falha de E/S, repetição."""

import asyncio
import errno
import faulthandler
import logging
import os
import subprocess
import sys
import threading
import types
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest

from tests.test_diagnostics import MemoryStore
from uniover_agent.adapters import crash_trace, startup_trace
from uniover_agent.adapters.diagnostics_file import FileDiagnosticStore
from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.adapters.startup_trace import (
    CLAIM_MAX_SECONDS,
    CLAIM_UNREADABLE_SECONDS,
    LOG_FILE,
    REPEAT_SECONDS,
    describe_exception,
    log_once,
    log_only,
    mark_session_started,
    process_alive,
    record_startup_failure,
    sanitize,
    session_started,
)
from uniover_agent.core.diagnostics import DETAIL_LIMIT, DiagnosticsRecorder

START = datetime(2026, 12, 6, 12, 0, tzinfo=UTC)
CRASH_LIMIT = 256 * 1024
LOG_LIMIT = 64 * 1024


# --- crash_trace: o estado global (ganchos, lista de arquivos abertos) fica isolado por teste ----


@pytest.fixture
def isolated(monkeypatch: pytest.MonkeyPatch) -> Iterator[list[Any]]:
    """Ganchos e lista global restaurados; `faulthandler.enable` vira espião (não liga de fato)."""
    enabled: list[Any] = []
    monkeypatch.setattr(sys, "excepthook", lambda kind, error, trace: None)
    monkeypatch.setattr(threading, "excepthook", lambda args: None)
    monkeypatch.setattr(crash_trace, "_active_recorder", [])
    kept: list[Any] = []
    monkeypatch.setattr(crash_trace, "_keep_open", kept)
    monkeypatch.setattr(faulthandler, "enable", lambda **kwargs: enabled.append(kwargs.get("file")))
    yield enabled
    for handle in kept:
        handle.close()


def make_recorder() -> tuple[DiagnosticsRecorder, MemoryStore]:
    store = MemoryStore()
    return DiagnosticsRecorder(store, FakeClock(START)), store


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


@pytest.mark.xfail(
    strict=True,
    reason="defeito: se a escrita do cabeçalho falha, o arquivo aberto não é fechado (#2084)",
)
def test_a_refused_header_write_does_not_leak_the_open_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    handle = _HeaderRefused()
    monkeypatch.setattr(Path, "open", lambda self, *args, **kwargs: handle)

    assert crash_trace._open_crash_file(tmp_path / "logs") is None
    assert handle.closed


def test_install_without_a_usable_logs_folder_still_installs_the_hooks(
    tmp_path: Path, isolated: list[Any]
) -> None:
    (tmp_path / "logs").write_text("não é pasta", encoding="utf-8")
    recorder, store = make_recorder()

    crash_trace.install_crash_trace(tmp_path / "logs", recorder)

    assert isolated == []  # sem arquivo, sem `faulthandler`
    assert crash_trace._keep_open == []
    sys.excepthook(OSError, OSError("x"), None)
    assert [e.kind for e in store.events] == ["process.crashed"]


@pytest.mark.parametrize("failure", [RuntimeError, ValueError, OSError])
def test_a_faulthandler_that_refuses_to_start_is_only_a_warning(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    isolated: list[Any],
    failure: type[Exception],
) -> None:
    def refuse(**kwargs: object) -> None:
        if "file" in kwargs:  # o próprio pytest também chama `enable`, sem arquivo
            raise failure("recusado")

    monkeypatch.setattr(faulthandler, "enable", refuse)
    recorder, store = make_recorder()

    with caplog.at_level(logging.WARNING, logger="uniover_agent.crash"):
        crash_trace.install_crash_trace(tmp_path / "logs", recorder)

    assert any("falha fatal" in record.getMessage() for record in caplog.records)
    sys.excepthook(OSError, OSError("x"), None)
    assert len(store.events) == 1


def test_installing_twice_opens_one_crash_file_and_enables_faulthandler_once(
    tmp_path: Path, isolated: list[Any]
) -> None:
    logs = tmp_path / "logs"
    crash_trace.install_crash_trace(logs, make_recorder()[0])
    crash_trace.install_crash_trace(logs, make_recorder()[0])
    crash_trace.install_crash_trace(logs, make_recorder()[0])

    assert len(crash_trace._keep_open) == 1
    assert len(isolated) == 1
    assert isolated[0] is crash_trace._keep_open[0]


def test_the_swapped_recorder_serves_threads_and_the_loop_handler_gets_its_own(
    tmp_path: Path, isolated: list[Any]
) -> None:
    logs = tmp_path / "logs"
    first, second = make_recorder(), make_recorder()
    crash_trace.install_crash_trace(logs, first[0])
    crash_trace.install_crash_trace(logs, second[0])

    def boom() -> None:
        raise ValueError("x")

    worker = threading.Thread(target=boom, name="leitor")
    worker.start()
    worker.join()

    assert first[1].events == []
    assert [e.kind for e in second[1].events] == ["thread.failed"]


def test_ctrl_c_and_its_subclasses_are_not_crashes_but_still_reach_the_previous_hook(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    chained: list[type[BaseException]] = []
    monkeypatch.setattr(sys, "excepthook", lambda kind, error, trace: chained.append(kind))
    monkeypatch.setattr(threading, "excepthook", lambda args: None)
    monkeypatch.setattr(crash_trace, "_active_recorder", [])
    monkeypatch.setattr(crash_trace, "_keep_open", [])
    monkeypatch.setattr(faulthandler, "enable", lambda **_kwargs: None)
    recorder, store = make_recorder()
    crash_trace.install_crash_trace(tmp_path / "logs", recorder)

    class Stop(KeyboardInterrupt):
        pass

    sys.excepthook(KeyboardInterrupt, KeyboardInterrupt(), None)
    sys.excepthook(Stop, Stop(), None)
    sys.excepthook(SystemExit, SystemExit(1), None)

    assert chained == [KeyboardInterrupt, Stop, SystemExit]
    assert [e.kind for e in store.events] == ["process.crashed"]
    for handle in crash_trace._keep_open:
        handle.close()


def _hook_args(
    kind: type[BaseException] | None, value: BaseException | None, thread: Any
) -> threading.ExceptHookArgs:
    return threading.ExceptHookArgs((kind, value, None, thread))


def test_a_thread_hook_with_no_exception_or_a_system_exit_records_nothing(
    tmp_path: Path, isolated: list[Any]
) -> None:
    recorder, store = make_recorder()
    crash_trace.install_crash_trace(tmp_path / "logs", recorder)
    thread = threading.Thread(name="saida")

    class Leave(SystemExit):
        pass

    threading.excepthook(_hook_args(ValueError, None, thread))
    threading.excepthook(_hook_args(SystemExit, SystemExit(0), thread))
    threading.excepthook(_hook_args(Leave, Leave(0), thread))

    assert store.events == []


def test_a_thread_hook_without_a_thread_names_it_unknown(
    tmp_path: Path, isolated: list[Any]
) -> None:
    recorder, store = make_recorder()
    crash_trace.install_crash_trace(tmp_path / "logs", recorder)

    threading.excepthook(_hook_args(ValueError, ValueError("x"), None))

    [event] = store.events
    assert event.kind == "thread.failed" and "desconhecida" in event.detail


# --- crash_trace: aviso conhecido do asyncio no Windows ------------------------------------------


def proactor_context(error: object, *, genuine: bool = True) -> dict[str, Any]:
    function = crash_trace._PROACTOR_CONNECTION_LOST
    assert function is not None, "o asyncio mudou: o nome privado deixou de existir"
    callback = types.MethodType(function, object()) if genuine else (lambda: None)
    return {"exception": error, "handle": types.SimpleNamespace(_callback=callback)}


@pytest.mark.parametrize("code", [errno.ECONNRESET, 10054])
def test_a_reset_from_the_proactor_callback_is_benign(code: int) -> None:
    assert crash_trace.is_benign_proactor_reset(proactor_context(ConnectionResetError(code, "x")))


@pytest.mark.parametrize(
    "error",
    [
        ConnectionResetError(errno.EPIPE, "outro erro"),
        ConnectionResetError(),
        ConnectionAbortedError(10053, "abortada"),
        OSError(errno.EIO, "outro tipo de erro"),
        "ConnectionResetError",
        None,
    ],
)
def test_only_the_exact_reset_error_is_benign(error: object) -> None:
    assert not crash_trace.is_benign_proactor_reset(proactor_context(error))


def test_a_reset_from_any_other_callback_is_still_an_error() -> None:
    context = proactor_context(ConnectionResetError(10054, "x"), genuine=False)
    assert not crash_trace.is_benign_proactor_reset(context)


@pytest.mark.parametrize(
    "extra",
    [{}, {"handle": None}, {"handle": object()}, {"handle": types.SimpleNamespace(_callback=None)}],
)
def test_a_reset_with_no_usable_handle_is_still_an_error(extra: dict[str, Any]) -> None:
    assert not crash_trace.is_benign_proactor_reset(
        {"exception": ConnectionResetError(10054, "x"), **extra}
    )


def test_an_empty_context_is_not_benign() -> None:
    assert not crash_trace.is_benign_proactor_reset({})


# --- crash_trace: descrição do contexto do laço --------------------------------------------------


class _Described:
    def __init__(self, size: int) -> None:
        self._size = size

    def __repr__(self) -> str:
        return "t" * self._size


def test_the_task_description_is_cut_only_past_the_limit() -> None:
    limit = crash_trace._TASK_REPR_LIMIT
    at_limit = crash_trace.describe_loop_context({"message": "m", "task": _Described(limit)})
    past_limit = crash_trace.describe_loop_context({"message": "m", "task": _Described(limit + 1)})

    assert at_limit == f"m ({'t' * limit})"
    assert past_limit == f"m ({'t' * limit}...)"


def test_an_empty_context_gets_the_default_message() -> None:
    assert crash_trace.describe_loop_context({}) == "erro no laço de eventos"


def test_a_message_that_is_not_text_is_stringified() -> None:
    assert crash_trace.describe_loop_context({"message": 42}) == "42"


def test_the_future_is_described_when_there_is_no_task() -> None:
    context = {"message": "m", "future": _Described(3)}
    assert crash_trace.describe_loop_context(context) == "m (ttt)"
    assert crash_trace.describe_loop_context({**context, "task": None}) == "m (ttt)"
    assert crash_trace.describe_loop_context({**context, "task": _Described(1)}) == "m (t)"


async def test_the_loop_handler_ignores_a_benign_reset_and_records_the_rest(
    caplog: pytest.LogCaptureFixture,
) -> None:
    recorder, store = make_recorder()
    handler = crash_trace.loop_exception_handler(recorder)
    loop = asyncio.get_running_loop()

    with caplog.at_level(logging.INFO, logger="uniover_agent.crash"):
        handler(loop, proactor_context(ConnectionResetError(10054, "x")))
    assert store.events == []
    assert all(record.levelno < logging.ERROR for record in caplog.records)

    handler(loop, {"message": "texto", "exception": "não é exceção"})
    handler(loop, {"exception": KeyError("x")})
    assert [e.kind for e in store.events] == ["loop.error", "loop.error"]
    assert all("não é exceção" not in e.detail for e in store.events)
    assert "KeyError" in store.events[1].detail


# --- startup_trace: higienização e descrição -----------------------------------------------------


def test_sanitize_of_nothing_is_nothing() -> None:
    assert sanitize("") == ""
    assert sanitize("   \n\t ") == ""


def test_sanitize_collapses_every_kind_of_whitespace_into_one_line() -> None:
    assert sanitize("a\r\nb\t\tc   d") == "a b c d"


def test_an_opaque_sequence_is_redacted_from_24_characters_and_not_before() -> None:
    short, long = "Abcdefghijklmnopqrstuvw", "Abcdefghijklmnopqrstuvwx"
    assert (len(short), len(long)) == (23, 24)
    assert sanitize(short) == short
    assert sanitize(long) != long and "Abcdefghij" not in sanitize(long)


def test_keep_exempts_only_the_exact_field_name() -> None:
    name = "tv_power_off_confirmation_timeout_seconds"
    assert sanitize(name, keep=[name]) == name
    assert sanitize(name + "x", keep=[name]) != name + "x"
    assert sanitize(name, keep=[name[:-1]]) != name
    assert sanitize(name, keep=()) != name


def test_sanitize_with_empty_user_and_computer_names_changes_nothing_else(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("USERNAME", "")
    monkeypatch.setenv("COMPUTERNAME", "")
    assert sanitize("falha ao abrir o cofre") == "falha ao abrir o cofre"


def test_describe_exception_without_a_traceback_is_only_the_type() -> None:
    assert describe_exception(ValueError("segredo")) == "ValueError"


def test_describe_exception_names_the_innermost_raise_and_never_the_message() -> None:
    def inner() -> None:
        raise PermissionError("senha=hunter2")

    def outer() -> None:
        inner()

    try:
        outer()
    except PermissionError as error:
        text = describe_exception(error)
    assert text.startswith("PermissionError em test_crash_startup_trace_edges.py:")
    assert text.endswith("(inner)")
    assert "hunter2" not in text


# --- startup_trace: motivo ----------------------------------------------------------------------


@pytest.mark.parametrize(
    "reason",
    ["", "a" * 33, "Cofre", "co-fre", "a/b", "cofre\n", "..", "cofre.txt", "cofre ", "çofre"],
)
def test_an_invalid_reason_is_refused_without_touching_the_disk(
    tmp_path: Path, reason: str
) -> None:
    assert record_startup_failure(reason, "x", base=tmp_path) is False
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("reason", ["a", "a" * 32, "_", "0_9"])
def test_a_reason_of_one_to_32_valid_characters_is_accepted(tmp_path: Path, reason: str) -> None:
    assert record_startup_failure(reason, "x", base=tmp_path, clock=lambda: 1000.0) is True


def test_reasons_that_share_a_prefix_do_not_block_each_other(tmp_path: Path) -> None:
    assert record_startup_failure("cofre_x", "a", base=tmp_path, clock=lambda: 1000.0)
    assert record_startup_failure("cofre", "b", base=tmp_path, clock=lambda: 1000.0)
    assert not record_startup_failure("cofre", "c", base=tmp_path, clock=lambda: 1000.0)


# --- startup_trace: texto gravado ---------------------------------------------------------------


def queued(base: Path) -> list[Any]:
    return FileDiagnosticStore(base / "runtime").take(100)


def drain(base: Path) -> None:
    store = FileDiagnosticStore(base / "runtime")
    while batch := store.take(100):
        store.confirm(batch)


def test_an_empty_detail_records_just_the_reason(tmp_path: Path) -> None:
    assert record_startup_failure("cofre", "", base=tmp_path, clock=lambda: 1000.0)

    [event] = queued(tmp_path)
    assert event.detail == "cofre:"
    assert (
        (tmp_path / "logs" / LOG_FILE)
        .read_text(encoding="utf-8")
        .endswith("ERROR startup: cofre:\n")
    )


def test_the_recorded_text_is_cut_exactly_at_the_diagnostic_limit(tmp_path: Path) -> None:
    prefix = "cofre: "
    exact = ("wxyz " * 100)[: DETAIL_LIMIT - len(prefix)]
    assert not exact.endswith(" ")
    assert record_startup_failure("cofre", exact, base=tmp_path, clock=lambda: 1000.0)
    assert record_startup_failure("outro", exact + "z", base=tmp_path, clock=lambda: 1000.0)

    cofre, outro = queued(tmp_path)
    assert cofre.detail == prefix + exact
    assert len(cofre.detail) == DETAIL_LIMIT
    assert len(outro.detail) == DETAIL_LIMIT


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


@pytest.mark.xfail(
    strict=True,
    reason="defeito: se a troca do marcador falha, o arquivo .tmp fica para trás (#2084)",
)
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
    log_only("a")
    log_once("cofre", "a")


def test_the_default_base_is_the_installation_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(startup_trace, "installation_base", lambda: tmp_path)

    assert record_startup_failure("cofre", "a", clock=lambda: 1000.0)
    log_only("so log")
    log_once("outro", "uma vez", clock=lambda: 1000.0)

    text = (tmp_path / "logs" / LOG_FILE).read_text(encoding="utf-8")
    assert [line.split("startup: ")[1] for line in text.splitlines()] == [
        "cofre: a",
        "so log",
        "uma vez",
    ]


# --- startup_trace: reserva entre processos -----------------------------------------------------


def write_claim(base: Path, content: str | bytes, *, mtime: float) -> Path:
    runtime = base / "runtime"
    runtime.mkdir(parents=True, exist_ok=True)
    claim = runtime / "startup-failure.cofre.txt.claim"
    if isinstance(content, bytes):
        claim.write_bytes(content)
    else:
        claim.write_text(content, encoding="ascii")
    os.utime(claim, (mtime, mtime))
    return claim


@pytest.mark.parametrize("content", ["", "abc", "-5", "12 34"])
def test_a_claim_without_a_process_number_is_taken_after_exactly_the_unreadable_limit(
    tmp_path: Path, content: str
) -> None:
    claim = write_claim(tmp_path, content, mtime=2000.0)

    at_limit = 2000.0 + CLAIM_UNREADABLE_SECONDS
    assert not record_startup_failure("cofre", "x", base=tmp_path, clock=lambda: at_limit)
    assert claim.exists()
    assert record_startup_failure("cofre", "x", base=tmp_path, clock=lambda: at_limit + 0.001)
    assert not claim.exists()


def test_a_claim_of_a_live_process_holds_up_to_exactly_the_maximum_age(tmp_path: Path) -> None:
    claim = write_claim(tmp_path, str(os.getpid()), mtime=2000.0)

    assert not record_startup_failure(
        "cofre", "x", base=tmp_path, clock=lambda: 2000.0 + CLAIM_MAX_SECONDS
    )
    assert claim.exists()
    assert record_startup_failure(
        "cofre", "x", base=tmp_path, clock=lambda: 2000.0 + CLAIM_MAX_SECONDS + 0.001
    )


def test_a_fresh_claim_of_a_live_process_blocks_even_when_the_clock_is_behind(
    tmp_path: Path,
) -> None:
    write_claim(tmp_path, str(os.getpid()), mtime=5000.0)
    assert not record_startup_failure("cofre", "x", base=tmp_path, clock=lambda: 1000.0)


def test_a_fresh_claim_of_a_process_that_no_longer_exists_is_taken_at_once(
    tmp_path: Path,
) -> None:
    claim = write_claim(tmp_path, "0", mtime=2000.0)

    assert record_startup_failure("cofre", "x", base=tmp_path, clock=lambda: 2000.0)
    assert not claim.exists()


def test_a_claim_that_is_a_folder_blocks_without_raising(tmp_path: Path) -> None:
    claim = tmp_path / "runtime" / "startup-failure.cofre.txt.claim"
    claim.mkdir(parents=True)

    assert record_startup_failure("cofre", "x", base=tmp_path, clock=lambda: 1000.0) is False
    assert claim.is_dir()


def test_an_abandoned_claim_that_cannot_be_removed_blocks_without_raising(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    claim = write_claim(tmp_path, "0", mtime=2000.0)

    def refuse(self: Path, missing_ok: bool = False) -> None:
        raise PermissionError(13, "Access is denied")

    monkeypatch.setattr(Path, "unlink", refuse)

    assert record_startup_failure("cofre", "x", base=tmp_path, clock=lambda: 2000.0) is False
    monkeypatch.undo()
    assert claim.exists() and queued(tmp_path) == []


def test_the_claim_is_released_after_each_attempt(tmp_path: Path) -> None:
    for moment in (1000.0, 1001.0):

        def fixed_clock(at: float = moment) -> float:
            return at

        record_startup_failure("cofre", "x", base=tmp_path, clock=fixed_clock)
        assert list((tmp_path / "runtime").glob("*.claim")) == []


# --- startup_trace: processo vivo ---------------------------------------------------------------


@pytest.mark.parametrize("pid", [0, -1, -(2**31)])
def test_a_non_positive_process_number_is_never_alive(pid: int) -> None:
    assert process_alive(pid) is False


def test_the_current_process_is_alive() -> None:
    assert process_alive(os.getpid()) is True


def test_a_process_that_already_exited_is_not_alive() -> None:
    finished = subprocess.Popen([sys.executable, "-I", "-c", "pass"])
    finished.wait(timeout=60)
    assert process_alive(finished.pid) is False


@pytest.mark.skipif(sys.platform != "win32", reason="o truncamento é da chamada do Windows")
@pytest.mark.xfail(
    strict=True,
    reason="defeito: no Windows um número acima de 32 bits é truncado e vira o de outro processo"
    " (#2084)",
)
def test_a_process_number_beyond_32_bits_is_not_mistaken_for_a_live_one() -> None:
    assert process_alive(2**32 + os.getpid()) is False


# --- startup_trace: só o log e o log com janela ---------------------------------------------------


def test_the_startup_log_rotates_only_past_the_exact_size(tmp_path: Path) -> None:
    logs = tmp_path / "logs"
    logs.mkdir()
    log = logs / LOG_FILE
    log.write_bytes(b"x" * LOG_LIMIT)

    log_only("no limite", base=tmp_path)
    assert not (logs / (LOG_FILE + ".1")).exists()
    assert log.stat().st_size > LOG_LIMIT

    log.write_bytes(b"y" * (LOG_LIMIT + 1))
    log_only("passou", base=tmp_path)
    assert (logs / (LOG_FILE + ".1")).stat().st_size == LOG_LIMIT + 1
    assert log.read_text(encoding="utf-8").endswith("ERROR startup: passou\n")


def test_log_only_leaves_the_queue_and_the_runtime_folder_alone(tmp_path: Path) -> None:
    log_only("só log", base=tmp_path)

    assert (tmp_path / "logs" / LOG_FILE).exists()
    assert not (tmp_path / "runtime").exists()


def test_log_only_sanitizes_an_empty_and_a_secret_detail(tmp_path: Path) -> None:
    log_only("", base=tmp_path)
    log_only("senha=hunter2", base=tmp_path)

    text = (tmp_path / "logs" / LOG_FILE).read_text(encoding="utf-8")
    assert "hunter2" not in text
    assert text.splitlines()[0].endswith("ERROR startup: ")


def test_log_only_with_a_logs_folder_that_is_a_file_does_not_raise(tmp_path: Path) -> None:
    (tmp_path / "logs").write_text("não é pasta", encoding="utf-8")
    log_only("x", base=tmp_path)


def log_lines(base: Path) -> list[str]:
    path = base / "logs" / LOG_FILE
    return path.read_text(encoding="utf-8").splitlines() if path.exists() else []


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


@pytest.mark.xfail(
    strict=True,
    reason="defeito: log_once não valida o motivo (record_startup_failure valida) e monta caminho"
    " (#2084)",
)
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
