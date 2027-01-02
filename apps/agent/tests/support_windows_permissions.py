"""Shared by the `test_windows_permissions*.py` files: the installer run once for all cases."""

import base64
import copy
import html
import json
import os
import subprocess
import sys
import zipfile
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.elevated_inputs import step_data

AGENT = Path(__file__).resolve().parents[1]
INSTALLER = AGENT / "tools" / "install-windows.ps1"
MANIFEST = AGENT / "tools" / "windows-permissions.json"
POWERSHELL = str(
    Path(os.environ.get("SystemRoot", r"C:\Windows"))
    / "System32/WindowsPowerShell/v1.0/powershell.exe"
)
SHIPPED: dict[str, Any] = json.loads(MANIFEST.read_text(encoding="utf-8"))
# Each service has its own switch; the items of the account need no administrator.
PRESENCE, DESKTOP = "presence-service", "secure-desktop-service"
SERVICES = [PRESENCE, DESKTOP]
# It goes inside the step of the lock screen service and arrives turned off.
PRELOGON = "prelogon-access"
ALL_TEXTS = {grant["id"]: grant["text"] for grant in SHIPPED["grants"]}
ACCOUNT = [grant["id"] for grant in SHIPPED["grants"] if not grant["administrator"]]
IDS = [i for i in ALL_TEXTS if i not in {*SERVICES, PRELOGON, *ACCOUNT}]
TEXTS = {i: ALL_TEXTS[i] for i in IDS}
# What each grant does to the (recorded) system.
CALLS = {
    "power-ac": ["power standby-timeout-ac 0", "power hibernate-timeout-ac 0"],
    "network-card-power": ["network card"],
    "tv-discovery-firewall": ["rule UniOver-SSDP-In"],
    "direct-channel-firewall": ["rule UniOver-Direct"],
}
needs_windows = pytest.mark.skipif(sys.platform != "win32", reason="needs Windows PowerShell")

