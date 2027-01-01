"""Closing the sign-in access counts both Firewall rules and can be repeated (ADR 0046).

Real: the functions of `install-desktop.ps1` and `install-prelogon.ps1` that look at the open parts,
close them and remove them, in the system PowerShell. Stand-ins: the Service Control Manager, the
Firewall, the files and the lock screen service. Nothing here needs Windows.
"""

import json
import os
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
pytestmark = pytest.mark.skipif(SHELL is None, reason="needs a PowerShell")

RULE = "UniOver-Prelogon-UDP-In"
ASIDE = RULE + ".previous"

HARNESS = r"""
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = $env:UNIOVER_TEST_ROOT
$cases = [IO.File]::ReadAllText((Join-Path $root 'cases.json')) | ConvertFrom-Json
$language = 'System.Management.Automation.Language'
$names = @('Get-PrelogonEntry', 'Get-PrelogonRule', 'Test-PrelogonOn', 'Close-Prelogon',
    'Test-PrelogonLeft', 'Close-PrelogonRule',
    'Uninstall-Desktop', 'Install-Desktop', 'Get-OpenParts', 'Disable-Prelogon',
    'Remove-PrelogonRule', 'Get-Leftovers', 'Uninstall-Prelogon', 'Get-PrelogonState',
    'Save-PrelogonState', 'Undo-Disable', 'Restore-Prelogon')
$PreviousSuffix = '.previous'
$text = foreach ($name in @('install-desktop.ps1', 'install-prelogon.ps1')) {
    $file = Join-Path $env:UNIOVER_TEST_TOOLS $name
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($file, [ref]$null, [ref]$null)
    # The names of the rules, as the scripts write them, and the functions.
    foreach ($one in $ast.EndBlock.Statements) {
        $kind = $one.GetType().FullName
        if ($kind -eq "$language.FunctionDefinitionAst") {
            if ($names -contains $one.Name) { $one.Extent.Text }
        } elseif ($one.Extent.Text -match '^\$(PrelogonRules|RuleName|RuleAside)\b.* = ') {
            $one.Extent.Text
        }
    }
}
$loaded = Join-Path $root 'functions.ps1'
[IO.File]::WriteAllText($loaded, ($text -join "`n"))
. $loaded

$ServiceName = 'UniOverPrelogon'; $DesktopService = 'UniOverDesktop'
$UnlockRetryMilliseconds = 1; $HelperLateExit = 4; $PrelogonFailedExit = 5
$UnlockDevice = ''; $UnlockKeys = ''
$DataParent = Join-Path $root 'data'; $DataRoot = Join-Path $DataParent 'prelogon'
$ProgramParent = Join-Path $root 'program'; $ProgramRoot = Join-Path $ProgramParent 'desktop'
$DataLogs = Join-Path $DataRoot 'logs'; $PrelogonFolder = 'prelogon'
$HelperLog = Join-Path $root 'no-helper.log'
$Calls = New-Object System.Collections.Generic.List[string]
function Write-Log([string]$Message) { $Calls.Add("log $Message") }
function Assert-Works([string]$Step) { if ($Broken -contains $Step) { throw "broken: $Step" } }
function Get-Service {
    [CmdletBinding()] param([string]$Name)
    Assert-Works 'service read'
    if ($Name -ne $ServiceName) { throw "unexpected service: $Name" }
    if ($Pc.start) { return [pscustomobject]@{ Status = $Pc.status; StartType = $Pc.start } }
    Write-Error "no service named $Name" -Category ObjectNotFound
}
function Get-CimInstance {
    Assert-Works 'service read'
    if (-not $Pc.start) { return }
    $start = if ($Pc.start -eq 'Automatic') { 'Auto' } else { $Pc.start }
    return [pscustomobject]@{ PathName = 'x'; State = $Pc.status; StartMode = $start }
}
function Get-PrelogonService { return Get-CimInstance }
function Set-ServiceStart([string]$Mode) {
    Assert-Works 'service start'
    $Pc.start = @{ auto = 'Automatic'; demand = 'Manual'; disabled = 'Disabled' }[$Mode]
}
function Stop-PresenceService { if ($Pc.start) { $Pc.status = 'Stopped' } }
function Start-PresenceService { $Pc.status = 'Running' }
function Set-ServiceBinary { }
function Remove-PresenceServiceEntry { $Pc.start = '' }
function Get-NetFirewallRule {
    [CmdletBinding()] param([string]$Name)
    Assert-Works 'rule read'
    if ($Pc.rules.ContainsKey($Name)) {
        return [pscustomobject]@{ Name = $Name; Enabled = [string]$Pc.rules[$Name] }
    }
    Write-Error "no rule named $Name" -Category ObjectNotFound
}
function Disable-NetFirewallRule {
    [CmdletBinding()] param([string]$Name)
    Assert-Works "disable $Name"
    if ($Pc.rules.ContainsKey($Name)) { $Pc.rules[$Name] = $false; return }
    Write-Error "no rule named $Name" -Category ObjectNotFound
}
function Enable-NetFirewallRule { [CmdletBinding()] param([string]$Name) $Pc.rules[$Name] = $true }
function Remove-NetFirewallRule {
    [CmdletBinding()] param([Parameter(ValueFromPipeline = $true)]$Rule)
    process { Assert-Works "remove $($Rule.Name)"; $Pc.rules.Remove($Rule.Name) }
}
function Restore-Files { }
function Get-SharedPython { }
function Assert-UnlockFile { }
function Test-DesktopService { return $true }
function Remove-PresenceFiles { }
function Uninstall-Presence { $Calls.Add('desktop uninstall') }
function Restore-UnlockPrevious { }
function Get-ServiceBinary { return 'x' }
function Install-PrelogonPart {
    # With a new credential the real one puts a closed rule in the place of the old one.
    if ($case.step -eq 'install-new') { $Pc.rules = @{ $RuleName = $false } }
    return $true
}
function Confirm-Helper { }
function Install-Presence {
    $open = @($Pc.rules.Keys | Where-Object { $Pc.rules[$_] }).Count
    $Calls.Add("desktop install, $open open rules")
    Assert-Works 'desktop'
}
# The real one starts the script below it, which runs these same functions and ends with a code.
function Invoke-PrelogonScript([string]$Do, [hashtable]$Values = @{}) {
    $Calls.Add("component $Do")
    $Previous = $Values['Previous']
    switch ($Do) {
        'disable' {
            if ($null -ne $Previous) { Save-PrelogonState }
            Disable-Prelogon
        }
        'restore' { Undo-Disable }
        'uninstall' { Uninstall-Prelogon }
        default { throw "unexpected action: $Do" }
    }
}

$results = @{}
foreach ($case in $cases) {
    $Pc = @{ start = $case.start; status = $case.status; rules = @{} }
    foreach ($one in $case.rules.PSObject.Properties) { $Pc.rules[$one.Name] = $one.Value }
    # Each attempt has its own failures; the state of the PC goes from one to the next.
    $results[$case.name] = @(foreach ($attempt in $case.attempts) {
        $Broken = @($attempt)
        $Calls.Clear()
        $ExitCode = 0
        try {
            $said = switch ($case.step) {
                'close' { Close-Prelogon }
                'uninstall' { Uninstall-Desktop }
                { $_ -like 'install*' } { Install-Desktop }
                'disable' { Disable-Prelogon }
            }
            $said = "ok$said"
        } catch { $said = 'failed: ' + $_.Exception.Message }
        @{
            said = $said; calls = @($Calls); start = $Pc.start; status = $Pc.status
            exit = $ExitCode
            rules = $Pc.rules.Clone()
        }
    })
}
[IO.File]::WriteAllText((Join-Path $root 'results.json'), (ConvertTo-Json $results -Depth 6))
"""

