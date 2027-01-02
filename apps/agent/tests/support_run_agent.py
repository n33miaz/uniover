# ruff: noqa: E501 - scripts de PowerShell em texto
"""Instalação falsa e PowerShell de verdade para os testes de estado do `run-agent.ps1`.

As funções são tiradas do próprio script (pela árvore sintática) e rodam no Windows PowerShell 5.1,
o mesmo que o lançador usa, numa instalação falsa em pasta temporária. Nada toca a instalação real.
"""

import json
import os
import subprocess
from pathlib import Path

import pytest

from uniover_agent.adapters.update_status import STATUS_FILE

RUNNER = Path(__file__).parents[1] / "tools" / "run-agent.ps1"
POWERSHELL = os.path.join(
    os.environ.get("SystemRoot", "C:\\Windows"),
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
)
TASKKILL = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "taskkill.exe")
WINDOWS_ONLY = pytest.mark.skipif(not Path(POWERSHELL).is_file(), reason="precisa do Windows")

OLD = "a" * 40
BAD = "b" * 40
FUNCTIONS = (
    "Get-Version",
    "Get-UtcStamp",
    "Initialize-AtomicMove",
    "Move-FileOver",
    "Set-UpdateState",
    "Read-JsonFile",
    "Resolve-InBase",
    "Get-RelativeToBase",
    "ConvertTo-Slot",
    "Test-SlotReady",
    "Update-Layout",
    "Write-Pointer",
    "Set-UpdateWindow",
    "Test-FreshFlag",
    "Move-Folder",
    "Get-FullPath",
    "Test-InsideRoot",
    "Resolve-InsideRoot",
    "Assert-InsideRoot",
    "Initialize-FolderGuard",
    "Get-HeldFolderId",
    "Open-OwnedFolder",
    "Remove-OwnedTree",
    "Remove-InstallFolder",
    "Stop-Tree",
    "Invoke-Rollback",
    "Invoke-Update",
    "Schedule-NextUpdate",
    "Write-SupLog",
    "Add-Diagnostic",
    "Get-Tail",
    "Get-UpdateOutcome",
    "Confirm-Trial",
    "Touch-Alive",
    "Get-FreeMegabytes",
    "Read-Shared",
    "Set-ChildJobLimit",
    "New-ChildJob",
    "Invoke-Bounded",
    "Start-Hidden",
    "Set-StopReason",
)

PRELUDE = r"""
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$base = $env:UNIOVER_TEST_BASE
$source = Join-Path $base 'app'
$previous = Join-Path $base 'app.previous'
$runtime = Join-Path $base 'runtime'
$blocked = Join-Path $runtime '.blocked-versions'
$trial = Join-Path $runtime 'update-trial.txt'
$updateTimeoutSeconds = 60
$minFreeMb = 0
$script:lastDiagnostic = @{}
$tokens = $null; $errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:UNIOVER_TEST_RUNNER, [ref]$tokens, [ref]$errors)
foreach ($name in $env:UNIOVER_TEST_FUNCTIONS.Split(',')) {
    $found = $ast.Find({ param($node) ($node -is [System.Management.Automation.Language.FunctionDefinitionAst]) -and ($node.Name -eq $name) }, $true)
    Invoke-Expression $found.Extent.Text
}
"""


class Pc:
    """Uma instalação falsa: `app` na versão atual, `runtime` vazio."""

    def __init__(self, base: Path) -> None:
        self.base = base
        self.source = base / "app"
        self.previous = base / "app.previous"
        self.runtime = base / "runtime"
        self.source.mkdir(parents=True)
        self.runtime.mkdir()

    def version(self, folder: Path, sha: str) -> None:
        folder.mkdir(exist_ok=True)
        (folder / ".version").write_text(sha + "\n", encoding="ascii")

    def state(self) -> dict[str, object]:
        loaded: dict[str, object] = json.loads(
            (self.runtime / STATUS_FILE).read_text(encoding="utf-8")
        )
        return loaded

    def run(self, body: str) -> subprocess.CompletedProcess[str]:
        script = self.base.parent / f"{self.base.name}-run.ps1"
        script.write_text(PRELUDE + body, encoding="ascii")
        environment = os.environ | {
            "UNIOVER_TEST_BASE": str(self.base),
            "UNIOVER_TEST_RUNNER": str(RUNNER),
            "UNIOVER_TEST_FUNCTIONS": ",".join(FUNCTIONS),
        }
        return subprocess.run(  # noqa: S603 - PowerShell do Windows e script do próprio teste
            [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
            check=False,
            capture_output=True,
            text=True,
            env=environment,
            timeout=120,
        )


@pytest.fixture
def pc(tmp_path: Path) -> Pc:
    return Pc(tmp_path / "UniOver")


def fake_uv(pc: Pc, *commands: str) -> str:
    """Um `uv.cmd` falso que roda os comandos (o `write_text` do Windows já põe CRLF)."""
    uv = pc.base / "uv.cmd"
    uv.write_text("\n".join(["@echo off", *commands, ""]), encoding="ascii")
    return str(uv)