HARNESS = r"""
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$cases = [IO.File]::ReadAllText($env:UNIOVER_TEST_CASE, [Text.Encoding]::UTF8) | ConvertFrom-Json
$parser = [System.Management.Automation.Language.Parser]
$ast = $parser::ParseFile($env:UNIOVER_TEST_INSTALLER, [ref]$null, [ref]$null)
$kind = [System.Management.Automation.Language.FunctionDefinitionAst]
$wanted = @('Set-SystemSettings', 'Get-AdministratorCommand', 'Limit-AdministratorSteps',
    'Get-GrantManifest', 'Read-WindowsGrants', 'Get-ConsentText',
    'Get-DesktopPlan', 'Get-PresencePlan', 'Get-PackageBytes', 'Get-Sha256', 'Get-TvState',
    'Invoke-Native', 'Invoke-NativeLive', 'Invoke-AutomaticInstall', 'Remove-PresenceHandoff',
    'Get-FullPath', 'Test-InsideRoot', 'Assert-InsideRoot', 'Get-FolderAccounts',
    'Open-PresencePipe', 'Send-PresenceHandoff', 'Grant-PhoneFiles')
foreach ($fn in $ast.FindAll({ param($n) $n -is $kind -and $wanted -contains $n.Name }, $true)) {
    . ([scriptblock]::Create($fn.Extent.Text))
}
foreach ($list in @($ast.EndBlock.Statements |
            Where-Object { $_.Extent.Text -match '^\$(windows|service|account)Grants =' })) {
    . ([scriptblock]::Create($list.Extent.Text))
}

# Nothing else of the installer is loaded: a step without a stand-in fails as an unknown command.
foreach ($name in @('Initialize-InstallFolder', 'Open-Page', 'New-Item', 'Remove-Item',
        'Stop-Agent', 'Move-LegacyLayout', 'Write-Readme', 'Backup-Environment', 'Get-AgentSource',
        'Set-StartupNames', 'Write-StartMenuShortcut', 'Set-ConfigValues', 'Get-BaseConfig',
        'Invoke-Prepare', 'Confirm-AgentPython', 'Invoke-SelfCheck', 'Write-AgentLauncher',
        'Register-AgentTask', 'Cleanup-OldStartupShortcuts', 'Start-AgentTask',
        'Remove-EnvironmentBackup', 'Write-InstallDiagnosis', 'Get-ConfigValue',
        'Save-PowerRecord', 'Limit-PowerRecord')) {
    Set-Item -LiteralPath "function:$name" -Value { }
}
function Install-Adb { 'adb' }
function Show-TvOutcome { $script:steps += 'end' }
# Not `$summary`: the installer has one, and its flow runs in this same scope.
function Write-Host([string]$Message) { $script:told += $Message }
function Write-InstallLog([string]$Message) {
    if ($script:told -cnotcontains $Message) { $script:log += $Message }
}
function Test-Uv {
    $line = $args -join ' '
    $global:LASTEXITCODE = 0
    if ($line -match '-m uniover_agent\.composition\.secure_desktop( --prelogon)?$') {
        $script:steps += 'plan'
        if ($Matches[1]) { $script:steps += 'plan with the sign-in access' }
        if ($case.plan) { 'UNIOVER-DESKTOP=' + $case.plan } else {
            $global:LASTEXITCODE = 1
            'refused by the check'
        }
    } elseif ($line -match 'uniover-agent (.*)$') {
        $script:steps += $Matches[1]
        if ($Matches[1] -cne 'presence plan') { return }
        if ($case.presencePlan) { 'UNIOVER-PRESENCE=' + $case.presencePlan } else {
            $global:LASTEXITCODE = 1
            'no token from the server'
        }
    }
}
function Show-Step($Step, $Message) { $script:pages += $Message }
function Invoke-NetworkStep($What, $Failure, $Attempt) { & $Attempt $true }
function Invoke-WebRequest {
    param([switch]$UseBasicParsing, $TimeoutSec, $Uri)
    $script:asked += [string]$Uri
    if ($null -eq $case.manifest) { throw 'not found' }
    $bytes = [Text.Encoding]::UTF8.GetBytes($case.manifest)
    [pscustomobject]@{ RawContentStream = New-Object IO.MemoryStream(, $bytes) }
}
function Find-Uv { 'Test-Uv' }
function Find-AgentPython { $script:calls += 'python'; 'C:\agent\python.exe' }
function Test-PowerCfg {
    $script:calls += "power $($args[1]) $($args[2])"
    $global:LASTEXITCODE = [int]($case.system -eq 'fails')
}
function Get-NetAdapter {
    param([switch]$Physical, $ErrorAction)
    $script:calls += 'network card'
}
function Set-ItemProperty { throw 'the registry must not be reached' }
function Get-NetFirewallRule {
    param($Name, $Direction, $Action, $ErrorAction)
    $script:rules | Where-Object { $Name -and $_ -eq $Name } |
        ForEach-Object { [pscustomobject]@{ Name = $_ } }
}
function Remove-NetFirewallRule {
    param([Parameter(ValueFromPipeline)]$Rule)
    process { $script:rules = @($script:rules | Where-Object { $_ -ne $Rule.Name }) }
}
function New-NetFirewallRule {
    param($Name, $DisplayName, $Direction, $Protocol, $LocalPort, $Program, $Action, $Profile,
        $RemoteAddress, $ErrorAction)
    $script:rules += $Name
    $script:calls += 'rule ' + ($Name -replace '-UDP-In-.*$', '')
}
function Start-Process {
    param($FilePath, $Verb, $WindowStyle, [switch]$Wait, [switch]$PassThru, $ArgumentList)
    $script:prompts++
    $script:steps += 'request'
    $script:shown += [string]($script:pages | Select-Object -Last 1)
    $script:length = "$FilePath $($ArgumentList -join ' ')".Length
    if ($case.declined) { throw 'The operation was canceled by the user.' }
    $text = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($ArgumentList[-1]))
    $script:elevated += $text
    $safe = $text -replace '(?m)^\$powercfg = .*$', '$$powercfg = "Test-PowerCfg"'
    $safe = $safe -replace 'exit \$failed', '$failed'
    if ($safe -eq $text -or $safe -match "powercfg\.exe'") { throw 'stand-ins not applied' }
    # The copies go to a test folder that this account owns, never to the real %ProgramFiles%.
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    foreach ($swap in @(@("`$root = [Environment]::GetFolderPath('ProgramFiles')",
                "`$root = `$env:UNIOVER_TEST_PROGRAMS"), @("'S-1-5-32-544'", "'$me'"))) {
        if (-not $safe.Contains($swap[0])) { throw 'stand-ins not applied' }
        $safe = $safe.Replace($swap[0], $swap[1])
    }
    $code = [int](& ([scriptblock]::Create($safe)) | Select-Object -Last 1)
    if ($null -ne $case.exit) { $code = $case.exit }
    $process = [pscustomobject]@{ ExitCode = $code }
    if ($Wait) { return $process }
    $process | Add-Member ScriptMethod WaitForExit {
        param($Milliseconds)
        $script:waited = $Milliseconds
        -not $case.unfinished
    }
    $process
}

$results = @{}
foreach ($case in $cases) {
    $script:log = @(); $script:pages = @(); $script:calls = @(); $script:rules = @()
    $script:asked = @(); $script:elevated = @(); $script:prompts = 0; $script:steps = @()
    $script:shown = @(); $script:told = @(); $script:length = 0; $script:waited = 0
    $env:UNIOVER_TEST_RECORD = $case.record; $env:UNIOVER_TEST_ENDS = $case.ends
    $env:UNIOVER_TEST_PRESENCE_ENDS = $case.presenceEnds
    $base = 'unused'; $config = 'unused'; $Ref = 'develop'
    $source = if ($case.source) { $case.source } else { 'unused' }
    $script:packageBytes = $null
    $script:releaseInputs = @{ Hashes = $case.hashes; InputsDigest = $case.digest }
    $Package = $case.package; $AdministratorWaitSeconds = 90; $tvKindGiven = $false
    $SecureDesktop = if ($case.desktop) { 'on' } else { 'off' }
    $Presence = if ($case.presence) { 'on' } else { 'off' }
    $said = @()
    for ($round = 0; $round -lt $case.rounds; $round++) {
        if ($case.direct) { $said += Set-SystemSettings 'C:\agent\python.exe' @($case.direct) }
        else { . Invoke-AutomaticInstall; $said += $system }
    }
    $results[$case.name] = @{ log = $script:log; pages = $script:pages; calls = $script:calls
        rules = $script:rules; asked = $script:asked; elevated = $script:elevated
        prompts = $script:prompts; said = $said; steps = $script:steps; shown = $script:shown
        summary = $script:told; length = $script:length; waited = $script:waited }
}
$results | ConvertTo-Json -Depth 4 -Compress
"""

