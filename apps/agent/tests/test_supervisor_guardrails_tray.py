"""Supervisor `run-agent.ps1`: o ícone da bandeja ("Sair" só o fecha, sem laço)."""

import os
import time
from datetime import UTC, datetime

import pytest

from .test_supervisor_guardrails import (  # noqa: F401 - registers the `pc` fixture
    POWERSHELL,
    Pc,
    heartbeat,
    pc_fixture,
    wait_for,
)

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


def test_the_tray_opens_with_the_agent_when_nobody_closed_it(pc: Pc) -> None:
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    with pc.running():
        assert wait_for(lambda: pc.tray_starts() >= 1, 90), pc.supervisor_log()
        assert wait_for(lambda: pc.starts() >= 1, 90)


def test_a_closed_tray_is_not_reopened_but_the_agent_keeps_running(pc: Pc) -> None:
    """O sinal que o "Sair" deixa: o supervisor segue vigiando o agente e nao abre o icone."""
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    (pc.runtime / "tray-closed").write_text("", encoding="ascii")
    with heartbeat(pc.alive), pc.running():
        assert wait_for(lambda: pc.starts() >= 1, 90), pc.supervisor_log()
        time.sleep(4)
        assert pc.tray_starts() == 0
        assert pc.starts() == 1
        assert (pc.runtime / "tray-closed").exists()


def test_the_tray_comes_back_a_few_seconds_after_the_shortcut_clears_the_signal(pc: Pc) -> None:
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    flag = pc.runtime / "tray-closed"
    flag.write_text("", encoding="ascii")
    with heartbeat(pc.alive), pc.running():
        assert wait_for(lambda: pc.starts() >= 1, 90)
        assert pc.tray_starts() == 0
        flag.unlink()  # o que o atalho "uniover" faz
        assert wait_for(lambda: pc.tray_starts() == 1, 10), pc.supervisor_log()
        assert pc.starts() == 1  # o agente nem piscou


def test_a_signal_left_before_this_logon_is_stale_and_the_tray_returns(pc: Pc) -> None:
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    flag = pc.runtime / "tray-closed"
    flag.write_text("", encoding="ascii")
    yesterday = time.time() - 24 * 3600
    os.utime(flag, (yesterday, yesterday))
    # O logon foi há uma hora e o sinal é de ontem (relativo a agora: não depende da hora do dia).
    logon = datetime.fromtimestamp(time.time() - 3600, UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    with pc.running(UNIOVER_SUPERVISOR_LOGON_AT=logon):
        assert wait_for(lambda: pc.tray_starts() >= 1, 90), pc.supervisor_log()
        assert not flag.exists()


def test_a_signal_left_after_this_logon_is_kept(pc: Pc) -> None:
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    (pc.runtime / "tray-closed").write_text("", encoding="ascii")
    with heartbeat(pc.alive), pc.running(UNIOVER_SUPERVISOR_LOGON_AT="2020-01-01T00:00:00Z"):
        assert wait_for(lambda: pc.starts() >= 1, 90)
        time.sleep(3)
        assert pc.tray_starts() == 0


def test_startup_shortcut_can_request_the_tray_after_the_supervisor_starts(pc: Pc) -> None:
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    request = pc.runtime / "tray-start-request"
    request.unlink()
    with heartbeat(pc.alive), pc.running():
        assert wait_for(lambda: pc.starts() == 1, 30), pc.supervisor_log()
        time.sleep(2)
        assert pc.tray_starts() == 0
        request.write_text("", encoding="ascii")
        assert wait_for(lambda: pc.tray_starts() == 1, 10), pc.supervisor_log()


def test_previous_logons_tray_request_does_not_open_the_icon(pc: Pc) -> None:
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    request = pc.runtime / "tray-start-request"
    yesterday = time.time() - 24 * 3600
    os.utime(request, (yesterday, yesterday))
    with heartbeat(pc.alive), pc.running():
        assert wait_for(lambda: pc.starts() == 1, 30), pc.supervisor_log()
        time.sleep(2)
        assert pc.tray_starts() == 0


def test_a_tray_that_crashes_on_open_is_backed_off_and_reported(pc: Pc) -> None:
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"], tray_lines=["exit /b 3"])
    with heartbeat(pc.alive), pc.running():
        assert wait_for(lambda: any(i["kind"] == "tray.exited" for i in pc.diagnostics()), 30)
        item = next(i for i in pc.diagnostics() if i["kind"] == "tray.exited")
        assert (item["severity"], item["component"]) == ("error", "supervisor")
        assert "codigo 3" in item["detail"]
        time.sleep(4)
        # Sem a espera crescente seriam dezenas de aberturas em poucos segundos.
        assert pc.tray_starts() <= 2
        assert pc.starts() == 1