ON = {"start": "Automatic", "status": "Running", "rules": {RULE: True}}
OFF = {"start": "Disabled", "status": "Stopped", "rules": {RULE: False}}
GONE: dict[str, Any] = {"start": "", "status": "Stopped", "rules": {}}
LEFT = {"rules": {RULE: False, ASIDE: True}}
CASES: dict[str, dict[str, Any]] = {
    "close-rule-stays": ON | {"step": "close", "attempts": [[f"disable {RULE}"], []]},
    "close-aside-stays": ON | LEFT | {"step": "close", "attempts": [[f"disable {ASIDE}"], []]},
    "close-aside": OFF | LEFT | {"step": "close", "attempts": [[]]},
    "close-off": OFF | {"step": "close", "attempts": [[]]},
    "close-absent": GONE | {"step": "close", "attempts": [[]]},
    "close-no-service": GONE | {"rules": {RULE: True}, "step": "close", "attempts": [[]]},
    "close-rule-unreadable": OFF
    | {"rules": {RULE: True}, "step": "close", "attempts": [["rule read"], []]},
    "close-service-unreadable": ON | {"step": "close", "attempts": [["service read"], []]},
    "disable-aside": OFF | LEFT | {"step": "disable", "attempts": [[f"disable {ASIDE}"], []]},
    "remove-rule-stays": ON
    | {"step": "uninstall", "attempts": [[f"disable {RULE}", f"remove {RULE}"], []]},
    "remove-aside-stays": ON
    | LEFT
    | {"step": "uninstall", "attempts": [[f"disable {ASIDE}", f"remove {ASIDE}"], []]},
    "remove-closed-rule": GONE | {"rules": {ASIDE: False}, "step": "uninstall", "attempts": [[]]},
    "remove-absent": GONE | {"step": "uninstall", "attempts": [[]]},
    "remove-rule-unreadable": GONE
    | {"rules": {RULE: True}, "step": "uninstall", "attempts": [["rule read"], []]},
    "remove-service-unreadable": ON | {"step": "uninstall", "attempts": [["service read"], []]},
    "update-aside": OFF | LEFT | {"step": "install", "attempts": [[]]},
    "update-aside-fails": OFF | LEFT | {"step": "install", "attempts": [["desktop"]]},
    "update-on-fails": ON | {"step": "install", "attempts": [["desktop"]]},
    "update-off-fails": OFF | {"step": "install", "attempts": [["desktop"]]},
    "update-rule-unreadable": OFF | {"step": "install", "attempts": [["rule read"]]},
    "update-no-service": GONE | {"rules": {RULE: True}, "step": "install", "attempts": [[]]},
    "update-rule-stays": GONE
    | {"rules": {RULE: True}, "step": "install", "attempts": [[f"disable {RULE}"], []]},
    "update-rule-replaced": GONE
    | {"rules": {RULE: True}, "step": "install-new", "attempts": [[f"disable {RULE}"]]},
    "update-never-installed": GONE | {"step": "install", "attempts": [["rule read"]]},
}


