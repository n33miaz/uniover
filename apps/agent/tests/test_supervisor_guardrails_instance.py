"""Supervisor `run-agent.ps1`: um único supervisor por instalação."""

import os
import subprocess
import time

import pytest

from .test_supervisor_guardrails import (  # noqa: F401 - registers the `pc` fixture
    FAST,
    POWERSHELL,
    RUNNER,
    Pc,
    heartbeat,
    pc_fixture,
    wait_for,
)

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


def test_a_second_supervisor_of_the_same_installation_exits_and_leaves_the_first_alone(
    pc: Pc,
) -> None:
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    with heartbeat(pc.alive), pc.running():
        assert wait_for(lambda: pc.starts() >= 1, 30)
        second = subprocess.Popen(  # noqa: S603 - Windows PowerShell do sistema; script do repositório
            [str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(RUNNER)],
            env=os.environ
            | FAST
            | {
                "LOCALAPPDATA": str(pc.local),
                "PATH": str(pc.bin) + os.pathsep + os.environ["PATH"],
                "UNIOVER_TEST_AGENTS": str(pc.agents),
                "UNIOVER_TEST_TRAYS": str(pc.trays),
                "APPDATA": str(pc.roaming),
            },
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=0x08000000,
        )
        try:
            assert second.wait(timeout=60) == 43, "o segundo supervisor devia sair com 43"
        finally:
            if second.poll() is None:
                second.kill()
        assert "ja existe um supervisor" in pc.supervisor_log()
        time.sleep(3)
        assert pc.starts() == 1, "o segundo supervisor não pode ter subido outro agente"


def test_a_supervisor_killed_by_force_leaves_the_mutex_to_the_next_one(pc: Pc) -> None:
    # O lançador mata o travado com `taskkill /F`: o mutex fica abandonado e o seguinte o assume.
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    with heartbeat(pc.alive), pc.running():
        assert wait_for(lambda: pc.starts() >= 1, 30)
    with heartbeat(pc.alive), pc.running():
        assert wait_for(lambda: pc.starts() >= 2, 60), pc.supervisor_log()
        assert "ja existe um supervisor" not in pc.supervisor_log()
