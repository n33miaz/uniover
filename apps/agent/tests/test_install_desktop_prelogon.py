"""The sign-in access inside `install-desktop.ps1` and `unlock-trust.ps1` (ADR 0046).

Real: the functions that decide when `install-prelogon.ps1` runs and what its end means, in the
system PowerShell. Stand-ins: that script (it records its values and keeps the mode in `$Pc`), the
Service Control Manager, the lock file, the window and the lock screen service. Nothing here needs
Windows: elsewhere the cases run in PowerShell 7.
"""

import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import elevated_inputs
from uniover_agent.adapters.presence_elevation import powershell_path

TOOLS = Path(__file__).resolve().parents[1] / "tools"
SHELL = str(powershell_path()) if sys.platform == "win32" else shutil.which("pwsh")
needs_powershell = pytest.mark.skipif(SHELL is None, reason="needs a PowerShell")

HARNESS = r"""
$ErrorActionPreference = 'Stop'
$root = $env:UNIOVER_TEST_ROOT
$cases = [IO.File]::ReadAllText((Join-Path $root 'cases.json')) | ConvertFrom-Json
$kind = [System.Management.Automation.Language.FunctionDefinitionAst]
$wanted = @{
    'install-desktop.ps1' = @('Get-PrelogonEntry', 'Get-PrelogonRule', 'Test-PrelogonOn',
        'Test-PrelogonLeft', 'Invoke-PrelogonScript', 'Install-PrelogonPart', 'Close-Prelogon',
        'Uninstall-Desktop', 'Install-Desktop')
    'unlock-trust.ps1' = @('Invoke-UnlockTrust', 'Expand-UnlockText')
}
$text = foreach ($name in $wanted.Keys) {
    $file = Join-Path $env:UNIOVER_TEST_TOOLS $name
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($file, [ref]$null, [ref]$null)
    foreach ($fn in $ast.FindAll({ param($n) $n -is $kind }, $true)) {
        if ($wanted[$name] -contains $fn.Name) { $fn.Extent.Text }
    }
}
# In a file of its own, so that `$PSScriptRoot` is the folder of the stand-in.
$loaded = Join-Path $root 'functions.ps1'
[IO.File]::WriteAllText($loaded, ($text -join "`n"))
. $loaded

$WriteRights = 0; $TrustedOwners = @(); $ServiceWaitSeconds = 7; $HelperLateExit = 4
$PrelogonFailedExit = 5; $UnlockMaxWrong = 5; $PrelogonRules = @('rule', 'aside')
$HelperLog = Join-Path $root 'no-helper.log'
$Calls = New-Object System.Collections.Generic.List[string]
function Test-ReparsePoint([string]$Path) { return [bool]$case.link }
function Test-OpenToOthers([string]$Path) { return [bool]$case.open }
function Write-Log([string]$Message) { $Calls.Add("log $Message") }
function Get-Service {
    [CmdletBinding()] param([string]$Name)
    if ($Name -ne 'UniOverPrelogon') { throw "unexpected service: $Name" }
    if ($case.unreadable) { Write-Error 'the query failed'; return }
    if ($Pc.mode) {
        $on = $Pc.mode -eq 'on'
        return [pscustomobject]@{
            Status = $(if ($on) { 'Running' } else { 'Stopped' })
            StartType = $(if ($on) { 'Automatic' } else { 'Disabled' })
        }
    }
    Write-Error "no service named $Name" -Category ObjectNotFound
}
function Get-NetFirewallRule {
    [CmdletBinding()] param([string]$Name)
    Write-Error "no rule named $Name" -Category ObjectNotFound
}
function Restore-UnlockPrevious { }
function Get-ServiceBinary { if (-not $case.first) { 'python.exe' } }
function Install-Presence {
    $Calls.Add('desktop install, mode ' + $Pc.mode)
    if ($case.fail -eq 'desktop') { throw 'the desktop failed' }
}
function Uninstall-Presence { $Calls.Add('desktop uninstall') }
function Confirm-Helper { if ($case.fail -eq 'helper') { throw 'no helper' } }
function Invoke-FirstUnlock {
    $Calls.Add('window')
    if ($case.fail -eq 'window') { throw 'the service did not come back' }
}
function Test-Elevated { return $true }
function Get-ServicePython { return 'python.exe' }
function New-UnlockAttempt { return @{ Accepted = $true; Wrong = 0; Device = 'pc'; Keys = @('k') } }
function New-UnlockWindow { return @{ Confirmed = -not $case.declined } }
function Show-UnlockWindow { }
function Show-UnlockMessage([string]$Text) { $Calls.Add("message $Text") }
function Clear-UnlockFile {
    if ($case.fail -eq 'lock') { throw 'the lock stayed' }
    $Calls.Add('lock cleared')
}
function Set-UnlockFile { $Calls.Add('lock set') }

$results = @{}
foreach ($case in $cases) {
    $Calls.Clear()
    $ExitCode = 0
    $Pc = @{ mode = $case.mode }
    $DataParent = Join-Path $root 'data'
    Remove-Item -LiteralPath $DataParent -Recurse -Force -ErrorAction SilentlyContinue
    [void](New-Item -ItemType Directory -Path $DataParent)
    if ($case.trace) { [IO.File]::WriteAllText((Join-Path $DataParent $case.trace), '') }
    $neighbor = Join-Path $root 'install-prelogon.ps1'
    Remove-Item -LiteralPath $neighbor -Force -ErrorAction SilentlyContinue
    if (-not $case.missing) { Copy-Item (Join-Path $root 'stand-in.ps1') $neighbor }
    $PrelogonHandoff = $case.handoff; $PrelogonApi = 'https://api.test'; $PrelogonAgent = 'sala'
    $UnlockDevice = 'pc'; $UnlockKeys = 'k'; $Device = ''; $Keys = ''; $Lock = $case.lock
    if ($Lock -eq 'on') { $Device = 'pc'; $Keys = 'k' }
    $result = 'ok'
    try {
        switch ($case.step) {
            'install' { Install-Desktop }
            'uninstall' { Uninstall-Desktop }
            'lock' { $result = 'exit ' + (Invoke-UnlockTrust) }
        }
    } catch { $result = 'failed: ' + $_.Exception.Message }
    $results[$case.name] = @{
        result = $result; calls = @($Calls); mode = $Pc.mode; exit = $ExitCode
    }
}
[IO.File]::WriteAllText((Join-Path $root 'results.json'), (ConvertTo-Json $results -Depth 4))
"""