# Stands in for `install-desktop.ps1`: records what it received and ends as the case says.
DESKTOP_STAND_IN = r"""
param([string]$Action, [string]$Source, [string]$Uv, [string]$RequesterSid, [string]$UnlockDevice,
    [string]$UnlockKeys, [string]$InputsDigest, [string]$PrelogonHandoff, [string]$PrelogonApi,
    [string]$PrelogonAgent)
$said = @{}
foreach ($name in $PSBoundParameters.Keys) { $said[$name] = [string]$PSBoundParameters[$name] }
if ($PrelogonHandoff) {
    $pipe = New-Object IO.Pipes.NamedPipeClientStream('.', ($PrelogonHandoff -split '\\')[-1], 'In')
    $pipe.Connect(5000)
    $script:presencePipe = $presencePipe
    $buffer = New-Object byte[] 64
    $reading = $pipe.ReadAsync($buffer, 0, 64)
    for ($i = 0; $i -lt 250 -and -not $reading.Wait(20); $i++) { [void](Send-PresenceHandoff) }
    $said.PrelogonToken = [Text.Encoding]::ASCII.GetString($buffer, 0, $reading.Result)
    $pipe.Dispose()
}
$text = ConvertTo-Json -InputObject $said -Compress
[IO.File]::WriteAllText($env:UNIOVER_TEST_RECORD, $text)
if ($env:UNIOVER_TEST_ENDS -eq 'throws') { throw 'broken' }
exit [int]$env:UNIOVER_TEST_ENDS
"""
# Stands in for `install-presence.ps1`: also reads the handoff, as the real one does. Here both ends
# share one process, so it also asks the installer to deliver.
PRESENCE_STAND_IN = r"""
param([string]$Action, [string]$Source, [string]$Uv, [string]$ApiUrl, [string]$AgentId,
    [string]$Handoff, [string]$InputsDigest, [switch]$AllowInsecure)
$name = $Handoff -replace '^\\\\\.\\pipe\\', ''
$pipe = New-Object IO.Pipes.NamedPipeClientStream('.', $name, 'In')
$pipe.Connect(5000)
# The function looks in the scope of the running script: this one.
$script:presencePipe = $presencePipe
$buffer = New-Object byte[] 64
$reading = $pipe.ReadAsync($buffer, 0, 64)
for ($i = 0; $i -lt 250 -and -not $reading.Wait(20); $i++) { [void](Send-PresenceHandoff) }
$said = @{ token = [Text.Encoding]::ASCII.GetString($buffer, 0, $reading.Result) }
$said.rights = @($pipe.GetAccessControl().GetAccessRules($true, $true,
        [Security.Principal.SecurityIdentifier]) | ForEach-Object { $_.IdentityReference.Value })
$said.me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$pipe.Dispose()
foreach ($name in $PSBoundParameters.Keys) { $said[$name] = [string]$PSBoundParameters[$name] }
$text = ConvertTo-Json -InputObject $said -Compress
[IO.File]::WriteAllText(($env:UNIOVER_TEST_RECORD + '.presence'), $text)
if ($env:UNIOVER_TEST_PRESENCE_ENDS -eq 'throws') { throw 'broken' }
exit [int]$env:UNIOVER_TEST_PRESENCE_ENDS
"""
PRESENCE_VALUES = {
    "Source": "C:\\Users\\Jo\u00e3o d'\u00c1vila\\app",
    "Uv": "C:\\uv\\$(throw 'ran')\\uv.exe",
    "ApiUrl": "https://api.example.test/'; throw 'ran'; '",
    "AgentId": "pc-sala",
    "InputsDigest": "f" * 64,
}
PRELOGON_VALUES = {
    "PrelogonApi": "https://api.example.test/'; throw 'ran'; '",
    "PrelogonAgent": "pc",
}