@pytest.fixture(scope="module")
def ran(tmp_path_factory: pytest.TempPathFactory) -> dict[str, list[dict[str, Any]]]:
    """Every case in one PowerShell."""
    root = tmp_path_factory.mktemp("closing")
    cases = [{"name": name, **case} for name, case in CASES.items()]
    (root / "cases.json").write_text(json.dumps(cases), encoding="ascii")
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
    found: dict[str, list[dict[str, Any]]] = json.loads(
        (root / "results.json").read_text("utf-8-sig")
    )
    return found


def _closed(result: dict[str, Any]) -> bool:
    service = (result["start"] or "Disabled", result["status"])
    return service == ("Disabled", "Stopped") and not any(result["rules"].values())


def _steps(result: dict[str, Any]) -> list[str]:
    return [call for call in result["calls"] if not call.startswith("log")]


@pytest.mark.parametrize("name", ["close-rule-stays", "close-aside-stays"])
def test_closing_again_finishes_what_the_first_time_left(
    ran: dict[str, list[dict[str, Any]]], name: str
) -> None:
    first, second = ran[name]
    assert "repita" in first["said"]
    assert (first["start"], first["status"]) == ("Disabled", "Stopped")
    assert not _closed(first)
    assert second["said"] == "ok"
    assert _closed(second)


@pytest.mark.parametrize("name", ["close-aside", "close-no-service"])
def test_a_rule_alone_is_an_open_part(ran: dict[str, list[dict[str, Any]]], name: str) -> None:
    (result,) = ran[name]
    assert result["said"] == "ok"
    assert _steps(result) == ["component disable"]
    assert _closed(result)


@pytest.mark.parametrize("name", ["close-rule-unreadable", "close-service-unreadable"])
def test_a_state_that_cannot_be_read_counts_as_open(
    ran: dict[str, list[dict[str, Any]]], name: str
) -> None:
    first, second = ran[name]
    assert "repita" in first["said"]
    assert _steps(first) == ["component disable"]
    assert not any(first["rules"].values())  # closed by name, even without reading it
    assert second["said"] == "ok"
    assert _closed(second)


