# ruff: noqa: E501 - scripts de PowerShell em texto
"""Supervisor `run-agent.ps1`: atualização, prova da versão nova e próxima checagem, no PowerShell de verdade."""

import json
import os
import subprocess
from pathlib import Path

import pytest

from uniover_agent.adapters.update_status import STATUS_FILE, FileUpdateStatus

from .support_run_agent import BAD, OLD, WINDOWS_ONLY, Pc, fake_uv
from .support_run_agent import pc as pc  # noqa: PLC0414 - fixture
from .test_supervisor_guardrails import wait_for

pytestmark = WINDOWS_ONLY


def test_an_update_process_that_crashes_is_reported_as_a_failure_with_its_code(pc: Pc) -> None:
    pc.version(pc.source, OLD)
    uv = fake_uv(pc, "exit /b 3")
    done = pc.run(f"Invoke-Update '{uv}'")
    assert done.returncode == 0, done.stderr
    assert done.stdout.split() == ["False"]
    state = pc.state()
    assert state["outcome"] == "failed" and "codigo 3" in str(state["reason"])
    assert FileUpdateStatus(pc.runtime / STATUS_FILE, pc.source).read().outcome == "failed"


def test_an_update_that_installs_a_new_version_returns_true_and_keeps_the_agents_result(
    pc: Pc,
) -> None:
    pc.version(pc.source, OLD)
    # Faz o que o `self-update` faz no fim: troca o `.version` e deixa o resultado.
    prepared = pc.base / "resultado.json"
    prepared.write_text(json.dumps({"outcome": "updated", "latestSha": BAD}), encoding="ascii")
    uv = fake_uv(
        pc,
        f'echo {BAD}> "{pc.source / ".version"}"',
        f'copy /y "{prepared}" "{pc.runtime / STATUS_FILE}" > nul',
        "exit /b 0",
    )
    done = pc.run(f"Invoke-Update '{uv}'")
    assert done.returncode == 0, done.stderr
    assert done.stdout.split() == ["True"]
    assert (pc.runtime / "update-trial.txt").read_text(encoding="ascii") == f"{BAD}|0"
    assert pc.state()["outcome"] == "updated"


def test_an_update_does_not_replace_the_result_while_the_new_version_is_in_trial(pc: Pc) -> None:
    pc.version(pc.source, BAD)
    (pc.runtime / "update-trial.txt").write_text(BAD + "|0", encoding="ascii")
    pc.run("Set-UpdateState @{ outcome = 'updated'; latestSha = '" + BAD + "' } | Out-Null")
    uv = fake_uv(pc, "exit /b 3")
    done = pc.run(f"Invoke-Update '{uv}'")
    assert done.returncode == 0, done.stderr
    assert done.stdout.split() == ["False"]
    assert pc.state()["outcome"] == "updated"


def test_scheduling_the_next_check_writes_it_down_and_still_returns_one_date(pc: Pc) -> None:
    done = pc.run("$when = Schedule-NextUpdate; $when.GetType().Name")
    assert done.returncode == 0, done.stderr
    assert done.stdout.split() == ["DateTime"]
    next_check = str(pc.state()["nextCheckAt"])
    assert next_check.endswith("Z") and len(next_check) == len("2026-10-24T19:00:00.000Z")


def test_scheduling_the_next_check_during_read_contention_keeps_the_update_outcome(
    pc: Pc,
) -> None:
    # Logo após o prazo da atualização, o supervisor lê o desfecho e grava `nextCheckAt`. Se outro
    # processo (antivírus, leitor) segurar `update-status.json` por um instante sem compartilhar a
    # leitura, o supervisor não pode zerar o estado anterior e apagar `outcome` e `reason`.
    done = pc.run(
        r"""
Set-UpdateState @{ outcome = 'failed'; checkedAt = '2026-12-05T12:00:00.000Z'; reason = 'a atualizacao passou do prazo e foi interrompida' } | Out-Null
$path = Join-Path $runtime 'update-status.json'
$script:heldStatus = [System.IO.File]::Open($path, 'Open', 'Read', 'None')
function Start-Sleep([int]$Milliseconds) {
    if ($null -ne $script:heldStatus) {
        $script:heldStatus.Dispose()
        $script:heldStatus = $null
    }
}
$outcome = Get-UpdateOutcome
$script:heldStatus = [System.IO.File]::Open($path, 'Open', 'Read', 'None')
$when = Schedule-NextUpdate ($(if ($outcome -eq 'failed') { 1 } else { 0 }))
[int](($when - (Get-Date)).TotalMinutes)
"""
    )
    assert done.returncode == 0, done.stderr
    state = pc.state()
    assert state["outcome"] == "failed"
    assert "passou do prazo" in str(state["reason"])
    assert "nextCheckAt" in state
    assert 2 <= int(done.stdout.split()[-1]) <= 5


