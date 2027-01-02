"""Turning the sign-in access on and off in `unlock-trust.ps1` and `install-desktop.ps1` (ADR 0046).

Real: the order of the steps, the lock file and how it comes back, in the system PowerShell.
Stand-ins: `install-prelogon.ps1` (it records its values and keeps the mode in `$Pc`), elevation,
the window, the lock screen service and its Python. The file is opened without its access list,
which only exists on Windows: test_install_unlock_step_*.py covers it. Nothing here needs Windows.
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

from uniover_agent.adapters.presence_elevation import powershell_path

TOOLS = Path(__file__).resolve().parents[1] / "tools"
SHELL = str(powershell_path()) if sys.platform == "win32" else shutil.which("pwsh")
needs_powershell = pytest.mark.skipif(SHELL is None, reason="needs a PowerShell")

HARNESS = r"""
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = $env:UNIOVER_TEST_ROOT
$cases = [IO.File]::ReadAllText((Join-Path $root 'cases.json')) | ConvertFrom-Json
$kind = [System.Management.Automation.Language.FunctionDefinitionAst]
$wanted = @{
    'install-desktop.ps1' = @('Get-PrelogonEntry', 'Invoke-PrelogonScript', 'Set-UnlockFile',
        'Clear-PrelogonField', 'Edit-UnlockFile', 'Undo-UnlockEdit', 'Restore-UnlockPrevious',
        'Get-DataEntry', 'Invoke-FileStep', 'Test-FileInUse')
    'unlock-trust.ps1' = @('Invoke-UnlockTrust', 'Invoke-PrelogonSwitch', 'Expand-UnlockText',
        'Show-UnlockFailure')
}
$found = 0
$text = foreach ($name in $wanted.Keys) {
    $file = Join-Path $env:UNIOVER_TEST_TOOLS $name
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($file, [ref]$null, [ref]$null)
    foreach ($fn in $ast.FindAll({ param($n) $n -is $kind }, $true)) {
        if ($wanted[$name] -contains $fn.Name) { $fn.Extent.Text; $found++ }
    }
}
if ($found -ne 14) { throw "only $found functions" }
$text = $text -join "`n"
$stream = '(?m)New-Object System\.IO\.FileStream\(\$new, .*$'
if ([regex]::Matches($text, $stream).Count -ne 1) { throw 'the new file is opened another way' }
$text = [regex]::Replace($text, $stream, '[IO.File]::Create($new)')
# In a file of its own, so that `$PSScriptRoot` is the folder of the stand-in.
$loaded = Join-Path $root 'functions.ps1'
[IO.File]::WriteAllText($loaded, $text)
. $loaded