# Data that would run as code if it were ever joined to the script.
DESKTOP_VALUES = {
    "Source": "C:\\Users\\Jo\u00e3o d'\u00c1vila\\app",
    "Uv": "C:\\uv\\$(throw 'ran')\\uv.exe",
    # Whole on purpose: the firewall rule name carries the real one, which may start the same way.
    "RequesterSid": "S-1-5-21-1-2-3-1001",
    "UnlockDevice": "pc'; throw 'ran'; '",
    "UnlockKeys": "AAA=,BBB=",
    "InputsDigest": "f" * 64,
}
# The digest of the code in the package: the one of the agent's answer never reaches the step.
PACKAGE_DIGEST = "e" * 64


def _manifest(**changes: dict[str, Any]) -> dict[str, Any]:
    """The shipped manifest with fields of some grants changed (`power_ac={"enabled": False}`)."""
    changed = copy.deepcopy(SHIPPED)
    for grant in changed["grants"]:
        grant.update(changes.get(grant["id"].replace("-", "_"), {}))
    return changed


def _with(*extra: Any) -> dict[str, Any]:
    return {"grants": [*SHIPPED["grants"], *extra]}


EVIL = "x'; $script:calls += 'injected'; '"
BROKEN: dict[str, Any] = {
    "not-json": "{",
    "blank": "",
    "no-list": {},
    "empty-list": {"grants": []},
    "entry-without-id": _with({"text": "x"}),
    "repeated": _with(SHIPPED["grants"][0]),
    "blank-text": _manifest(power_ac={"text": " "}),
    "enabled-as-text": _manifest(power_ac={"enabled": "false"}),
    "not-administrator": _manifest(power_ac={"administrator": False}),
    "account-as-administrator": _manifest(start_at_sign_in={"administrator": True}),
    # The installer always creates them: turned off, the list would hide what it does.
    "account-off": _manifest(start_menu_entry={"enabled": False}),
}
MANIFESTS: dict[str, Any] = {
    "shipped": SHIPPED,
    "twice": SHIPPED,
    "missing": None,
    "unknown": _with({"id": EVIL, "text": "calc", "administrator": True, "enabled": True}),
    "wrong-case": _with({"id": "Power-AC", "text": "x", "administrator": True}),
    "removed": {"grants": SHIPPED["grants"][1:]},
    "default-on": {
        "grants": [{k: v for k, v in g.items() if k != "enabled"} for g in SHIPPED["grants"]]
    },
    "markup": _manifest(power_ac={"text": "<script>"}),
    "all-off": _manifest(**{i.replace("-", "_"): {"enabled": False} for i in IDS}),
    **{f"off-{i}": _manifest(**{i.replace("-", "_"): {"enabled": False}}) for i in IDS},
    **{f"broken-{name}": value for name, value in BROKEN.items()},
}


