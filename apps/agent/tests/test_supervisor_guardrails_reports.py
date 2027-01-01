"""Supervisor `run-agent.ps1`: o log, os diagnósticos e os sinais ao agente."""

from pathlib import Path

import pytest

from .support import read_text_retrying
from .test_supervisor_guardrails import (  # noqa: F401 - registers the `pc` fixture
    POWERSHELL,
    Pc,
    heartbeat,
    pc_fixture,
    wait_for,
)

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


def test_the_exit_code_of_the_agent_is_logged_and_reported(pc: Pc) -> None:
    pc.uv(["ping -n 2 127.0.0.1 > nul", "exit /b 9"])
    with pc.running():
        assert wait_for(lambda: "codigo 9" in pc.supervisor_log(), 40)
        assert wait_for(lambda: any(i["kind"] == "process.exited" for i in pc.diagnostics()), 5)
        item = next(i for i in pc.diagnostics() if i["kind"] == "process.exited")
        assert "codigo 9" in item["detail"]


def test_a_failed_sync_writes_why_in_the_supervisor_log(pc: Pc) -> None:
    pc.uv(
        ["exit /b 0"],
        sync_lines=["echo erro de teste: disco cheio 1>&2", "exit /b 1"],
    )
    with pc.running():
        assert wait_for(lambda: "uv sync falhou" in pc.supervisor_log(), 40)
        text = pc.supervisor_log()
        assert "disco cheio" in text
        assert "codigo 1" in text
    assert pc.starts() == 0  # sem ambiente nao ha agente


def test_the_supervisor_signals_it_is_alive_and_starts_the_agent_with_a_supervised_marker(
    pc: Pc,
) -> None:
    pc.uv(
        [
            'echo %UNIOVER_SUPERVISED% > "%UNIOVER_TEST_AGENTS%.env.tmp"',
            'move /y "%UNIOVER_TEST_AGENTS%.env.tmp" "%UNIOVER_TEST_AGENTS%.env" > nul',
            "ping -n 300 127.0.0.1 > nul",
        ]
    )
    with pc.running():
        assert wait_for((pc.runtime / "supervisor-alive").exists, 30)
        assert wait_for(lambda: pc.starts() >= 1, 30)
        marker = Path(str(pc.agents) + ".env")
        assert wait_for(marker.exists, 10)
        assert read_text_retrying(marker, encoding="ascii").strip() == "1"


def test_an_update_that_fails_is_reported_as_an_error_diagnostic(pc: Pc) -> None:
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"], update_lines=["exit /b 9"])
    with heartbeat(pc.alive), pc.running():
        assert wait_for(lambda: any(i["kind"] == "update.failed" for i in pc.diagnostics()), 30), (
            pc.supervisor_log()
        )
        item = next(i for i in pc.diagnostics() if i["kind"] == "update.failed")
        assert (item["severity"], item["component"]) == ("error", "supervisor")
        assert "codigo 9" in item["detail"]
        assert item["detail"].isascii()


def test_a_sync_that_fails_twice_is_reported_as_an_error_diagnostic(pc: Pc) -> None:
    pc.uv(["exit /b 0"], sync_lines=["exit /b 1"])
    with pc.running():
        assert wait_for(
            lambda: any(i["kind"] == "update.sync_failed" for i in pc.diagnostics()), 40
        )
        item = next(i for i in pc.diagnostics() if i["kind"] == "update.sync_failed")
        assert item["severity"] == "error"
