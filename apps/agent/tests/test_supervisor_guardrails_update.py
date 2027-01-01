"""Supervisor `run-agent.ps1`: a ordem entre sync e update, e quando o update não roda."""

import time
from pathlib import Path

import pytest

from .test_supervisor_guardrails import (  # noqa: F401 - registers the `pc` fixture
    POWERSHELL,
    Pc,
    heartbeat,
    pc_fixture,
    wait_for,
)

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


def test_after_an_update_timeout_the_first_lap_starts_the_agent_without_repeating_it(
    pc: Pc, tmp_path: Path
) -> None:
    updates = tmp_path / "updates.txt"
    pc.uv(
        ["ping -n 300 127.0.0.1 > nul", "exit /b 0"],
        update_lines=['echo x>>"%UNIOVER_TEST_UPDATES%"', "exit /b 0"],
    )
    (pc.runtime / "update-timed-out").write_text("2026-11-05T12:00:00.000Z", encoding="ascii")
    with heartbeat(pc.alive), pc.running(UNIOVER_TEST_UPDATES=str(updates)):
        assert wait_for(lambda: pc.starts() >= 1, 40), pc.supervisor_log()
        time.sleep(3)
        assert not updates.exists(), "a primeira volta repetiu o update que tinha estourado"
        assert not (pc.runtime / "update-timed-out").exists()
        assert "sem repeti-lo" in pc.supervisor_log()


def test_without_a_timed_out_mark_the_first_lap_checks_for_an_update(
    pc: Pc, tmp_path: Path
) -> None:
    updates = tmp_path / "updates.txt"
    pc.uv(
        ["ping -n 300 127.0.0.1 > nul", "exit /b 0"],
        update_lines=['echo x>>"%UNIOVER_TEST_UPDATES%"', "exit /b 0"],
    )
    with heartbeat(pc.alive), pc.running(UNIOVER_TEST_UPDATES=str(updates)):
        assert wait_for(updates.exists, 40), pc.supervisor_log()


def test_the_update_uses_no_sync_after_a_real_sync_and_update_now_forces_it(
    pc: Pc, tmp_path: Path
) -> None:
    seen = tmp_path / "update-env.txt"
    venv_python = pc.runtime / "venv" / "Scripts" / "python.exe"
    venv_python.parent.mkdir(parents=True)
    venv_python.write_text("", encoding="ascii")
    pc.uv(
        ["ping -n 300 127.0.0.1 > nul", "exit /b 0"],
        update_lines=[
            'echo [%UV_NO_SYNC%][%UNIOVER_UPDATE_FORCE%]>>"%UNIOVER_TEST_UPDATES%"',
            "exit /b 0",
        ],
    )
    with heartbeat(pc.alive), pc.running(UNIOVER_TEST_UPDATES=str(seen)):
        assert wait_for(seen.exists, 40), pc.supervisor_log()
        assert wait_for(lambda: pc.starts() >= 1, 40)
        (pc.runtime / "update-now").write_text("", encoding="ascii")
        assert wait_for(lambda: len(seen.read_text("ascii").split()) >= 2, 60), pc.supervisor_log()
    lines = seen.read_text("ascii").split()
    # O sync da primeira volta vem ANTES do update: já nela o `self-update` roda com UV_NO_SYNC,
    # sem forçar nada; o pedido do dono (`update-now`) passa a ordem de ignorar o adiamento.
    assert lines[0] == "[1][]"
    assert lines[1] == "[1][1]"


def test_a_lap_whose_environment_was_only_kept_runs_no_update_at_all(
    pc: Pc, tmp_path: Path
) -> None:
    # Volta 1: sync de verdade (o update roda com UV_NO_SYNC). Volta 2: o sync estoura o prazo e o
    # ambiente existente é só mantido: o update NÃO roda (sem UV_NO_SYNC nem sync implícito).
    seen = tmp_path / "update-env.txt"
    flag = tmp_path / "sync-flag.txt"
    python = pc.runtime / "venv" / "Scripts" / "python.exe"
    python.parent.mkdir(parents=True)
    python.write_text("", encoding="ascii")
    pc.uv(
        ["ping -n 3 127.0.0.1 > nul", "exit /b 0"],
        sync_lines=[
            'if exist "%UNIOVER_TEST_FLAG%" ping -n 60 127.0.0.1 > nul',
            'echo x>"%UNIOVER_TEST_FLAG%"',
            "exit /b 0",
        ],
        update_lines=['echo [%UV_NO_SYNC%]>>"%UNIOVER_TEST_UPDATES%"', "exit /b 0"],
    )
    with pc.running(
        UNIOVER_TEST_UPDATES=str(seen),
        UNIOVER_TEST_FLAG=str(flag),
        UNIOVER_SUPERVISOR_SYNC_TIMEOUT_SECONDS="2",
    ):
        assert wait_for(lambda: "o agente terminou" in pc.supervisor_log(), 60), pc.supervisor_log()
        # Só agora (a volta 1 acabou) o dono pede o update da volta 2.
        (pc.runtime / "update-now").write_text("", encoding="ascii")
        assert wait_for(lambda: pc.starts() >= 2, 90), pc.supervisor_log()
        time.sleep(4)
        # O pedido do dono continua lá, para quando o ambiente estiver sincronizado.
        assert (pc.runtime / "update-now").exists()
    assert seen.read_text("ascii").split() == ["[1]"], "a volta de ambiente mantido rodou um update"