$WriteRights = 0; $TrustedOwners = @(); $ServiceWaitSeconds = 7
$UnlockMaxWrong = 5; $UnlockTries = 2; $UnlockRetryMilliseconds = 1
$UnlockName = 'unlock.json'; $UnlockNew = 'unlock.json.new'
$UnlockPrevious = 'unlock.json.previous'
$UnlockCheck = 'check'; $UnlockMove = 'move'; $UnlockKeep = 'keep'; $RangesCheck = 'ranges'
$PrelogonLeftExit = 6
$Calls = New-Object System.Collections.Generic.List[string]
function Test-ReparsePoint { return $false }
function Test-OpenToOthers { return $false }
function Assert-TrustedFolder { }
function Write-Log([string]$Message) { $Calls.Add("log $Message") }
function Test-Elevated { return $case.fail -ne 'not-elevated' }
function Get-ServicePython { return 'python.exe' }
function Get-Service {
    [CmdletBinding()] param([string]$Name)
    if ($Name -ne 'UniOverPrelogon') { throw "unexpected service: $Name" }
    if ($Pc.mode) { return [pscustomobject]@{ Status = 'any' } }
    Write-Error "no service named $Name" -Category ObjectNotFound
}
function Get-PresenceService { return [pscustomobject]@{ Status = 'Running' } }
function Set-ServiceStart { }
function Stop-PresenceService { $Calls.Add('desktop stop') }
function Start-PresenceService {
    $Calls.Add('desktop start')
    $Pc.starts++
    if ($case.fail -eq 'start' -and $Pc.starts -eq 1) { throw 'the service did not start' }
}
function Wait-HelperLoaded { }
function Remove-DataFile([string]$Path) {
    if (Test-Path -LiteralPath $Path) { [IO.File]::Delete($Path) }
}
function Invoke-ServicePython([string]$What, [string]$Code, [string[]]$Arguments) {
    switch ($Code) {
        'check' {
            if ($Arguments[1] -eq $UnlockName -and $case.untrusted) { throw 'not trusted' }
            $read = Join-Path $Arguments[0] $Arguments[1]
            $read = [IO.File]::ReadAllText($read) | ConvertFrom-Json
            if (-not $read.device -or -not $read.keys) { throw 'not a lock' }
        }
        'keep' { [void](New-Item -ItemType HardLink -Path $Arguments[1] -Value $Arguments[0]) }
        'move' {
            if ($case.fail -eq 'undo' -and $Arguments[0].EndsWith('.previous')) { throw 'stuck' }
            Move-Item -LiteralPath $Arguments[0] -Destination $Arguments[1] -Force
        }
        'ranges' {
            $Calls.Add("ranges $($Arguments[0])")
            if ($case.fail -eq 'ranges') { throw 'a refused range' }
        }
        default { throw "unexpected code: $Code" }
    }
}
function New-UnlockAttempt([string]$Device, [string[]]$Candidates) {
    return @{ Accepted = $false; Wrong = 0; Device = $Device; Keys = $Candidates }
}
function New-UnlockWindow($Attempt) { return @{ Confirmed = $false; Attempt = $Attempt } }
function Show-UnlockWindow($Window) {
    $Calls.Add('window')
    switch ($case.person) {
        'right' { $Window.Attempt.Accepted = $true; $Window.Confirmed = $true }
        'wrong' { $Window.Attempt.Wrong = 5 }
        'skipped' { $Window.Confirmed = $true }
    }
}
function Show-UnlockMessage([string]$Text) {
    $Calls.Add("message $Text")
    if ($case.fail -eq 'message') { throw 'no desktop' }
}

$results = @{}
foreach ($case in $cases) {
    $Calls.Clear()
    $UnlockProblem = ''
    $Pc = @{ mode = $case.mode; rule = $case.rule; starts = 0 }
    $DataParent = Join-Path $root 'data'; $DataRoot = Join-Path $DataParent 'desktop'
    $DataLogs = Join-Path $DataRoot 'logs'; $HelperLog = Join-Path $DataLogs 'none.log'
    Remove-Item -LiteralPath $DataParent -Recurse -Force -ErrorAction SilentlyContinue
    [void](New-Item -ItemType Directory -Path $DataLogs)
    $file = Join-Path $DataRoot $UnlockName
    $old = [DateTime]::new(2001, 2, 3, 0, 0, 0, [DateTimeKind]::Utc)
    if ($case.file) {
        [IO.File]::WriteAllText($file, $case.file)
        [IO.File]::SetLastWriteTimeUtc($file, $old)
    }
    $Lock = $case.lock; $Device = ''; $Keys = ''
    $PrelogonHandoff = ''; $PrelogonApi = ''; $PrelogonAgent = ''; $PrelogonRanges = $case.ranges
    if ($Lock -eq 'prelogon-on') {
        $Device = 'pc-sala'; $Keys = 'k1,k2'; $PrelogonHandoff = $case.handoff
        $PrelogonApi = 'https://api.test'; $PrelogonAgent = $case.agent
    }
    try { $result = 'exit ' + (Invoke-PrelogonSwitch) } catch {
        $result = 'failed: ' + $_.Exception.Message
    }
    # Windows PowerShell writes the empty result of an `if` as `{}`, not as null.
    $left = $null
    if (Test-Path -LiteralPath $file) { $left = [IO.File]::ReadAllText($file) }
    $results[$case.name] = @{
        result = $result; calls = @($Calls); mode = $Pc.mode; rule = $Pc.rule; file = $left
        same = $left -and [IO.File]::GetLastWriteTimeUtc($file) -eq $old
        names = @(Get-ChildItem -LiteralPath $DataRoot -File | ForEach-Object { $_.Name })
    }
}
[IO.File]::WriteAllText((Join-Path $root 'results.json'), (ConvertTo-Json $results -Depth 4))
"""

# Like the real one: `install` ends off, `enable` needs the lock with the field in place, and
# `disable` closes the rule with or without the service.
STAND_IN = r"""
param([string]$Action, [string]$Handoff = '', [string]$ApiUrl = '', [string]$AgentId = '',
    [string]$ExtraRanges = '', [int]$ServiceWaitSeconds = 30)