@pytest.mark.parametrize("name", ["close-off", "close-absent"])
def test_nothing_open_asks_for_nothing(ran: dict[str, list[dict[str, Any]]], name: str) -> None:
    (result,) = ran[name]
    assert (result["said"], result["calls"]) == ("ok", [])


def test_disable_names_the_rule_put_aside_while_it_is_open(
    ran: dict[str, list[dict[str, Any]]],
) -> None:
    first, second = ran["disable-aside"]
    assert first["said"].startswith("failed: a regra do Firewall continua ativada")
    assert second["said"] == "ok"
    assert _closed(second)


@pytest.mark.parametrize("name", ["remove-rule-stays", "remove-aside-stays"])
def test_removing_again_takes_the_rule_the_first_time_left(
    ran: dict[str, list[dict[str, Any]]], name: str
) -> None:
    first, second = ran[name]
    assert first["said"].startswith("failed: ")
    assert first["start"] == ""  # the service is gone: only the rule tells there is more
    assert _steps(first) == ["component uninstall"]
    assert second["said"] == "ok"
    assert second["rules"] == {}
    assert _steps(second) == ["component uninstall", "desktop uninstall"]


@pytest.mark.parametrize("name", ["remove-rule-unreadable", "remove-service-unreadable"])
def test_the_removal_does_not_take_an_unreadable_state_as_gone(
    ran: dict[str, list[dict[str, Any]]], name: str
) -> None:
    first, second = ran[name]
    assert first["said"].startswith("failed: ")
    assert _steps(first) == ["component uninstall"]
    assert second["said"] == "ok"
    assert second["rules"] == {}


def test_the_removal_takes_a_closed_rule_too(ran: dict[str, list[dict[str, Any]]]) -> None:
    (result,) = ran["remove-closed-rule"]
    assert (result["said"], result["rules"]) == ("ok", {})
    assert _steps(ran["remove-absent"][0]) == ["desktop uninstall"]


@pytest.mark.parametrize("name", ["update-aside", "update-no-service"])
def test_an_update_closes_a_rule_that_was_left_open(
    ran: dict[str, list[dict[str, Any]]], name: str
) -> None:
    (result,) = ran[name]
    assert result["said"] == "ok"
    assert _steps(result) == ["component disable", "desktop install, 0 open rules"]
    assert result["exit"] == 0
    assert _closed(result)


def test_a_rule_that_stays_without_the_service_is_told_by_the_installation(
    ran: dict[str, list[dict[str, Any]]],
) -> None:
    first, second = ran["update-rule-stays"]
    assert (first["said"], first["exit"]) == ("ok", elevated_inputs.EXIT_PRELOGON_FAILED)
    assert _steps(first) == ["component disable", "desktop install, 1 open rules"]
    assert (second["said"], second["exit"]) == ("ok", 0)
    assert _closed(second)
    (replaced,) = ran["update-rule-replaced"]  # the state at the end decides
    assert (replaced["said"], replaced["exit"]) == ("ok", 0)


def test_a_failed_update_never_opens_more_than_there_was(
    ran: dict[str, list[dict[str, Any]]],
) -> None:
    (on,), (off,), (aside,) = (ran[f"update-{name}-fails"] for name in ("on", "off", "aside"))
    for result in (on, off, aside):
        assert result["said"] == "failed: broken: desktop"
    assert (on["start"], on["status"], on["rules"]) == ("Automatic", "Running", {RULE: True})
    assert _closed(off)
    assert _steps(off) == ["desktop install, 0 open rules"]
    assert _closed(aside)  # the leftover of an earlier run does not open again


def test_an_unreadable_rule_stops_only_the_update_of_a_pc_with_the_component(
    ran: dict[str, list[dict[str, Any]]],
) -> None:
    (stopped,) = ran["update-rule-unreadable"]
    assert stopped["said"].startswith("failed: ")
    assert _steps(stopped) == ["component disable"]
    (without,) = ran["update-never-installed"]
    assert (without["said"], without["exit"]) == ("ok", elevated_inputs.EXIT_PRELOGON_FAILED)
    assert _steps(without)[-1].startswith("desktop install")