def test_a_kept_environment_on_the_first_lap_starts_the_agent_before_any_update(
    pc: Pc, tmp_path: Path
) -> None:
    order = tmp_path / "order.txt"
    python = pc.runtime / "venv" / "Scripts" / "python.exe"
    python.parent.mkdir(parents=True)
    python.write_text("", encoding="ascii")
    pc.uv(
        ['echo agent>>"%UNIOVER_TEST_ORDER%"', "ping -n 300 127.0.0.1 > nul", "exit /b 0"],
        sync_lines=["ping -n 60 127.0.0.1 > nul", "exit /b 0"],
        update_lines=['echo update>>"%UNIOVER_TEST_ORDER%"', "exit /b 0"],
    )
    with (
        heartbeat(pc.alive),
        pc.running(UNIOVER_TEST_ORDER=str(order), UNIOVER_SUPERVISOR_SYNC_TIMEOUT_SECONDS="2"),
    ):
        assert wait_for(order.exists, 60), pc.supervisor_log()
        time.sleep(6)
        assert "apenas mantido" in pc.supervisor_log()
    assert order.read_text("ascii").split() == ["agent"], "o update rodou antes (ou sem) o agente"


def test_repeated_quick_crashes_on_a_kept_environment_leave_one_clear_diagnostic(pc: Pc) -> None:
    python = pc.runtime / "venv" / "Scripts" / "python.exe"
    python.parent.mkdir(parents=True)
    python.write_text("", encoding="ascii")
    pc.uv(["exit /b 1"], sync_lines=["ping -n 60 127.0.0.1 > nul", "exit /b 0"])
    with pc.running(UNIOVER_SUPERVISOR_SYNC_TIMEOUT_SECONDS="2"):
        assert wait_for(
            lambda: any(i["kind"] == "agent.env_unusable" for i in pc.diagnostics()), 120
        ), pc.supervisor_log()
    kinds = [i["kind"] for i in pc.diagnostics()]
    assert kinds.count("agent.env_unusable") == 1
    # A primeira queda ainda é uma queda comum; dali em diante não há um `process.exited` por volta.
    assert kinds.count("process.exited") <= 1


def test_the_agent_and_the_tray_start_without_an_implicit_sync_after_a_good_sync(
    pc: Pc, tmp_path: Path
) -> None:
    # `uv run` sem UV_NO_SYNC faria um sync implícito (sem prazo nem --frozen): o `uv` falso o
    # simula.
    agent_env = tmp_path / "agent-env.txt"
    tray_env = tmp_path / "tray-env.txt"
    note = 'if "%UV_NO_SYNC%"=="1" (echo nosync>>"{f}") else (echo implicit-sync>>"{f}")'
    pc.uv(
        [note.format(f="%UNIOVER_TEST_AGENT_ENV%"), "ping -n 300 127.0.0.1 > nul", "exit /b 0"],
        tray_lines=[note.format(f="%UNIOVER_TEST_TRAY_ENV%"), "ping -n 300 127.0.0.1 > nul"],
    )
    with (
        heartbeat(pc.alive),
        pc.running(UNIOVER_TEST_AGENT_ENV=str(agent_env), UNIOVER_TEST_TRAY_ENV=str(tray_env)),
    ):
        assert wait_for(agent_env.exists, 40), pc.supervisor_log()
        assert wait_for(tray_env.exists, 40), pc.supervisor_log()
    assert agent_env.read_text("ascii").split() == ["nosync"]
    assert tray_env.read_text("ascii").split() == ["nosync"]


def test_the_first_lap_syncs_before_it_updates(pc: Pc, tmp_path: Path) -> None:
    order = tmp_path / "order.txt"
    pc.uv(
        ["ping -n 300 127.0.0.1 > nul", "exit /b 0"],
        sync_lines=['echo sync>>"%UNIOVER_TEST_ORDER%"', "exit /b 0"],
        update_lines=['echo update>>"%UNIOVER_TEST_ORDER%"', "exit /b 0"],
    )
    with heartbeat(pc.alive), pc.running(UNIOVER_TEST_ORDER=str(order)):
        assert wait_for(lambda: order.exists() and "update" in order.read_text("ascii"), 40), (
            pc.supervisor_log()
        )
    assert order.read_text("ascii").split()[:2] == ["sync", "update"]
