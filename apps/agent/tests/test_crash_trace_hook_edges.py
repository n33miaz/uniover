"""Bordas dos ganchos de queda: instalação, repetição, troca de registrador e threads."""

import faulthandler
import logging
import sys
import threading
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from tests.support_crash_startup import make_recorder
from uniover_agent.adapters import crash_trace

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