# The settings accept it, and with every service the command would pass what Windows accepts.
LONG_ADDRESS = "https://api.example.test/".ljust(1500, "a")
DESKTOP_CASES: dict[str, dict[str, Any]] = {
    "both": {},
    "desktop-only": {"grants": "off"},
    "desktop-off": {"desktop": False},
    "both-off": {"grants": "off", "desktop": False},
    "declined": {"declined": True},
    "desktop-only-declined": {"grants": "off", "declined": True},
    "desktop-fails": {"ends": "1"},
    "desktop-throws": {"ends": "throws"},
    "desktop-changed": {"changed": True},
    "desktop-late": {"ends": "4"},
    "system-fails": {"system": "fails"},
    "both-fail": {"system": "fails", "ends": "1"},
    "check-refused": {"plan": ""},
    "check-refused-alone": {"plan": "", "grants": "off"},
    "unfinished": {"unfinished": True},
    "killed": {"exit": -1073741510},
    "all-parts": {"presence": True},
    "presence-only": {"presence": True, "desktop": False, "grants": "off"},
    "presence-off": {"presence": False},
    "presence-off-in-the-list": {"presence": True, "grants": "no-presence"},
    "presence-declined": {"presence": True, "declined": True},
    "presence-fails": {"presence": True, "presenceEnds": "1"},
    "presence-throws": {"presence": True, "presenceEnds": "throws"},
    "presence-changed": {"presence": True, "changed": True},
    "presence-refused": {"presence": True, "presencePlan": ""},
    "presence-unfinished": {"presence": True, "unfinished": True},
    "presence-killed": {"presence": True, "exit": -1073741510},
    "presence-insecure": {"presence": True, "insecure": True},
    "presence-elsewhere": {"presence": True},
    "desktop-fails-with-presence": {"presence": True, "ends": "1"},
    "prelogon-off-in-the-list": {"grants": "no-prelogon"},
    "prelogon-refused": {"credential": False},
    "prelogon-fails": {"ends": "5"},
    "long-address": {"presence": True, "address": LONG_ADDRESS},
    "longer-address": {"presence": True, "address": LONG_ADDRESS * 2},
}


def _handoff(folder: Path, name: str) -> Path:
    # The agent writes it in the temporary folder; the installer deletes nothing elsewhere.
    root = folder if name == "presence-elsewhere" else folder / "temp"
    return root / f"{name} handoff" / "handoff.bin"


def _prelogon_handoff(folder: Path, name: str) -> Path:
    return folder / "temp" / f"{name} prelogon" / "handoff.bin"


def _sealed_credential(folder: Path, name: str, changes: dict[str, str]) -> list[str]:
    sealed = _prelogon_handoff(folder, name)
    sealed.parent.mkdir(parents=True)
    sealed.write_text("other", encoding="ascii")
    values = {"PrelogonHandoff": str(sealed), **PRELOGON_VALUES, **changes}
    return [part for key, value in values.items() for part in (f"-{key}", value)]


def _read_records(folder: Path, found: dict[str, Any]) -> None:
    for name in DESKTOP_CASES:
        record = folder / f"{name}.json"
        desktop: dict[str, Any] = json.loads(record.read_bytes()) if record.exists() else {}
        found[name]["prelogon"] = {
            key: desktop.pop(key) for key in list(desktop) if key.startswith("Prelogon")
        }
        found[name]["desktop"] = desktop or None
        found[name]["prelogon_left"] = _prelogon_handoff(folder, name).parent.exists()
        record = folder / f"{name}.json.presence"
        found[name]["presence"] = json.loads(record.read_bytes()) if record.exists() else None
        found[name]["handoff"] = _handoff(folder, name).parent.exists()