@pytest.mark.parametrize(
    ("failures", "minutes"), [(1, 3), (2, 6), (3, 12), (4, 24), (5, 30), (9, 30)]
)
def test_a_failed_update_is_tried_again_with_a_bounded_growing_wait(
    pc: Pc, failures: int, minutes: int
) -> None:
    done = pc.run(
        f"$when = Schedule-NextUpdate {failures}; [int](($when - (Get-Date)).TotalMinutes)"
    )
    assert done.returncode == 0, done.stderr
    # Até 2 minutos de jitter para uma frota de PCs não bater junta na porta do GitHub.
    assert minutes - 1 <= int(done.stdout.split()[0]) <= minutes + 2


def test_without_failures_the_next_check_happens_within_twelve_minutes(pc: Pc) -> None:
    done = pc.run("$when = Schedule-NextUpdate 0; [int](($when - (Get-Date)).TotalMinutes)")
    assert done.returncode == 0, done.stderr
    assert 9 <= int(done.stdout.split()[0]) <= 12


def test_confirming_the_trial_removes_it_and_reports_it_only_for_the_running_version(
    pc: Pc,
) -> None:
    pc.version(pc.source, BAD)
    trial = pc.runtime / "update-trial.txt"
    trial.write_text(OLD + "|1", encoding="ascii")  # prova de OUTRA versão: não vale
    assert pc.run("Confirm-Trial").returncode == 0
    assert trial.exists()
    trial.write_text(BAD + "|1", encoding="ascii")
    pc.run("Set-UpdateState @{ outcome = 'updating'; latestSha = '" + BAD + "' } | Out-Null")
    done = pc.run("Confirm-Trial")
    assert done.returncode == 0, done.stderr
    assert not trial.exists()
    assert pc.state()["outcome"] == "updated"
    kinds = [
        json.loads(line)["kind"]
        for line in (pc.runtime / "diagnostics.jsonl").read_text(encoding="utf-8").splitlines()
    ]
    assert kinds == ["update.confirmed"]


def test_a_new_version_whose_trial_cannot_be_written_is_rolled_back_at_once(pc: Pc) -> None:
    pc.version(pc.source, OLD)
    pc.version(pc.previous, OLD)
    # O destino da prova é uma pasta: gravar o arquivo falha, como num disco cheio.
    (pc.runtime / "update-trial.txt").mkdir()
    uv = fake_uv(pc, f'echo {BAD}> "{pc.source / ".version"}"', "exit /b 0")
    done = pc.run(f"Invoke-Update '{uv}'")
    assert done.returncode == 0, done.stderr
    assert done.stdout.split()[-1] == "True"
    # A versão nova nunca fica no ar sem prova: voltou para a anterior. Sem bloqueio: a falha foi
    # do PC (disco, antivírus), não da versão, que volta a ser tentada na próxima checagem.
    assert (pc.source / ".version").read_text(encoding="ascii").strip() == OLD
    blocked = pc.runtime / ".blocked-versions"
    assert not blocked.exists() or BAD not in blocked.read_text(encoding="ascii")
    assert pc.state()["outcome"] == "rolled_back"
    assert not pc.state().get("blockedSha")


def test_a_trial_the_python_side_already_wrote_is_not_overwritten(pc: Pc) -> None:
    pc.version(pc.source, OLD)
    marker = pc.runtime / "update-trial.txt"
    uv = fake_uv(
        pc,
        f'echo {BAD}> "{pc.source / ".version"}"',
        f'echo {BAD}^|0> "{marker}"',
        "exit /b 0",
    )
    done = pc.run(f"Invoke-Update '{uv}'")
    assert done.returncode == 0, done.stderr
    assert done.stdout.split()[-1] == "True"
    assert marker.read_text(encoding="ascii").strip() == f"{BAD}|0"


def test_an_update_that_times_out_and_loses_the_app_folder_takes_the_agent_down_with_it(
    pc: Pc,
) -> None:
    pc.version(pc.source, OLD)
    uv = fake_uv(
        pc,
        f'ren "{pc.source}" app-gone',
        "ping -n 60 127.0.0.1 > nul",
        "exit /b 0",
    )
    marker = pc.base / "agent.pid"
    done = pc.run(
        "$updateTimeoutSeconds = 3\n"
        "$process = Start-Process -PassThru -WindowStyle Hidden ping -ArgumentList '-n','120','127.0.0.1'\n"
        f"Set-Content -LiteralPath '{marker}' -Value $process.Id\n"
        f"Invoke-Update '{uv}'\n"
    )
    # `exit 42`: o lançador restaura a pasta; o agente que estava rodando não fica órfão.
    assert done.returncode == 42, done.stderr
    pid = int(marker.read_text(encoding="ascii").strip())

    def agent_has_exited() -> bool:
        listing = subprocess.run(  # noqa: S603 - tasklist do sistema
            [
                str(
                    Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "tasklist.exe"
                ),
                "/FI",
                f"PID eq {pid}",
                "/NH",
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        return str(pid) not in listing.stdout

    assert wait_for(agent_has_exited, 30), "o agente ficou órfão depois do exit 42"
    assert (pc.runtime / "stop-reason.txt").read_text(encoding="ascii").strip() == "update"
