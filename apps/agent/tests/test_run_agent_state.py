# ruff: noqa: E501 - scripts de PowerShell em texto
"""Supervisor `run-agent.ps1`: arquivo de estado da atualização, no PowerShell de verdade."""

import json

from uniover_agent.adapters.update_status import STATUS_FILE, FileUpdateStatus

from .support_run_agent import BAD, WINDOWS_ONLY, Pc
from .support_run_agent import pc as pc  # noqa: PLC0414 - fixture

pytestmark = WINDOWS_ONLY


def test_the_supervisor_merges_into_what_the_agent_wrote_and_keeps_accents_intact(pc: Pc) -> None:
    path = pc.runtime / STATUS_FILE
    path.write_text(
        json.dumps(
            {
                "outcome": "failed",
                "reason": "não consegui baixar",
                "latestSha": BAD,
                "checkedAt": "2026-10-24T13:00:00.000Z",
            }
        ),
        encoding="utf-8",
    )
    done = pc.run(
        "Set-UpdateState @{ nextCheckAt = '2026-10-24T19:00:00.000Z'; latestSha = $null; rolledBack = $true } | Out-Null"
    )
    assert done.returncode == 0, done.stderr
    state = pc.state()
    assert state == {
        "outcome": "failed",
        "reason": "não consegui baixar",
        "checkedAt": "2026-10-24T13:00:00.000Z",
        "nextCheckAt": "2026-10-24T19:00:00.000Z",
        "rolledBack": True,
    }
    assert [p.name for p in pc.runtime.iterdir()] == [STATUS_FILE]
    # O agente lê o resultado do supervisor sem estranhar nada.
    read = FileUpdateStatus(path, pc.source).read()
    assert (read.outcome, read.rolled_back, read.reason) == (
        "failed",
        True,
        "não consegui baixar",
    )


def test_the_supervisor_starts_a_state_file_when_there_is_none_and_survives_a_corrupt_one(
    pc: Pc,
) -> None:
    assert pc.run("Set-UpdateState @{ outcome = 'updating' } | Out-Null").returncode == 0
    assert pc.state() == {"outcome": "updating"}
    (pc.runtime / STATUS_FILE).write_text("{lixo", encoding="utf-8")
    assert pc.run("Set-UpdateState @{ outcome = 'failed' } | Out-Null").returncode == 0
    assert pc.state() == {"outcome": "failed"}


def test_a_state_that_cannot_be_written_never_stops_the_supervisor(pc: Pc) -> None:
    (pc.runtime / STATUS_FILE).mkdir()  # um diretório no lugar do arquivo
    done = pc.run("Set-UpdateState @{ outcome = 'failed' } | Out-Null; 'seguiu'")
    assert done.returncode == 0 and "seguiu" in done.stdout


def test_a_status_file_held_without_read_sharing_is_kept_intact_instead_of_reset(pc: Pc) -> None:
    # Se a leitura continuar negada após todas as tentativas, `Set-UpdateState` desiste e mantém o
    # arquivo anterior inteiro, em vez de recomeçar de `{}` e sobrescrever quando o arquivo soltar.
    done = pc.run(
        r"""
Set-UpdateState @{ outcome = 'failed'; reason = 'a atualizacao passou do prazo e foi interrompida' } | Out-Null
$path = Join-Path $runtime 'update-status.json'
$held = [System.IO.File]::Open($path, 'Open', 'Read', 'None')
try { Set-UpdateState @{ nextCheckAt = '2026-12-05T12:10:00.000Z' } | Out-Null }
finally { $held.Dispose() }
"""
    )
    assert done.returncode == 0, done.stderr
    state = pc.state()
    assert state["outcome"] == "failed"
    assert "passou do prazo" in str(state["reason"])
    assert "nextCheckAt" not in state
    log = (pc.base / "logs" / "supervisor.log").read_text(encoding="utf-8")
    assert "WARNING supervisor: nao consegui gravar update-status.json:" in log


def test_the_last_update_outcome_is_read_back_from_the_state_file(pc: Pc) -> None:
    assert pc.run("Get-UpdateOutcome").stdout.strip() == ""
    pc.run("Set-UpdateState @{ outcome = 'failed' } | Out-Null")
    assert pc.run("Get-UpdateOutcome").stdout.strip() == "failed"