# Like the real one: `install` always ends off, `restore` returns what `disable` saved, `exit`
# carries the result.
STAND_IN = r"""
param([string]$Action, [string]$Handoff = '', [string]$ApiUrl = '', [string]$AgentId = '',
    [int]$ServiceWaitSeconds = 30, [hashtable]$Previous = $null)
$Calls.Add("component $Action $Handoff $ApiUrl $AgentId $ServiceWaitSeconds".Trim())
if ($Action -eq 'disable' -and $null -ne $Previous) { $Previous.mode = $Pc.mode }
if ($case.fail -contains $Action -or $case.failComponent -eq $Action) { exit 1 }
$Pc.mode = switch ($Action) {
    'enable' { 'on' } 'restore' { $Previous.mode } 'uninstall' { $null } default { 'off' }
}
exit 0
"""
PIPE = r"\\.\pipe\uniover-presence-x"
GIVEN = f"component install {PIPE} https://api.test sala 7"
PLAIN = "component install    7"
CASES: dict[str, dict[str, Any]] = {
    "new": {"handoff": PIPE, "first": True},
    "new-without-credential": {"first": True},
    "update-on": {"handoff": PIPE, "mode": "on"},
    "update-without-credential": {"mode": "on"},
    "update-off": {"handoff": PIPE, "mode": "off"},
    "desktop-fails-on": {"handoff": PIPE, "mode": "on", "fail": "desktop"},
    "desktop-fails-off": {"handoff": PIPE, "mode": "off", "fail": "desktop"},
    "disable-fails": {"mode": "on", "failComponent": "disable"},
    "component-fails": {"handoff": PIPE, "first": True, "failComponent": "install"},
    "component-fails-and-window": {
        "handoff": PIPE,
        "first": True,
        "failComponent": "install",
        "fail": "window",
    },
    "component-fails-and-helper": {
        "handoff": PIPE,
        "failComponent": "install",
        "fail": "helper",
    },
    "open-script": {"handoff": PIPE, "first": True, "open": True},
    "linked-script": {"handoff": PIPE, "first": True, "link": True},
    "missing-script": {"handoff": PIPE, "first": True, "missing": True},
    "unreadable": {"handoff": PIPE, "unreadable": True},
    "remove": {"step": "uninstall", "mode": "on"},
    "remove-without-component": {"step": "uninstall"},
    "remove-what-a-failure-left": {"step": "uninstall", "trace": "prelogon-install.log"},
    "remove-the-credential-alone": {"step": "uninstall", "trace": "prelogon"},
    "remove-fails": {"step": "uninstall", "mode": "on", "failComponent": "uninstall"},
    "lock-off": {"step": "lock", "lock": "off", "mode": "on"},
    "lock-off-mode-off": {"step": "lock", "lock": "off", "mode": "off"},
    "lock-off-without-component": {"step": "lock", "lock": "off"},
    "lock-off-declined": {"step": "lock", "lock": "off", "mode": "on", "declined": True},
    "lock-off-fails": {"step": "lock", "lock": "off", "mode": "on", "fail": "lock"},
    "lock-off-service-stays": {
        "step": "lock",
        "lock": "off",
        "mode": "on",
        "failComponent": "disable",
    },
    "new-keys": {"step": "lock", "lock": "on", "mode": "on"},
}
DEFAULTS = {
    "step": "install",
    "mode": None,
    "handoff": "",
    "first": False,
    "fail": "",
    "failComponent": "",
    "open": False,
    "link": False,
    "missing": False,
    "unreadable": False,
    "trace": "",
    "lock": "",
    "declined": False,
}


