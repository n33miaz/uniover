"""Supervisor `run-agent.ps1`: diagnósticos, log e processos filhos, no PowerShell de verdade."""

import json
import re

import pytest

from .support_run_agent import WINDOWS_ONLY, Pc, fake_uv
from .support_run_agent import pc as pc  # noqa: PLC0414 - fixture
from .test_supervisor_guardrails import wait_for

pytestmark = WINDOWS_ONLY


def test_the_same_warning_is_not_written_twice_within_ten_minutes(pc: Pc) -> None:
    body = """
Add-Diagnostic 'process.exited' 'warn' 'o agente terminou sozinho (codigo 7)'
Add-Diagnostic 'process.exited' 'warn' 'o agente terminou sozinho (codigo 7)'
Add-Diagnostic 'process.exited' 'warn' 'o agente terminou sozinho (codigo 8)'
Add-Diagnostic 'update.confirmed' 'info' 'o agente terminou sozinho (codigo 7)'
"""
    done = pc.run(body)
    assert done.returncode == 0, done.stderr
    lines = (pc.runtime / "diagnostics.jsonl").read_text(encoding="utf-8").splitlines()
    entries = [json.loads(line) for line in lines]
    assert [(e["kind"], e["detail"][-9:]) for e in entries] == [
        ("process.exited", "codigo 7)"),
        ("process.exited", "codigo 8)"),
        ("update.confirmed", "codigo 7)"),
    ]
    first = entries[0]
    assert set(first) == {"id", "at", "kind", "severity", "component", "detail"}
    assert first["component"] == "supervisor"
    assert str(first["at"]).endswith("Z") and len(str(first["at"])) == len(
        "2026-10-24T19:00:00.000Z"
    )
    assert len({e["id"] for e in entries}) == 3


def test_a_long_diagnostic_detail_is_cut_to_fit_the_contract(pc: Pc) -> None:
    done = pc.run("Add-Diagnostic 'process.exited' 'warn' ('x' * 900)")
    assert done.returncode == 0, done.stderr
    (line,) = (pc.runtime / "diagnostics.jsonl").read_text(encoding="utf-8").splitlines()
    assert len(json.loads(line)["detail"]) <= 300


def test_the_supervisor_log_lines_have_the_agent_log_format_and_rotate_when_big(pc: Pc) -> None:
    done = pc.run("Write-SupLog 'WARNING' 'primeira'")
    assert done.returncode == 0, done.stderr
    log = pc.base / "logs" / "supervisor.log"
    assert re.fullmatch(
        r"\d{4}-\d\d-\d\d \d\d:\d\d:\d\d WARNING supervisor: primeira\r?\n", log.read_text("utf-8")
    )
    log.write_bytes(b"x" * 600_000)
    done = pc.run("Write-SupLog 'INFO' 'depois do rodizio'")
    assert done.returncode == 0, done.stderr
    assert "depois do rodizio" in log.read_text("utf-8")
    assert (pc.base / "logs" / "supervisor.log.1").stat().st_size == 600_000


def test_the_tail_of_a_failure_output_is_short_and_on_one_line(pc: Pc) -> None:
    done = pc.run('Get-Tail ((1..10 | ForEach-Object { "linha $_" }) -join "`r`n")')
    assert done.returncode == 0, done.stderr
    assert done.stdout.strip() == "linha 8 | linha 9 | linha 10"


def test_a_clock_jump_during_a_child_does_not_make_the_deadline_expire(pc: Pc) -> None:
    # O PC dormiu (o relógio saltou 100 s) no meio do filho: ao acordar o prazo já pareceria vencido
    # e o filho (um `uv sync`, por exemplo) seria morto. O salto é descontado do prazo.
    uv = fake_uv(pc, "ping -n 4 127.0.0.1 > nul", "exit /b 0")
    done = pc.run(
        "$env:UNIOVER_SUPERVISOR_TEST_CLOCK_JUMP = '1:100'\n"
        f"$r = Invoke-Bounded '{uv}' '' 15\n"
        "'timedout=' + $r.TimedOut + ' code=' + $r.ExitCode\n"
    )
    assert done.returncode == 0, done.stderr
    assert done.stdout.split()[-2:] == ["timedout=False", "code=0"]


def test_a_child_that_really_runs_past_the_deadline_is_still_killed_after_a_jump(pc: Pc) -> None:
    uv = fake_uv(pc, "ping -n 60 127.0.0.1 > nul", "exit /b 0")
    done = pc.run(
        "$env:UNIOVER_SUPERVISOR_TEST_CLOCK_JUMP = '1:100'\n"
        f"$r = Invoke-Bounded '{uv}' '' 6\n"
        "'timedout=' + $r.TimedOut\n"
    )
    assert done.returncode == 0, done.stderr
    assert done.stdout.split()[-1] == "timedout=True"


@pytest.mark.parametrize("no_job", ["0", "1"])
def test_a_child_that_ends_in_time_leaves_what_it_started_running(pc: Pc, no_job: str) -> None:
    # Só o prazo vencido (ou a morte do supervisor) encerra o que o filho abriu; o fim normal não. O
    # mesmo vale quando a compilação das funções do Windows falha e não há job.
    flag = pc.base / "lasting"
    uv = fake_uv(pc, f'start "" /b cmd /c "ping -n 4 127.0.0.1 > nul & echo x>{flag}"', "exit /b 7")
    done = pc.run(
        f"$env:UNIOVER_SUPERVISOR_TEST_NO_ATOMIC_MOVE = '{no_job}'\n"
        f"$r = Invoke-Bounded '{uv}' '' 30\n"
        f"'early=' + (Test-Path -LiteralPath '{flag}') + ' code=' + $r.ExitCode\n"
    )
    assert done.returncode == 0, done.stderr
    assert done.stdout.split()[-2:] == ["early=False", "code=7"]
    assert wait_for(flag.exists, 30), "o fim normal do filho encerrou o que ele deixou rodando"
