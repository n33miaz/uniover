"""Registro do resultado e arranque do agente em `windows_scheduling`.

O `conftest` troca as funções públicas por versões que não
fazem nada; os testes pegam as de verdade na importação do módulo.
"""

import logging
import sys

import pytest

from tests.support_scheduling import LOGGER
from uniover_agent.adapters import windows_scheduling as ws

REAL_KEEP = ws.keep_agent_responsive


# ---- `_log_result` -----------------------------------------------------------------------------


def test_a_clean_result_logs_only_an_info_line(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.INFO, logger=LOGGER):
        ws._log_result("do agente", ws.PriorityResult((), ()))
    assert [(r.levelno, r.getMessage()) for r in caplog.records] == [
        (logging.INFO, "prioridade do agente: já estava no normal")
    ]


def test_a_result_with_failures_logs_one_warning_listing_all_of_them(
    caplog: pytest.LogCaptureFixture,
) -> None:
    result = ws.PriorityResult(("CPU ociosa -> normal",), ("memória (erro 5)", "E/S (erro 6)"))
    with caplog.at_level(logging.INFO, logger=LOGGER):
        ws._log_result("do agente", result)
    levels = [r.levelno for r in caplog.records]
    assert levels == [logging.INFO, logging.WARNING]
    assert "memória (erro 5), E/S (erro 6)" in caplog.records[1].getMessage()


# ---- `keep_agent_responsive` -------------------------------------------------------------------


def _keep_setup(
    monkeypatch: pytest.MonkeyPatch,
    table: dict[int, tuple[int, str]],
    results: dict[int | None, ws.PriorityResult | None],
) -> list[tuple[int | None, int | None]]:
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(ws, "process_table", lambda: table)
    monkeypatch.setattr("os.getpid", lambda: 1)
    seen: list[tuple[int | None, int | None]] = []

    def fake_restore(
        pid: int | None = None, created: int | None = None
    ) -> ws.PriorityResult | None:
        seen.append((pid, created))
        return results.get(pid)

    monkeypatch.setattr(ws, "restore_normal_priority", fake_restore)
    monkeypatch.delenv("UNIOVER_LAUNCHER_PROCESS", raising=False)
    monkeypatch.delenv("UNIOVER_SUPERVISOR_PROCESS", raising=False)
    return seen


def test_outside_windows_the_agent_start_touches_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    seen = _keep_setup(monkeypatch, {}, {})
    monkeypatch.setattr(sys, "platform", "linux")

    def forbidden() -> dict[int, tuple[int, str]]:
        raise AssertionError("a tabela de processos não deve ser lida fora do Windows")

    monkeypatch.setattr(ws, "process_table", forbidden)
    REAL_KEEP()
    assert seen == []


def test_the_launcher_and_the_supervisor_are_both_raised_nearest_first(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    table = {
        1: (2, "python.exe"),
        2: (3, "powershell.exe"),
        3: (4, "powershell.exe"),
        4: (0, "wscript.exe"),
    }
    ok = ws.PriorityResult(("CPU abaixo do normal -> normal",), ())
    seen = _keep_setup(monkeypatch, table, {None: ok, 2: ok, 3: ok})
    monkeypatch.setenv("UNIOVER_SUPERVISOR_PROCESS", "2:20")
    monkeypatch.setenv("UNIOVER_LAUNCHER_PROCESS", "3:30")
    with caplog.at_level(logging.INFO, logger=LOGGER):
        REAL_KEEP()
    assert seen == [(None, None), (2, 20), (3, 30)]
    assert "(pid 2)" in caplog.text
    assert "(pid 3)" in caplog.text


def test_a_declared_pid_that_is_not_an_ancestor_is_never_touched(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Declarado no ambiente, mas fora da cadeia de pais (herdou a variável de outro lugar).
    table = {1: (2, "python.exe"), 2: (0, "explorer.exe"), 99: (0, "powershell.exe")}
    seen = _keep_setup(monkeypatch, table, {})
    monkeypatch.setenv("UNIOVER_SUPERVISOR_PROCESS", "99:5")
    REAL_KEEP()
    assert seen == [(None, None)]


def test_a_declared_ancestor_that_is_not_powershell_is_never_touched(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    table = {1: (2, "python.exe"), 2: (0, "bash.exe")}
    seen = _keep_setup(monkeypatch, table, {})
    monkeypatch.setenv("UNIOVER_SUPERVISOR_PROCESS", "2:5")
    REAL_KEEP()
    assert seen == [(None, None)]


def test_an_ancestor_whose_creation_time_does_not_match_is_not_logged(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    table = {1: (2, "python.exe"), 2: (0, "powershell.exe")}
    seen = _keep_setup(monkeypatch, table, {None: None, 2: None})
    monkeypatch.setenv("UNIOVER_SUPERVISOR_PROCESS", "2:5")
    with caplog.at_level(logging.INFO, logger=LOGGER):
        REAL_KEEP()
    assert seen == [(None, None), (2, 5)]
    assert caplog.records == []


def test_with_an_empty_process_table_only_the_agent_is_handled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen = _keep_setup(monkeypatch, {}, {})
    monkeypatch.setenv("UNIOVER_SUPERVISOR_PROCESS", "2:5")
    REAL_KEEP()
    assert seen == [(None, None)]


def test_the_agent_own_result_is_logged_even_when_nothing_changed(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    _keep_setup(monkeypatch, {}, {None: ws.PriorityResult((), ())})
    with caplog.at_level(logging.INFO, logger=LOGGER):
        REAL_KEEP()
    assert "prioridade do agente: já estava no normal" in caplog.text
