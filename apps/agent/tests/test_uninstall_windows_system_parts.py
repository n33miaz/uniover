"""Saida das partes do sistema: servicos, regras do Firewall, adaptador e tarefas agendadas."""

import json
import os
import subprocess
import sys
import uuid
from pathlib import Path
from typing import Any

import pytest

from .support_uninstall_windows import (
    DESKTOP,
    OTHER,
    OWN,
    POWERSHELL,
    PRESENCE,
    REMOVALS,
    SSDP,
    Pc,
    junction,
    pc,
)

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell só no Windows")

__all__ = ["pc"]


SYSTEM_HARNESS = r"""
$ErrorActionPreference = 'Stop'
$parser = [System.Management.Automation.Language.Parser]
$ast = $parser::ParseFile($env:UNIOVER_TEST_SCRIPT, [ref]$null, [ref]$null)
$kind = [System.Management.Automation.Language.FunctionDefinitionAst]
foreach ($fn in $ast.FindAll({ param($n) $n -is $kind }, $true)) {
    . ([scriptblock]::Create($fn.Extent.Text))
}
$case = [IO.File]::ReadAllText($env:UNIOVER_TEST_CASE) | ConvertFrom-Json
$programs = $case.programs
$realScript = ${function:Get-ServiceScript}
function Get-ServiceScript([string]$Service) { & $realScript $Service $programs }
# Giving a folder to Administrators asks for elevation: the owner and the access list are stand-ins
# (those of a folder in Program Files), the links are real.
function Get-Acl {
    param($LiteralPath)
    $owner = 'BA'
    if ($case.foreign -and $LiteralPath -like $case.foreign) { $owner = 'S-1-5-21-1-2-3-1001' }
    $installer = 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'
    $sddl = "O:${owner}G:SYD:(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)(A;CI;FA;;;$installer)"
    $sddl += '(A;OICI;0x1200a9;;;BU)(A;OICIIO;GA;;;CO)'
    $who = if ($case.who) { $case.who } else { 'AU' }
    if ($case.open -and $LiteralPath -like $case.open) { $sddl += "(A;;$($case.right);;;$who)" }
    $acl = New-Object System.Security.AccessControl.DirectorySecurity
    $acl.SetSecurityDescriptorSddlForm($sddl)
    return $acl
}
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$script:rules = @($case.rules | Where-Object { $_ } | ForEach-Object { $_.Replace('<sid>', $sid) })
$script:prompts = 0
function Get-Service {
    param($Name, $ErrorAction)
    if (Test-Path -LiteralPath "$programs\$Name.service") { [pscustomobject]@{ Name = $Name } }
}
function Get-NetFirewallRule {
    param([string[]]$Name, $ErrorAction)
    foreach ($rule in $script:rules) {
        foreach ($wanted in $Name) {
            if ($rule -like $wanted) { [pscustomobject]@{ Name = $rule } }
        }
    }
}
function Remove-NetFirewallRule {
    param([string[]]$Name, $ErrorAction)
    $script:rules = @($script:rules | Where-Object { $Name -notcontains $_ })
}
function Start-Process {
    param($FilePath, $Verb, $WindowStyle, [switch]$Wait, [switch]$PassThru,
        $ErrorAction, $ArgumentList)
    $script:prompts++
    if ($case.answer -eq 'refused') { throw 'recusado' }
    if ($case.answer -eq 'killed') { return [pscustomobject]@{ ExitCode = 1 } }
    $text = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($ArgumentList[-1]))
    $code = & ([scriptblock]::Create(($text -replace '\bexit (\d|\$code)', '$1')))
    [pscustomobject]@{ ExitCode = $code }
}
$NetworkClass = 'HKCU:\Software\UniOverUninstallTest-none'
$first = Remove-SystemParts -NoPrompt:([bool]$case.quiet) -Adapters ([string]$case.adapters)
if ($case.twice) { [void](Remove-SystemParts) }
@{ said = ($first.Lines -join ' '); prompts = $script:prompts; services = @($first.Services)
   command = $first.Command; inUse = [bool]$first.InUse; adaptersLeft = [bool]$first.AdaptersLeft
   left = (@($script:rules | ForEach-Object { $_.Replace($sid, '<sid>') }) -join ',') } |
    ConvertTo-Json -Compress
"""

SERVICE_SCRIPTS = {PRESENCE: "install-presence.ps1", DESKTOP: "install-desktop.ps1"}