@pytest.fixture(scope="module")
def ran(tmp_path_factory: pytest.TempPathFactory) -> dict[str, dict[str, Any]]:
    """Every case in one PowerShell."""
    root = tmp_path_factory.mktemp("prelogon")
    cases = [{**DEFAULTS, "name": name, **case} for name, case in CASES.items()]
    (root / "cases.json").write_text(json.dumps(cases), encoding="ascii")
    (root / "stand-in.ps1").write_text(STAND_IN, encoding="ascii")
    (root / "harness.ps1").write_text(HARNESS, encoding="ascii")
    assert SHELL
    done = subprocess.run(  # noqa: S603 - the system PowerShell with the test's own script
        [SHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(root / "harness.ps1")],
        env={k: v for k, v in os.environ.items() if k.upper() != "PSMODULEPATH"}
        | {"UNIOVER_TEST_ROOT": str(root), "UNIOVER_TEST_TOOLS": str(TOOLS)},
        capture_output=True,
        encoding="utf-8",
        errors="replace",
        timeout=110,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        check=False,
    )
    assert done.returncode == 0, done.stdout + done.stderr
    found: dict[str, dict[str, Any]] = json.loads((root / "results.json").read_text("utf-8-sig"))
    return found


def _steps(result: dict[str, Any]) -> list[str]:
    return [call for call in result["calls"] if not call.startswith(("log", "message"))]


@needs_powershell
def test_a_new_install_brings_the_component_turned_off(ran: dict[str, dict[str, Any]]) -> None:
    result = ran["new"]
    assert (result["result"], result["exit"], result["mode"]) == ("ok", 0, "off")
    assert _steps(result) == ["desktop install, mode ", GIVEN, "window"]


@needs_powershell
def test_without_a_credential_nothing_new_is_installed(ran: dict[str, dict[str, Any]]) -> None:
    result = ran["new-without-credential"]
    assert (result["result"], result["exit"], result["mode"]) == ("ok", 0, None)
    assert _steps(result) == ["desktop install, mode ", "window"]


@needs_powershell
@pytest.mark.parametrize(
    ("name", "install"), [("update-on", GIVEN), ("update-without-credential", PLAIN)]
)
def test_an_update_closes_the_mode_first_and_leaves_it_off(
    ran: dict[str, dict[str, Any]], name: str, install: str
) -> None:
    result = ran[name]
    assert (result["result"], result["mode"]) == ("ok", "off")
    steps = [re.sub(" +", " ", step) for step in _steps(result)]
    install = re.sub(" +", " ", install)
    assert steps == ["component disable 7", "desktop install, mode off", install]


@needs_powershell
def test_an_update_with_the_mode_off_does_not_close_it_again(
    ran: dict[str, dict[str, Any]],
) -> None:
    assert _steps(ran["update-off"]) == ["desktop install, mode off", GIVEN]


@needs_powershell
def test_a_failed_desktop_install_brings_the_mode_back(ran: dict[str, dict[str, Any]]) -> None:
    result = ran["desktop-fails-on"]
    assert (result["result"], result["mode"]) == ("failed: the desktop failed", "on")
    assert _steps(result)[-1].startswith("component restore")
    off = ran["desktop-fails-off"]
    assert (off["result"], off["mode"]) == ("failed: the desktop failed", "off")
    assert _steps(off) == ["desktop install, mode off"]


@needs_powershell
def test_a_mode_that_does_not_close_stops_the_update(ran: dict[str, dict[str, Any]]) -> None:
    result = ran["disable-fails"]
    assert result["result"].startswith("failed: tela de entrada: disable falhou")
    assert not any(step.startswith("desktop") for step in _steps(result))
    assert result["mode"] == "on"