def run_installer(folder: Path) -> dict[str, Any]:
    """Every case in one PowerShell: starting it costs more than all the cases together."""
    package = folder / "agent.zip"
    with zipfile.ZipFile(package, "w") as bundle:
        off = json.dumps(_manifest(power_ac={"enabled": False}), ensure_ascii=False)
        bundle.writestr("uniover-abc/apps/agent/tools/windows-permissions.json", off)
    old_package = folder / "old.zip"
    with zipfile.ZipFile(old_package, "w") as bundle:
        bundle.writestr("uniover-abc/apps/agent/pyproject.toml", "")
    cases: list[dict[str, Any]] = [
        {
            "name": name,
            "manifest": value if isinstance(value, str | None) else json.dumps(value),
            "rounds": 2 if name == "twice" else 1,
        }
        for name, value in MANIFESTS.items()
    ]
    cases += [
        {"name": "package", "package": str(package), "rounds": 1},
        {"name": "old-package", "package": str(old_package), "rounds": 1},
        {"name": "direct-unknown", "direct": ["tv-discovery-firewall", EVIL], "rounds": 1},
    ]
    # A folder name with everything PowerShell could read as syntax.
    app = folder / "Jo\u00e3o d'\u00c1vila [x] $(y)"
    tools = app / "tools"
    tools.mkdir(parents=True)
    (tools / "install-desktop.ps1").write_text(DESKTOP_STAND_IN, encoding="ascii")
    arguments = [part for name, value in DESKTOP_VALUES.items() for part in (f"-{name}", value)]
    arguments += ["-Unexpected", "x"]
    both = ("install-desktop.ps1", "install-presence.ps1")
    (tools / both[1]).write_text(PRESENCE_STAND_IN, encoding="ascii")
    desktop_arguments = arguments
    plan = step_data(tools / both[0], both, ["-Action", "install", *desktop_arguments])
    hashes = json.loads(base64.b64decode(plan))["Hashes"]
    programs = folder / "programs"
    programs.mkdir()
    for name, changes in DESKTOP_CASES.items():
        manifest = {
            "off": MANIFESTS["all-off"],
            "no-presence": _manifest(presence_service={"enabled": False}),
            "no-prelogon": _manifest(prelogon_access={"enabled": False}),
        }.get(changes.get("grants", ""), SHIPPED)
        handoff = _handoff(folder, name)
        handoff.parent.mkdir(parents=True)
        handoff.write_text("sealed", encoding="ascii")
        values = {**PRESENCE_VALUES, "Handoff": str(handoff), "Unexpected": "x"}
        address = changes.get("address")
        values |= {"ApiUrl": address} if address else {}
        arguments = [part for key, value in values.items() for part in (f"-{key}", value)]
        arguments += ["-AllowInsecure"] if changes.get("insecure") else []
        given = ["-Action", "install", *desktop_arguments]
        if changes.get("credential", True):
            given += _sealed_credential(folder, name, {"PrelogonApi": address} if address else {})
        case = {
            "name": name,
            "manifest": json.dumps(manifest),
            "rounds": 1,
            "desktop": True,
            "plan": step_data(tools / both[0], both, given),
            "presencePlan": step_data(tools / both[1], (), ["-Action", "install", *arguments]),
            "presenceEnds": "0",
            "source": str(app),
            "hashes": hashes,
            "digest": PACKAGE_DIGEST,
            "ends": "0",
            "record": str(folder / f"{name}.json"),
        }
        if changes.get("changed"):
            # Installed and hashed by the agent alike, but not the script of the package.
            case["hashes"] = dict.fromkeys(hashes, "0" * 64)
        cases.append({**case, **changes})
    spec = folder / "cases.json"
    spec.write_text(json.dumps(cases), encoding="utf-8")
    script = folder / "harness.ps1"
    script.write_text(HARNESS, encoding="ascii")
    done = subprocess.run(  # noqa: S603 - system PowerShell with stand-ins
        [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
        env={
            **os.environ,
            "UNIOVER_TEST_CASE": str(spec),
            "UNIOVER_TEST_INSTALLER": str(INSTALLER),
            "UNIOVER_TEST_PROGRAMS": str(programs),
            "TEMP": str(folder / "temp"),
            "TMP": str(folder / "temp"),
        },
        capture_output=True,
        encoding="utf-8",
        timeout=60,
        stdin=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        check=False,
    )
    assert done.returncode == 0, done.stderr
    assert list(programs.iterdir()) == []
    found: dict[str, Any] = json.loads(done.stdout)
    _read_records(folder, found)
    return found


def _check(result: dict[str, Any], ids: list[str]) -> None:
    """The page lists exactly `ids` and the elevated step applied exactly the same ones."""
    page = html.unescape(result["shown"][0])
    assert [i for i in IDS if TEXTS[i] in page] == ids
    calls = [call for call in result["calls"] if call != "python"]
    assert calls == [call for i in ids for call in CALLS[i]]
    assert result["prompts"] == 1


def _body(script: str, name: str) -> str:
    return script[script.index(f"function {name}") :].split("\n}\n", 1)[0]