class Programs:
    """A stand-in for `%ProgramFiles%`: scripts that only record the call and drop the service."""

    def __init__(self, root: Path) -> None:
        self.root = root / "programs"
        self.case = root / "case.json"

    def tools(self, folder: str) -> Path:
        return self.root / "UniOver" / folder / "app" / "tools"

    def add(self, service: str, *, copies: tuple[str, ...] = (), code: int = 0) -> None:
        self.root.mkdir(exist_ok=True)
        (self.root / f"{service}.service").write_text("", encoding="ascii")
        for folder in copies:
            tools = self.tools(folder)
            tools.mkdir(parents=True, exist_ok=True)
            names = SERVICE_SCRIPTS if folder == "desktop" else {service: SERVICE_SCRIPTS[service]}
            for owner, name in names.items():
                if (tools / name).exists() and owner != service:
                    continue
                gone = "" if code else f"Remove-Item -LiteralPath '{self.root / owner}.service'\n"
                (tools / name).write_text(
                    "param($Action)\n"
                    f"Add-Content -LiteralPath '{self.root / 'ran.txt'}' "
                    f"-Value ('{folder}/{name} ' + $Action)\n{gone}exit {code}\n",
                    encoding="ascii",
                )

    def ran(self) -> list[str]:
        log = self.root / "ran.txt"
        return log.read_text(encoding="ascii").splitlines() if log.exists() else []

    def remove(self, script: Path, **case: object) -> dict[str, Any]:
        self.root.mkdir(exist_ok=True)
        self.case.write_text(json.dumps({"programs": str(self.root), **case}), encoding="ascii")
        done = subprocess.run(  # noqa: S603 - system PowerShell with stand-ins for the system
            [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", SYSTEM_HARNESS],
            capture_output=True,
            text=True,
            env={
                **os.environ,
                "UNIOVER_TEST_SCRIPT": str(script),
                "UNIOVER_TEST_CASE": str(self.case),
            },
            timeout=60,
            stdin=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW,
            check=False,
        )
        assert done.returncode == 0, done.stderr
        answer: dict[str, Any] = json.loads(done.stdout)
        return answer


@pytest.fixture
def programs(tmp_path: Path) -> Programs:
    return Programs(tmp_path)


@REMOVALS
@pytest.mark.parametrize(
    ("rules", "refuse", "left", "prompts"),
    [
        (f"{SSDP},{OWN},Foreign", False, "Foreign", 1),
        (f"{SSDP},{OWN},{OTHER}", False, f"{SSDP},{OTHER}", 1),
        ("Foreign", False, "Foreign", 0),
        (f"{SSDP},{OWN}", True, f"{SSDP},{OWN}", 1),
    ],
    ids=["own", "another-account", "none", "refused"],
)
def test_the_firewall_rules_leave_with_one_prompt(  # noqa: PLR0913, PLR0917 - one column each
    programs: Programs, script: Path, rules: str, refuse: bool, left: str, prompts: int
) -> None:
    answer = "refused" if refuse else ""
    result = programs.remove(script, rules=rules.split(","), answer=answer, twice=not refuse)
    assert (result["left"], result["prompts"]) == (left, prompts)
    assert ("mantidos" in result["said"]) is refuse


@REMOVALS
def test_both_services_and_the_rules_leave_with_one_prompt(
    programs: Programs, script: Path
) -> None:
    programs.add(DESKTOP, copies=("desktop",))
    programs.add(PRESENCE, copies=("presence",))
    result = programs.remove(script, rules=[SSDP, OWN], twice=True)
    assert programs.ran() == [
        "presence/install-presence.ps1 uninstall",
        "desktop/install-desktop.ps1 uninstall",
    ]
    assert (result["prompts"], result["left"], result["services"]) == (1, "", [])


@REMOVALS
@pytest.mark.parametrize("answer", ["", "refused", "killed", "quiet"])
def test_the_network_adapter_shares_the_prompt_of_the_rules(
    programs: Programs, script: Path, answer: str
) -> None:
    adapters = "'{11111111-2222-3333-4444-555555555555}' = '0'"
    result = programs.remove(
        script, rules=[SSDP, OWN], answer=answer, quiet=answer == "quiet", adapters=adapters
    )
    assert result["prompts"] == (0 if answer == "quiet" else 1)
    assert result["left"] == (f"{SSDP},{OWN}" if answer else "")
    assert result["adaptersLeft"] is bool(answer)


@REMOVALS
def test_an_older_presence_leaves_through_the_copy_of_the_desktop_service(
    programs: Programs, script: Path
) -> None:
    programs.add(DESKTOP, copies=("desktop",))
    programs.add(PRESENCE)
    result = programs.remove(script)
    assert programs.ran()[0] == "desktop/install-presence.ps1 uninstall"
    assert (result["prompts"], result["services"]) == (1, [])


@REMOVALS
@pytest.mark.parametrize("answer", ["refused", "killed", "quiet"])
def test_a_service_that_stays_is_told_with_the_way_to_remove_it(
    programs: Programs, script: Path, answer: str
) -> None:
    programs.add(DESKTOP, copies=("desktop",))
    result = programs.remove(script, answer=answer, quiet=answer == "quiet")
    assert programs.ran() == []
    assert result["prompts"] == (0 if answer == "quiet" else 1)
    assert result["services"] == [DESKTOP]
    copy = programs.tools("desktop") / "install-desktop.ps1"
    expected = f'powershell -ExecutionPolicy Bypass -File "{copy}" -Action uninstall'
    assert result["command"] == expected
    assert "removidos" not in result["said"]


@REMOVALS
def test_one_service_that_fails_does_not_hold_the_other(programs: Programs, script: Path) -> None:
    programs.add(DESKTOP, copies=("desktop",))
    programs.add(PRESENCE, copies=("presence",), code=1)
    result = programs.remove(script)
    assert result["services"] == [PRESENCE]
    assert f"removidos: {DESKTOP}." in result["said"]


@REMOVALS
def test_the_services_stay_while_another_account_uses_them(
    programs: Programs, script: Path
) -> None:
    programs.add(DESKTOP, copies=("desktop",))
    result = programs.remove(script, rules=[SSDP, OWN, OTHER])
    assert programs.ran() == []
    assert (result["services"], result["inUse"]) == ([DESKTOP], True)
    assert (result["prompts"], result["left"]) == (1, f"{SSDP},{OTHER}")


@REMOVALS
@pytest.mark.parametrize("problem", ["owner", "script-owner", "link", "no-copy"])
def test_only_a_copy_of_administrators_without_links_runs_elevated(
    programs: Programs, script: Path, problem: str
) -> None:
    programs.add(DESKTOP, copies=() if problem == "no-copy" else ("desktop",))
    foreign = {"owner": "*\\desktop", "script-owner": "*\\install-presence.ps1"}.get(problem, "")
    if problem == "link":
        folder = programs.root / "UniOver" / "desktop"
        moved = programs.root / "moved"
        folder.rename(moved)
        junction(folder, moved)
    result = programs.remove(script, foreign=foreign)
    assert programs.ran() == []
    assert (result["prompts"], result["services"]) == (0, [DESKTOP])
    assert result["command"] == f"sc.exe delete {DESKTOP}"


@REMOVALS
@pytest.mark.parametrize("right", ["0x2", "0x40", "0x10000", "0x40000", "0x80000"])
@pytest.mark.parametrize(
    "place", ["*\\install-presence.ps1", "*\\tools", "*\\desktop", "*\\UniOver", "*\\programs"]
)
def test_a_copy_that_others_can_write_or_exchange_never_runs_elevated(
    programs: Programs, script: Path, place: str, right: str
) -> None:
    programs.add(DESKTOP, copies=("desktop",))
    result = programs.remove(script, open=place, right=right)
    assert programs.ran() == []
    assert (result["prompts"], result["services"]) == (0, [DESKTOP])
    assert result["command"] == f"sc.exe delete {DESKTOP}"


@REMOVALS
def test_a_copy_that_an_app_package_can_write_never_runs_elevated(
    programs: Programs, script: Path
) -> None:
    programs.add(DESKTOP, copies=("desktop",))
    result = programs.remove(script, open="*\\desktop", right="0x2", who="S-1-15-2-1")
    assert programs.ran() == []
    assert (result["prompts"], result["services"]) == (0, [DESKTOP])


@REMOVALS
@pytest.mark.parametrize(
    ("place", "right", "runs"),
    [
        ("folder", "0x10000", False),
        ("folder", "0x40", False),
        ("folder", "0x6", True),
        ("disk", "0x40", False),
        ("disk", "0x40000", False),
        ("disk", "0x10006", True),
    ],
)
def test_above_the_programs_folder_only_the_rights_to_exchange_it_count(
    programs: Programs, script: Path, place: str, right: str, runs: bool
) -> None:
    programs.add(DESKTOP, copies=("desktop",))
    above = programs.root.parent if place == "folder" else programs.root.anchor
    result = programs.remove(script, open=str(above), right=right)
    assert programs.ran() == (["desktop/install-desktop.ps1 uninstall"] if runs else [])
    assert result["services"] == ([] if runs else [DESKTOP])


@REMOVALS
def test_the_programs_folder_of_windows_is_accepted_as_it_is(script: Path) -> None:
    # The real access lists, from the folder to the root of the disk.
    check = r"""
$parser = [System.Management.Automation.Language.Parser]
$ast = $parser::ParseFile($env:UNIOVER_TEST_SCRIPT, [ref]$null, [ref]$null)
$kind = [System.Management.Automation.Language.FunctionDefinitionAst]
foreach ($fn in $ast.FindAll({ param($n) $n -is $kind }, $true)) {
    . ([scriptblock]::Create($fn.Extent.Text))
}
$programs = [Environment]::GetFolderPath('ProgramFiles')
foreach ($path in $programs, (Split-Path -Parent $programs)) { (Get-Acl -LiteralPath $path).Sddl }
'accepted:' + (Test-AdministratorsPath $programs $programs)
"""
    inherited = {key: value for key, value in os.environ.items() if key.upper() != "PSMODULEPATH"}
    done = subprocess.run(  # noqa: S603 - system PowerShell that only reads
        [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", check],
        capture_output=True,
        text=True,
        env={**inherited, "UNIOVER_TEST_SCRIPT": str(script)},
        timeout=60,
        stdin=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    assert done.stdout.splitlines()[-1] == "accepted:True", done.stdout


TASKS = r"""
$log = $env:UNIOVER_TEST_LOG
$given = [IO.File]::ReadAllText($env:UNIOVER_TEST_TASKS) | ConvertFrom-Json
$tasks = @($given | ForEach-Object { $_ })
function Find-Task($Name, $Path) {
    $tasks | Where-Object { $_.TaskName -eq $Name -and (-not $Path -or $_.TaskPath -eq $Path) }
}
function Get-ScheduledTask {
    param($TaskName, $TaskPath, $ErrorAction)
    Find-Task $TaskName $TaskPath
}
function Stop-ScheduledTask {
    param($TaskName, $TaskPath, $ErrorAction)
    Find-Task $TaskName $TaskPath | ForEach-Object { Add-Content $log "stop:$($_.Mark)" }
}
function Unregister-ScheduledTask {
    param($TaskName, $TaskPath, $Confirm, $ErrorAction)
    Find-Task $TaskName $TaskPath | ForEach-Object { Add-Content $log "unregister:$($_.Mark)" }
}
function Get-CimInstance { }
function Get-Service { }
function Get-NetFirewallRule { }
function cmdkey { }
$splat = @{ Uninstall = $true }
if ($env:UNIOVER_TEST_SCRIPT -like '*uninstall-windows.ps1') {
    $scratch = 'Software\UniOverUninstallTest-' + $env:UNIOVER_TEST_ID
    $splat = @{ NoDialogs = $true; UninstallKeyRoot = $scratch; StartupApprovedKey = $scratch }
}
& $env:UNIOVER_TEST_SCRIPT @splat
exit $LASTEXITCODE
"""


def _task(mark: str, name: str, *, path: str = "\\", label: str = "", opens: str = "") -> object:
    action = {"Execute": "wscript.exe", "Arguments": opens or '//B "C:\\mine\\copy.vbs"'}
    return {
        "Mark": mark,
        "TaskName": name,
        "TaskPath": path,
        "Description": label,
        "Actions": [action],
    }


@REMOVALS
def test_only_tasks_of_uniover_are_stopped_and_removed(pc: Pc, script: Path) -> None:
    launcher = f'//B //Nologo "{pc.base / "launcher.vbs"}"'
    tasks = [
        _task("described", "uniover", label="UniOver"),
        _task("other-folder", "uniover", path="\\Mine\\", label="UniOver", opens=launcher),
        # Versions before the description.
        _task("opens-launcher", "UniOver agente", opens=launcher),
        _task("spare", "uniover-spare", label="uniover"),
        _task("other-program", "UniOver Agent", label="Backup"),
        _task("only-mentions", "UniOver Agent-spare", opens=f'//B "C:\\mine\\a.vbs" {launcher}'),
    ]
    listed, wrapper = pc.root / "tasks.json", pc.root / "tasks.ps1"
    listed.write_text(json.dumps(tasks), encoding="ascii")
    wrapper.write_text(TASKS, encoding="ascii")
    done = subprocess.run(  # noqa: S603 - system PowerShell with a stand-in for the scheduler
        [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(wrapper)],
        capture_output=True,
        text=True,
        env={
            **os.environ,
            "USERPROFILE": str(pc.profile),
            "LOCALAPPDATA": str(pc.local),
            "APPDATA": str(pc.roaming),
            "TEMP": str(pc.temp),
            "UNIOVER_TEST_ID": uuid.uuid4().hex,
            "UNIOVER_TEST_LOG": str(pc.log),
            "UNIOVER_TEST_TASKS": str(listed),
            "UNIOVER_TEST_SCRIPT": str(script),
        },
        timeout=90,
        stdin=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
        check=False,
    )
    assert done.returncode == 0, done.stdout + done.stderr
    ours = ("described", "opens-launcher", "spare")
    expected = [f"{verb}:{mark}" for verb in ("stop", "unregister") for mark in ours]
    assert sorted(pc.calls()) == sorted(expected)