$lock = Join-Path $DataRoot $UnlockName
$field = (Test-Path -LiteralPath $lock) -and
    [IO.File]::ReadAllText($lock).Contains('"prelogon":true')
$Calls.Add("component $Action [$Handoff $ApiUrl $AgentId $ExtraRanges] field $field")
if ($case.failComponent -contains $Action) { exit 1 }
$Pc.rule = $Action -eq 'enable'
if ($Action -eq 'disable' -and -not $Pc.mode) { exit 0 }
$Pc.mode = if ($Action -eq 'enable') { 'on' } else { 'off' }
exit 0
"""
PIPE = r"\\.\pipe\uniover-presence-x"
LOCK = '{ "device": "pc-sala",  "keys": ["k0"] }'
LOCK_ON = '{"device":"pc-sala","keys":["k0"],"prelogon":true}'
LOCK_OFF = {"device": "pc-sala", "keys": ["k0"]}
NEW = {"device": "pc-sala", "keys": ["k1", "k2"], "prelogon": True}
OFF: dict[str, Any] = {"lock": "prelogon-off"}
CASES: dict[str, dict[str, Any]] = {
    "on": {},
    "on-with-the-lock": {"file": LOCK, "mode": "off"},
    "on-again": {"file": LOCK_ON, "mode": "on"},
    "on-with-ranges": {"ranges": "10.8.0.0/24,10.9.0.0/24"},
    "on-without-a-message": {"fail": "message"},
    "closed": {"person": "closed", "file": LOCK, "mode": "off"},
    "closed-when-on": {"person": "closed", "file": LOCK_ON, "mode": "on"},
    "wrong": {"person": "wrong", "file": LOCK},
    "wrong-when-on": {"person": "wrong", "file": LOCK_ON, "mode": "on"},
    "not-checked": {"person": "skipped", "file": LOCK},
    "no-handoff": {"handoff": "", "file": LOCK},
    "other-pc": {"agent": "pc-other", "file": LOCK},
    "bad-ranges": {"ranges": "0.0.0.0/0", "fail": "ranges", "file": LOCK},
    "start-fails": {"file": LOCK, "fail": "start"},
    "install-fails": {"file": LOCK, "mode": "off", "failComponent": ["install"]},
    "install-fails-without-a-lock": {"failComponent": ["install"]},
    "enable-fails": {"file": LOCK, "failComponent": ["enable"]},
    "enable-fails-when-on": {"file": LOCK_ON, "mode": "on", "failComponent": ["enable"]},
    "nothing-closes": {"file": LOCK, "failComponent": ["enable", "disable"]},
    "undo-fails": {"file": LOCK, "fail": "undo", "failComponent": ["enable"]},
    "untrusted-lock": {**OFF, "file": LOCK_ON, "untrusted": True, "mode": "on"},
    "not-elevated": {"fail": "not-elevated", "file": LOCK_ON, "mode": "on"},
    "off": {**OFF, "file": LOCK_ON, "mode": "on"},
    "off-again": {**OFF, "file": LOCK, "mode": "off"},
    "off-without-anything": OFF,
    "off-rule-alone": {**OFF, "rule": True},
    "off-rule-alone-stays": {**OFF, "rule": True, "failComponent": ["disable"]},
    "off-service-stays": {**OFF, "file": LOCK_ON, "mode": "on", "failComponent": ["disable"]},
    "off-start-fails": {**OFF, "file": LOCK_ON, "mode": "on", "fail": "start"},
}
DEFAULTS: dict[str, Any] = {
    "lock": "prelogon-on",
    "mode": None,
    "rule": False,
    "file": "",
    "person": "right",
    "ranges": "",
    "handoff": PIPE,
    "agent": "pc-sala",
    "fail": "",
    "failComponent": [],
    "untrusted": False,
}
Ran = dict[str, dict[str, Any]]


@pytest.fixture(scope="module")
def ran(tmp_path_factory: pytest.TempPathFactory) -> Ran:
    """Every case in one PowerShell."""
    root = tmp_path_factory.mktemp("switch")
    cases = [{**DEFAULTS, "name": name, **case} for name, case in CASES.items()]
    (root / "cases.json").write_text(json.dumps(cases), encoding="ascii")
    (root / "install-prelogon.ps1").write_text(STAND_IN, encoding="ascii")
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
    found: Ran = json.loads((root / "results.json").read_text("utf-8-sig"))
    return found


def _steps(result: dict[str, Any], *kinds: str) -> list[str]:
    return [call for call in result["calls"] if call.startswith(kinds)]


def _said(result: dict[str, Any], kind: str) -> str:
    return "\n".join(_steps(result, kind))


@needs_powershell
@pytest.mark.parametrize("name", ["on", "on-with-the-lock", "on-again"])
def test_on_writes_the_lock_and_then_installs_and_enables(ran: Ran, name: str) -> None:
    result = ran[name]
    assert (result["result"], result["mode"]) == ("exit 0", "on")
    assert json.loads(result["file"]) == NEW
    assert result["names"] == ["unlock.json"]
    assert _steps(result, "window", "component") == [
        "window",
        f"component install [{PIPE} https://api.test pc-sala ] field True",
        "component enable [   ] field True",
    ]
    assert "est\u00e1 ligado" in _said(result, "message")


@needs_powershell
def test_without_a_new_credential_the_stored_one_is_turned_on(ran: Ran) -> None:
    result = ran["no-handoff"]
    assert (result["result"], result["mode"]) == ("exit 0", "on")
    assert _steps(result, "component") == [
        "component install [   ] field True",
        "component enable [   ] field True",
    ]


@needs_powershell
def test_the_ranges_are_checked_before_the_window_and_reach_the_component(ran: Ran) -> None:
    steps = _steps(ran["on-with-ranges"], "ranges", "window", "component install")
    ranges = "10.8.0.0/24,10.9.0.0/24"
    assert steps == [
        f"ranges {ranges}",
        "window",
        f"component install [{PIPE} https://api.test pc-sala {ranges}] field True",
    ]
    assert "window" not in ran["bad-ranges"]["calls"]


@needs_powershell
def test_a_message_that_does_not_open_does_not_undo_what_was_turned_on(ran: Ran) -> None:
    result = ran["on-without-a-message"]
    assert (result["result"], result["mode"]) == ("exit 0", "on")
    assert json.loads(result["file"]) == NEW


@needs_powershell
@pytest.mark.parametrize(
    ("name", "result"),
    [
        ("not-checked", "exit 1"),
        ("other-pc", "exit 1"),
        ("bad-ranges", "exit 1"),
        ("start-fails", "exit 1"),
        ("install-fails", "exit 1"),
        ("enable-fails", "exit 1"),
    ],
)
def test_all_or_nothing_keeps_the_same_lock_file(ran: Ran, name: str, result: str) -> None:
    case = ran[name]
    assert case["result"] == result
    assert case["mode"] != "on"
    assert (case["file"], case["same"]) == (LOCK, True)
    assert case["names"] == ["unlock.json"]
    assert "ficou desligado" in _said(case, "log")


@needs_powershell
@pytest.mark.parametrize("name", ["closed", "wrong", "closed-when-on", "wrong-when-on"])
def test_giving_up_in_the_window_changes_nothing(ran: Ran, name: str) -> None:
    result = ran[name]
    assert (result["result"], result["mode"]) == ("exit 2", CASES[name].get("mode"))
    assert (result["file"], result["same"]) == (CASES[name]["file"], True)
    assert _steps(result, "window", "component", "desktop") == ["window"]
    assert "nada mudou" in _said(result, "log")


@needs_powershell
@pytest.mark.parametrize("name", ["other-pc"])
def test_what_can_be_refused_is_refused_before_the_window(ran: Ran, name: str) -> None:
    assert _steps(ran[name], "window", "desktop") == []


@needs_powershell
def test_without_a_lock_before_none_stays_after_a_failure(ran: Ran) -> None:
    result = ran["install-fails-without-a-lock"]
    assert (result["result"], result["file"], result["names"]) == ("exit 1", None, [])
    assert "message" in _said(result, "message")


@needs_powershell
def test_an_access_that_was_on_ends_off_after_a_failure(ran: Ran) -> None:
    result = ran["enable-fails-when-on"]
    assert result["result"] == "exit 1"
    assert result["mode"] == "off"
    assert json.loads(result["file"]) == LOCK_OFF
    assert _steps(result, "component")[-1].startswith("component disable")


@needs_powershell
@pytest.mark.parametrize(
    ("name", "words"),
    [
        ("nothing-closes", "disable falhou"),
        ("undo-fails", "o servico ficou parado"),
        ("untrusted-lock", "not trusted"),
        ("off-service-stays", "disable falhou"),
        ("off-rule-alone-stays", "disable falhou"),
        ("off-start-fails", "the service did not start"),
    ],
)
def test_what_did_not_come_back_has_its_own_code_and_is_told(
    ran: Ran, name: str, words: str
) -> None:
    result = ran[name]
    assert result["result"] == "exit 6"
    assert words in _said(result, "log")
    assert words in _said(result, "message")


@needs_powershell
def test_a_lock_that_others_can_change_is_never_written_again(ran: Ran) -> None:
    result = ran["untrusted-lock"]
    assert (result["file"], result["same"], result["mode"]) == (LOCK_ON, True, "off")
    assert _steps(result, "desktop") == []


@needs_powershell
def test_one_failure_does_not_hold_the_other_half_of_turning_off(ran: Ran) -> None:
    assert json.loads(ran["off-service-stays"]["file"]) == LOCK_OFF
    assert ran["off-start-fails"]["mode"] == "off"


@needs_powershell
def test_off_takes_the_field_and_keeps_the_lock_without_a_window(ran: Ran) -> None:
    result = ran["off"]
    assert (result["result"], result["mode"]) == ("exit 0", "off")
    assert json.loads(result["file"]) == LOCK_OFF
    assert _steps(result, "window", "message") == []


@needs_powershell
def test_off_again_changes_nothing(ran: Ran) -> None:
    again = ran["off-again"]
    assert (again["result"], again["mode"]) == ("exit 0", "off")
    assert (again["file"], again["same"]) == (LOCK, True)
    assert _steps(again, "desktop") == []
    empty = ran["off-without-anything"]
    assert (empty["result"], empty["file"], empty["mode"]) == ("exit 0", None, None)
    assert _steps(empty, "desktop") == []


@needs_powershell
def test_off_closes_a_rule_that_stayed_without_the_service(ran: Ran) -> None:
    result = ran["off-rule-alone"]
    assert (result["result"], result["rule"], result["mode"]) == ("exit 0", False, None)
    assert _steps(result, "component") == ["component disable [   ] field False"]


@needs_powershell
def test_without_elevation_nothing_is_touched(ran: Ran) -> None:
    result = ran["not-elevated"]
    assert result["result"].startswith("failed: ")
    assert (result["file"], result["same"], result["mode"]) == (LOCK_ON, True, "on")


@needs_powershell
def test_the_handoff_is_not_logged_or_shown(ran: Ran) -> None:
    for result in ran.values():
        assert PIPE not in _said(result, "log") + _said(result, "message")


@pytest.mark.parametrize(
    ("ranges", "ok"),
    [("10.8.0.0/24,fd00:1::/64", True), ("0.0.0.0/0", False), ("10.8.0.0/24,", False)],
)
def test_the_elevated_script_checks_the_ranges_by_the_rule_of_the_component(
    ranges: str, ok: bool
) -> None:
    text = (TOOLS / "unlock-trust.ps1").read_text(encoding="ascii")
    found = re.search(r"(?m)^\$RangesCheck = '(.+)'$", text)
    assert found
    assert '"' not in found[1]  # Windows PowerShell drops them when it starts a program
    done = subprocess.run(  # noqa: S603 - this Python with the script's own text
        [sys.executable, "-c", found[1], ranges], capture_output=True, check=False, timeout=60
    )
    assert (done.returncode == 0) is ok


def test_the_scripts_and_the_agent_share_the_code_and_the_names() -> None:
    from uniover_agent.composition import secure_desktop_prelogon  # noqa: PLC0415

    text = (TOOLS / "unlock-trust.ps1").read_text(encoding="ascii")
    assert f"$PrelogonLeftExit = {secure_desktop_prelogon.EXIT_LEFT} " in text
    assert "[ValidateSet('on', 'off', 'prelogon-on', 'prelogon-off')]" in text
    assert (
        "if ($Lock -like 'prelogon-*') { Invoke-PrelogonSwitch } else { Invoke-UnlockTrust }"
        in text
    )
    # The scripts loaded after it have parameters with these names and would empty them.
    load = next(line for line in text.splitlines() if "'install-desktop.ps1')" in line)
    for name in ("Handoff", "Api", "Agent"):
        assert f"-Prelogon{name} $Prelogon{name}" in load
    desktop = (TOOLS / "install-desktop.ps1").read_text(encoding="ascii")
    assert "$PrelogonRanges" not in desktop