@needs_powershell
def test_a_failed_component_keeps_the_desktop_and_has_its_own_code(
    ran: dict[str, dict[str, Any]],
) -> None:
    result = ran["component-fails"]
    assert result["result"] == "ok"
    assert result["exit"] == elevated_inputs.EXIT_PRELOGON_FAILED
    assert "window" in _steps(result)
    # A worse end is not hidden behind that code.
    assert ran["component-fails-and-window"]["result"].startswith("failed: ")
    assert ran["component-fails-and-window"]["exit"] == 0
    assert ran["component-fails-and-helper"]["exit"] == elevated_inputs.EXIT_HELPER_LATE


@needs_powershell
@pytest.mark.parametrize("name", ["open-script", "linked-script", "missing-script"])
def test_a_script_that_cannot_be_trusted_never_runs(
    ran: dict[str, dict[str, Any]], name: str
) -> None:
    result = ran[name]
    assert result["exit"] == elevated_inputs.EXIT_PRELOGON_FAILED
    assert not any(step.startswith("component") for step in _steps(result))


@needs_powershell
def test_an_unreadable_state_is_not_taken_as_off(ran: dict[str, dict[str, Any]]) -> None:
    assert ran["unreadable"]["result"].startswith("failed: ")
    assert _steps(ran["unreadable"]) == []


@needs_powershell
@pytest.mark.parametrize(
    "name", ["remove", "remove-what-a-failure-left", "remove-the-credential-alone"]
)
def test_the_removal_takes_the_component_first(ran: dict[str, dict[str, Any]], name: str) -> None:
    steps = _steps(ran[name])
    assert ran[name]["result"] == "ok"
    assert [step.split("  ")[0] for step in steps] == ["component uninstall", "desktop uninstall"]


@needs_powershell
def test_the_removal_without_the_component_does_not_call_it(
    ran: dict[str, dict[str, Any]],
) -> None:
    assert _steps(ran["remove-without-component"]) == ["desktop uninstall"]


@needs_powershell
def test_a_component_that_stays_holds_the_removal(ran: dict[str, dict[str, Any]]) -> None:
    result = ran["remove-fails"]
    assert result["result"].startswith("failed: tela de entrada: uninstall falhou")
    assert "desktop uninstall" not in result["calls"]


@needs_powershell
def test_turning_the_lock_off_or_changing_its_keys_closes_the_mode(
    ran: dict[str, dict[str, Any]],
) -> None:
    for name, lock in (("lock-off", "lock cleared"), ("new-keys", "lock set")):
        assert (ran[name]["result"], ran[name]["mode"]) == ("exit 0", "off")
        steps = [re.sub(" +", " ", step) for step in _steps(ran[name])]
        assert steps == [lock, "component disable 7"]
    for name in ("lock-off-mode-off", "lock-off-without-component"):
        assert _steps(ran[name]) == ["lock cleared"]


@needs_powershell
def test_a_lock_that_did_not_change_leaves_the_mode(ran: dict[str, dict[str, Any]]) -> None:
    assert ran["lock-off-declined"]["result"] == "exit 2"
    assert ran["lock-off-fails"]["result"] == "failed: the lock stayed"
    for name in ("lock-off-declined", "lock-off-fails"):
        assert ran[name]["mode"] == "on"


@needs_powershell
def test_a_service_that_stays_is_told_with_the_lock_off(ran: dict[str, dict[str, Any]]) -> None:
    result = ran["lock-off-service-stays"]
    assert result["result"] == "exit 0"
    (message,) = [call for call in result["calls"] if call.startswith("message")]
    assert "foi desligada." in message
    assert "não foi desligado por inteiro" in message
    (plain,) = [call for call in ran["lock-off"]["calls"] if call.startswith("message")]
    assert plain.endswith("foi desligada.")


def test_the_script_runs_these_steps_with_the_codes_of_the_agent() -> None:
    text = (TOOLS / "install-desktop.ps1").read_text(encoding="ascii")
    assert "{ Install-Desktop } else { Uninstall-Desktop }" in text
    assert f"$PrelogonFailedExit = {elevated_inputs.EXIT_PRELOGON_FAILED} " in text
    taken = (TOOLS / "install-prelogon.ps1").read_text(encoding="ascii").split("\n)\n")[0]
    for name in ("Handoff", "ApiUrl", "AgentId"):
        assert f"[string]${name} = ''" in taken
