# ruff: noqa: E501 - scripts de PowerShell em texto
"""Install folder of another account: the whole installer and the removal leave it alone."""

import os
import subprocess
from pathlib import Path

import pytest

from .support_install_script import (
    FOREIGN_OWNER,
    INSTALLER,
    OTHER_ACCOUNT,
    POWERSHELL,
    pytestmark,
    short,
)

__all__ = ["pytestmark", "short"]


# O instalador inteiro, com substitutos para o que e do Windows ou da internet: cada chamada fica anotada.
WHOLE = r"""
$log = $env:UNIOVER_TEST_CALLS
foreach ($name in 'Get-ScheduledTask', 'Start-ScheduledTask', 'Stop-ScheduledTask', 'Register-ScheduledTask',
    'Unregister-ScheduledTask', 'Get-CimInstance', 'Start-Process', 'Invoke-WebRequest', 'Invoke-RestMethod', 'uv', 'winget') {
    Set-Item -Path "function:$name" -Value ([scriptblock]::Create("Add-Content -LiteralPath '$log' -Value '$name'; throw 'ensaio'"))
}
@OWNER@
$splat = @{ NoBrowser = $true; InstallDir = 'C:\asked'; Package = $env:UNIOVER_TEST_PACKAGE; Commit = ('c' * 40); NetworkAttempts = 1 }
if ($env:UNIOVER_TEST_MODE -eq 'manual') { $splat['TvHost'] = '192.0.2.1' }
try { & $env:UNIOVER_TEST_INSTALLER @splat } catch { Write-Host ('Falha: ' + $_.Exception.Message); exit 1 }
exit $LASTEXITCODE
""".replace("@OWNER@", FOREIGN_OWNER)


@pytest.mark.parametrize("mode", ["automatic", "manual"])
def test_a_reinstall_stops_when_the_folder_belongs_to_another_account(
    short: Path, mode: str
) -> None:
    local = short / "l"
    anchor = local / "UniOver"
    existing = short / "Antiga" / "UniOver"
    script = existing / "app" / "tools" / "run-agent.ps1"
    script.parent.mkdir(parents=True)
    script.write_text("exit 0", encoding="ascii")
    # An older copy in the fixed folder: its task opens the folder of the pointer.
    old = anchor / "app" / "tools" / "run-agent.ps1"
    old.parent.mkdir(parents=True)
    old.write_text("exit 0", encoding="ascii")
    (anchor / "location.txt").write_text(str(existing), encoding="utf-8")
    wrapper, calls = short / "inteiro.ps1", short / "chamadas.txt"
    wrapper.write_text(WHOLE, encoding="ascii")
    inherited = {key: value for key, value in os.environ.items() if key.upper() != "PSMODULEPATH"}
    done = subprocess.run(  # noqa: S603 - Windows PowerShell do sistema e script do próprio teste
        [str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(wrapper)],
        check=False,
        capture_output=True,
        text=True,
        env=inherited
        | {
            "LOCALAPPDATA": str(local),
            "USERPROFILE": str(short / "p"),
            "UNIOVER_TEST_INSTALLER": str(INSTALLER),
            "UNIOVER_TEST_EXISTING": str(existing),
            "UNIOVER_TEST_PACKAGE": str(short / "pacote.zip"),
            "UNIOVER_TEST_CALLS": str(calls),
            "UNIOVER_TEST_MODE": mode,
        },
        stdin=subprocess.DEVNULL,
        timeout=120,
    )
    assert done.returncode == 1, done.stdout + done.stderr
    assert not calls.exists(), calls.read_text(encoding="utf-8") + done.stdout
    assert OTHER_ACCOUNT in done.stdout
    assert OTHER_ACCOUNT in (anchor / "logs" / "instalacao.log").read_text(encoding="utf-8")
    left = {item.relative_to(existing).as_posix() for item in existing.rglob("*") if item.is_file()}
    assert left == {"app/tools/run-agent.ps1"}
    if mode == "automatic":
        assert OTHER_ACCOUNT in (anchor / "web" / "conectar.html").read_text(encoding="utf-8")


REMOVAL = r"""
$log = $env:UNIOVER_TEST_CALLS
foreach ($name in 'Get-ScheduledTask', 'Stop-ScheduledTask', 'Unregister-ScheduledTask') {
    Set-Item -Path "function:$name" -Value ([scriptblock]::Create("param(`$TaskName) Add-Content -LiteralPath '$log' -Value `$TaskName"))
}
foreach ($name in 'Get-CimInstance', 'Get-Service', 'Get-NetFirewallRule') { Set-Item -Path "function:$name" -Value { } }
@OWNER@
& $env:UNIOVER_TEST_INSTALLER -Uninstall
exit $LASTEXITCODE
"""


@pytest.mark.parametrize("owned", [True, False])
def test_the_removal_reads_and_changes_only_a_folder_of_this_account(
    short: Path, owned: bool
) -> None:
    anchor, existing = short / "l" / "UniOver", short / "Antiga" / "UniOver"
    (existing / "app" / "tools").mkdir(parents=True)
    (existing / "app" / "tools" / "windows-startup.json").write_text(
        '{"scheduled_task_name": "Backup"}', encoding="ascii"
    )
    (existing / "runtime").mkdir()
    (existing / "runtime" / "launcher-task").write_text("wscript|Notes", encoding="ascii")
    fallback = existing / "run-agent.fallback.ps1"
    fallback.write_text("exit 0", encoding="ascii")
    anchor.mkdir(parents=True)
    (anchor / "location.txt").write_text(str(existing), encoding="utf-8")
    wrapper, calls = short / "remocao.ps1", short / "chamadas.txt"
    wrapper.write_text(REMOVAL.replace("@OWNER@", "" if owned else FOREIGN_OWNER), encoding="ascii")
    inherited = {key: value for key, value in os.environ.items() if key.upper() != "PSMODULEPATH"}
    done = subprocess.run(  # noqa: S603 - Windows PowerShell do sistema e script do próprio teste
        [str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(wrapper)],
        check=False,
        capture_output=True,
        text=True,
        env=inherited
        | {
            "LOCALAPPDATA": str(short / "l"),
            "APPDATA": str(short / "r"),
            "UNIOVER_TEST_INSTALLER": str(INSTALLER),
            "UNIOVER_TEST_EXISTING": str(existing),
            "UNIOVER_TEST_CALLS": str(calls),
        },
        stdin=subprocess.DEVNULL,
        timeout=120,
    )
    assert done.returncode == 0, done.stdout + done.stderr
    asked = set(calls.read_text(encoding="utf-8").splitlines())
    assert "uniover" in {name.lower() for name in asked}
    assert ({"Backup", "Notes"} <= asked) is owned
    assert (not asked & {"Backup", "Notes"}) is not owned
    assert fallback.exists() is not owned
    assert f"ficaram em {existing}" in done.stdout
