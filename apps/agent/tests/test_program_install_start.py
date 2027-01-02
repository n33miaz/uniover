"""The install script only says ready when the startup task really started.

The functions come from `install-windows.ps1` itself and run in Windows PowerShell 5.1.
"""

import re
from pathlib import Path

import pytest

from .test_installer_swap import INSTALLER, POWERSHELL, run

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


START_FUNCTIONS = ("Start-AgentTask", "Assert-AgentStarted")


def start_task(tmp_path: Path, reads: list[tuple[str, int, int]]) -> tuple[bool, str]:
    """Starts the task; each read is (state, last result, last run). The first is before it."""
    listed = ", ".join(f"@('{state}', {result}, {ran})" for state, result, ran in reads)
    body = f"""
$script:reads = @({listed}); $script:at = 0; $script:started = $false
function Start-ScheduledTask {{ param($TaskName) $script:started = $true; $script:at = 1 }}
function Get-ScheduledTask {{ param($TaskName, $ErrorAction)
    [pscustomobject]@{{ State = $script:reads[$script:at][0] }} }}
function Get-ScheduledTaskInfo {{ param($TaskName, $ErrorAction)
    $read = $script:reads[$script:at]
    $ran = if ($read[2]) {{ (Get-Date '2026-01-01').AddMinutes($read[2]) }} else {{ $null }}
    [pscustomobject]@{{ LastTaskResult = [uint32]$read[1]; LastRunTime = $ran }} }}
function Start-Sleep {{ $script:at = [Math]::Min($script:at + 1, $script:reads.Count - 1) }}
$taskName = 'x'
Start-AgentTask
if (-not $script:started) {{ throw 'not started' }}
"""
    done = run(tmp_path, body, b"", *START_FUNCTIONS)
    return done.returncode == 0, done.stderr


@pytest.mark.parametrize(
    ("reads", "starts"),
    [
        ([("Ready", 267011, 0), ("Running", 267009, 1)], True),
        (
            [("Ready", 267011, 0), ("Ready", 267011, 0), ("Queued", 267045, 0), ("Running", 0, 1)],
            True,
        ),
        ([("Ready", 267011, 0), ("Ready", 0, 1)], True),
        ([("Ready", 267011, 0), ("Ready", 2147942593, 1)], False),
        ([("Ready", 267011, 0), ("Ready", 267011, 0)], False),
    ],
)
def test_ready_is_only_said_when_the_task_really_started(
    tmp_path: Path, reads: list[tuple[str, int, int]], starts: bool
) -> None:
    started, error = start_task(tmp_path, reads)
    assert started is starts, error


@pytest.mark.parametrize(
    ("reads", "starts"),
    [
        # The run before this one ended well, but the new action does not open.
        ([("Ready", 0, 1), ("Ready", 0, 1), ("Ready", 2147942593, 2)], False),
        ([("Ready", 0, 1), ("Ready", 0, 1)], False),
        # The run before this one failed (or was stopped), and this one opens.
        ([("Ready", 267014, 1), ("Ready", 267014, 1), ("Running", 267009, 2)], True),
        ([("Ready", 2147942593, 1), ("Ready", 2147942593, 1), ("Ready", 0, 2)], True),
        # The clock went back between the two runs.
        ([("Ready", 2147942593, 5), ("Ready", 0, 2)], True),
    ],
)
def test_the_result_of_an_earlier_run_does_not_decide_the_start(
    tmp_path: Path, reads: list[tuple[str, int, int]], starts: bool
) -> None:
    started, error = start_task(tmp_path, reads)
    assert started is starts, error


def test_both_install_modes_check_the_start_before_saying_ready() -> None:
    script = INSTALLER.read_text(encoding="utf-8")
    registered = script.count("    Register-AgentTask\n")
    assert len(re.findall(r"^    Start-AgentTask$", script, re.MULTILINE)) == registered == 2
