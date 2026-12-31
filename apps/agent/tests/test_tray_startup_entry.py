# ruff: noqa: E501 - script de PowerShell em texto
"""Entrada de inicialização do supervisor (`run-agent.ps1`) no PowerShell de verdade.

O atalho antigo sobrevive às atualizações porque o caminho do `tray-open.vbs` embutido nele é o
da pasta de origem da geração que o criou (`agent-src`, `app`, `app.staging`). Se a limpeza
exigisse o caminho atual, o nome velho continuaria para sempre na aba Inicializar do Gerenciador
de Tarefas — foi o que o dono viu. Nada toca a instalação real: `APPDATA` e o Agendador são falsos.
"""

import json
import os
import subprocess
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import installation

from .scheduler_tasks import powershell

RUNNER = Path(__file__).parents[1] / "tools" / "run-agent.ps1"
POWERSHELL = os.path.join(
    os.environ.get("SystemRoot", "C:\\Windows"),
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
)
NO_WINDOW = 0x08000000
WSCRIPT = os.path.join(os.environ.get("SystemRoot", "C:\\Windows"), "System32", "wscript.exe")
pytestmark = pytest.mark.skipif(not Path(POWERSHELL).is_file(), reason="precisa do Windows")

# ASCII only: the system PowerShell reads the script without a BOM as ANSI.
SCRIPT = r"""
$ErrorActionPreference = 'Continue'
$base = $env:UNIOVER_TEST_BASE
$anchor = $base
if ($env:UNIOVER_TEST_CURRENT -eq 'moved') { $anchor = Join-Path (Split-Path -Parent $base) 'Fixed' }
$source = Join-Path $base 'app'
$runtime = Join-Path $base 'runtime'
# The real identity from tools/windows-startup.json, handed over by the test.
$startupNames = @{ startup_app_name = $env:UNIOVER_TEST_APP_NAME; scheduled_task_name = $env:UNIOVER_TEST_TASK_NAME }
$script:moved = @()
function Write-SupLog { param([string]$Level, [string]$Message) }
function Add-Diagnostic { param([string]$Kind, [string]$Severity, [string]$Detail) }
function Move-StartupApproval { param([string]$OldFile, [string]$NewFile)
    $script:moved += ($OldFile + '>' + $NewFile); return (-not $env:UNIOVER_TEST_APPROVAL_FAILS) }
$tokens = $null; $errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile(
    $env:UNIOVER_TEST_RUNNER, [ref]$tokens, [ref]$errors)
foreach ($wanted in 'Get-FullPath', 'Test-InsideRoot', 'Get-TrayShortcutFile', 'Test-OwnShortcut',
    'Start-Hidden',
    'Test-TrayProgram', 'Ensure-TrayShortcut') {
    $found = $ast.Find({ param($node)
        ($node -is [System.Management.Automation.Language.FunctionDefinitionAst]) -and
        ($node.Name -eq $wanted) }, $true)
    if ($null -eq $found) {
        if ($wanted -eq 'Test-OwnShortcut') { continue } # the earlier rule had no such function
        throw "$wanted ausente"
    }
    Invoke-Expression $found.Extent.Text
}

$shell = New-Object -ComObject WScript.Shell
$programs = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$startup = Join-Path $programs 'Startup'
New-Item -ItemType Directory -Path $startup -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $source 'tools') -Force | Out-Null
Set-Content -LiteralPath (Join-Path $source 'tools\tray-open.vbs') -Value "' tray" -Encoding Ascii
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
$drifted = '"' + (Join-Path $base 'agent-src\tools\tray-open.vbs') + '"'
function New-TestLink([string]$Path, [string]$Target, [string]$Arguments) {
    $link = $shell.CreateShortcut($Path)
    $link.TargetPath = $Target
    $link.Arguments = $Arguments
    $link.Save()
}
# Nosso, de outra geracao: o caminho embutido aponta para a pasta que nao existe mais.
New-TestLink (Join-Path $startup 'UniOverAntigo.lnk') $wscript $drifted
New-TestLink (Join-Path $programs 'UniOverAntigo.lnk') $wscript $drifted
# Um rotulo antigo que aponta para outro programa: nao pode sair.
New-TestLink (Join-Path $startup 'UniOver agente.lnk') (Join-Path $env:SystemRoot 'System32\notepad.exe') $drifted
if ($env:UNIOVER_TEST_EMPTY_TARGET) {
    # Um atalho sem alvo de arquivo (TargetPath vazio) com um rotulo antigo: nao e nosso e nao para a limpeza.
    New-TestLink (Join-Path $programs 'UniOver Agente.lnk') '' $drifted
}
if ($env:UNIOVER_TEST_FOREIGN_SCRIPT) {
    # Same wscript.exe and file name, but the script lives outside our folders: not ours.
    $foreign = '"' + (Join-Path (Split-Path -Parent $base) 'Other\tools\tray-open.vbs') + '"'
    New-TestLink (Join-Path $programs 'UniOver Agente.lnk') $wscript $foreign
}
$current = $env:UNIOVER_TEST_APP_NAME + '.lnk'
$other = Join-Path (Split-Path -Parent $base) 'Other\tools'
if ($env:UNIOVER_TEST_CURRENT -eq 'program') {
    # Another installation, with the exact label of this one.
    foreach ($folder in @($programs, $startup)) {
        New-TestLink (Join-Path $folder $current) (Join-Path $other 'uniover.exe') '--tray'
    }
}
if ($env:UNIOVER_TEST_CURRENT -eq 'script') {
    foreach ($folder in @($programs, $startup)) {
        New-TestLink (Join-Path $folder $current) $wscript ('"' + (Join-Path $other 'tray-open.vbs') + '"')
        $link = $shell.CreateShortcut((Join-Path $folder $current))
        $link.Description = 'Abrir o UniOver'
        $link.Save()
    }
}
if ($env:UNIOVER_TEST_CURRENT -eq 'moved') {
    $former = '"' + (Join-Path $anchor 'app\tools\tray-open.vbs') + '"'
    foreach ($folder in @($programs, $startup)) { New-TestLink (Join-Path $folder $current) $wscript $former }
}

Ensure-TrayShortcut

$wanted = '"' + (Join-Path $source 'tools\tray-open.vbs') + '"'
$answer = [ordered]@{}
$answer.startup = @(Get-ChildItem -LiteralPath $startup -File | ForEach-Object Name | Sort-Object)
$answer.programs = @(Get-ChildItem -LiteralPath $programs -File | ForEach-Object Name | Sort-Object)
$new = Join-Path $startup ($env:UNIOVER_TEST_APP_NAME + '.lnk')
$answer.newArguments = if (Test-Path -LiteralPath $new) { $shell.CreateShortcut($new).Arguments } else { '' }
$answer.moved = @($script:moved)
$answer.currentLinks = @(foreach ($folder in @($programs, $startup)) {
    $path = Join-Path $folder $current
    if (Test-Path -LiteralPath $path) { $found = $shell.CreateShortcut($path); $found.TargetPath + ' ' + $found.Arguments }
})
$answer.label = ''
try { $answer.label = [System.IO.File]::ReadAllText((Join-Path $runtime 'startup-label.txt')).Trim() } catch { }
$answer | ConvertTo-Json
"""


def _as_list(value: Any) -> list[str]:
    if value is None:
        return []
    return [str(item) for item in value] if isinstance(value, list) else [str(value)]


def _run(
    tmp_path: Path,
    *,
    empty_target: bool = False,
    approval_fails: bool = False,
    foreign_script: bool = False,
    current: str = "",
) -> dict[str, Any]:
    base = tmp_path / "UniOver"
    (base / "runtime").mkdir(parents=True)
    # O marcador da geração anterior: a limpeza também passa pelos rótulos que ele guarda.
    (base / "runtime" / "startup-label.txt").write_text("UniOverAntigo", encoding="utf-8")
    # A entrada da pasta Inicializar só existe quando a tarefa existe: registra no Agendador falso.
    registered = powershell(
        "$a=New-ScheduledTaskAction -Execute 'wscript.exe' -Argument '//B';"
        "$t=New-ScheduledTaskTrigger -Once -At '2099-01-01';"
        "Register-ScheduledTask -TaskName $env:UNIOVER_TEST_TASK -Action $a -Trigger $t -Force | Out-Null",
        task=installation.TASK_NAME,
    )
    assert registered.returncode == 0, registered.stderr
    script = tmp_path / "tray-entry.ps1"
    script.write_text(SCRIPT, encoding="ascii")
    result = subprocess.run(  # noqa: S603 - PowerShell do sistema e script do próprio teste
        [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
        env=os.environ
        | {
            "APPDATA": str(tmp_path / "appdata"),
            "UNIOVER_TEST_BASE": str(base),
            "UNIOVER_TEST_RUNNER": str(RUNNER),
            "UNIOVER_TEST_EMPTY_TARGET": "1" if empty_target else "",
            "UNIOVER_TEST_APPROVAL_FAILS": "1" if approval_fails else "",
            "UNIOVER_TEST_FOREIGN_SCRIPT": "1" if foreign_script else "",
            "UNIOVER_TEST_CURRENT": current,
            "UNIOVER_TEST_APP_NAME": installation.STARTUP_APP_NAME,
            "UNIOVER_TEST_TASK_NAME": installation.TASK_NAME,
        },
        check=False,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=120,
        creationflags=NO_WINDOW,
    )
    assert result.returncode == 0, result.stderr or result.stdout
    answer: dict[str, Any] = json.loads(result.stdout)
    return answer


def test_an_old_label_shortcut_of_another_generation_leaves_the_startup_folder(
    tmp_path: Path,
) -> None:
    answer = _run(tmp_path)
    source = tmp_path / "UniOver" / "app" / "tools" / "tray-open.vbs"
    # Exactly the name Windows lists in the Startup apps: the one in tools/windows-startup.json.
    link = f"{installation.STARTUP_APP_NAME}.lnk"
    assert link == "uniover.lnk"

    # O atalho velho é nosso mesmo com o caminho de outra pasta de origem: sai dos dois lugares.
    assert "UniOverAntigo.lnk" not in _as_list(answer["startup"])
    assert "UniOverAntigo.lnk" not in _as_list(answer["programs"])
    # A preferência de inicialização acompanha o nome novo antes de o velho sair.
    assert f"UniOverAntigo.lnk>{link}" in _as_list(answer["moved"])
    # O rótulo antigo que não é nosso (outro programa) fica.
    assert "UniOver agente.lnk" in _as_list(answer["startup"])
    # O atalho do nome atual nasce apontando para a origem de agora, nos dois lugares.
    assert _as_list(answer["startup"]) == sorted(["UniOver agente.lnk", link])
    assert _as_list(answer["programs"]) == [link]
    assert answer["newArguments"] == f'"{source}"'
    assert answer["label"] == installation.STARTUP_APP_NAME


def test_an_old_label_shortcut_without_a_file_target_does_not_stop_the_cleanup(
    tmp_path: Path,
) -> None:
    answer = _run(tmp_path, empty_target=True)

    # O atalho sem alvo não é nosso: fica, e a limpeza segue até gravar o rótulo atual.
    link = f"{installation.STARTUP_APP_NAME}.lnk"
    assert _as_list(answer["programs"]) == sorted(["UniOver Agente.lnk", link])
    assert "UniOverAntigo.lnk" not in _as_list(answer["startup"])
    assert answer["label"] == installation.STARTUP_APP_NAME


def test_an_old_startup_shortcut_stays_when_its_on_off_setting_cannot_follow(
    tmp_path: Path,
) -> None:
    answer = _run(tmp_path, approval_fails=True)

    # Sem levar a escolha da pessoa (ligado/desligado) para o nome novo, o atalho velho fica na
    # pasta Inicializar: apagar perderia a escolha. No menu Iniciar não há escolha a perder.
    link = f"{installation.STARTUP_APP_NAME}.lnk"
    assert f"UniOverAntigo.lnk>{link}" in _as_list(answer["moved"])
    assert "UniOverAntigo.lnk" in _as_list(answer["startup"])
    assert "UniOverAntigo.lnk" not in _as_list(answer["programs"])


def test_an_old_label_shortcut_to_a_script_outside_our_folders_stays(
    tmp_path: Path,
) -> None:
    answer = _run(tmp_path, foreign_script=True)

    # Mesmo wscript.exe e mesmo tray-open.vbs, mas fora das pastas do UniOver: não é nosso, fica.
    link = f"{installation.STARTUP_APP_NAME}.lnk"
    assert _as_list(answer["programs"]) == sorted(["UniOver Agente.lnk", link])
    # O nosso, de outra geração, sai do mesmo jeito.
    assert "UniOverAntigo.lnk" not in _as_list(answer["programs"])
    assert answer["label"] == installation.STARTUP_APP_NAME


@pytest.mark.parametrize("kind", ["program", "script"])
def test_a_shortcut_of_another_installation_with_the_current_label_stays(
    tmp_path: Path, kind: str
) -> None:
    answer = _run(tmp_path, current=kind)

    other = tmp_path / "Other" / "tools"
    wanted = (
        f"{other / 'uniover.exe'} --tray"
        if kind == "program"
        else f'{WSCRIPT} "{other / "tray-open.vbs"}"'
    )
    assert [link.lower() for link in _as_list(answer["currentLinks"])] == [wanted.lower()] * 2
    # Nothing of ours took the label, so the old entry and its on/off setting stay as they are.
    assert "UniOverAntigo.lnk" in _as_list(answer["startup"])
    assert _as_list(answer["moved"]) == []


def test_a_shortcut_into_the_fixed_folder_follows_an_installation_that_moved(
    tmp_path: Path,
) -> None:
    answer = _run(tmp_path, current="moved")

    source = tmp_path / "UniOver" / "app" / "tools" / "tray-open.vbs"
    links = _as_list(answer["currentLinks"])
    assert len(links) == 2
    assert all(link.endswith(f'"{source}"') for link in links)
