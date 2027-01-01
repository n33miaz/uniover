"""The Windows grants of the installer come from `tools/windows-permissions.json`.

The whole `Invoke-AutomaticInstall` and the elevated script run for real in Windows PowerShell 5.1,
but every command that would reach the system (firewall, power, network adapter, registry, download,
agent commands, elevation) is a stand-in that only records the call.
"""

import base64
import copy
import html
import json
import os
import re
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
PRESENCE_OK = "O app mostra este PC ligado mesmo antes de alguem entrar no Windows."
PRESENCE_DONE = "Servico de presenca instalado."
DESKTOP_TEXT = "tela de bloqueio"
DESKTOP_OK = "O controle funciona tambem na tela de bloqueio."
DESKTOP_DONE = "Servico da tela de bloqueio instalado."
SYSTEM_OK = "Energia, rede e firewall ajustados para o agente."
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


@pytest.fixture(scope="module")
def results(tmp_path_factory: pytest.TempPathFactory) -> dict[str, Any]:
    """Every case in one PowerShell: starting it costs more than all the cases together."""
    folder = tmp_path_factory.mktemp("permissions")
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


def test_the_manifest_and_every_closed_list_have_the_same_grants() -> None:
    script = INSTALLER.read_text(encoding="ascii")
    quoted = r"'([^']*)'"
    default = re.search(r"\[string\[\]\]\$Grants = @\((.*?)\)", script)
    known = re.search(r"(?m)^\$known = @\((.*?)\)", script)
    texts = re.search(r"(?ms)^\$windowsGrants = \[ordered\]@\{\n(.*?)^\}", script)
    assert default
    assert known
    assert texts
    assert re.findall(quoted, default[1]) == IDS
    assert re.findall(quoted, known[1]) == IDS
    fallback = dict(re.findall(quoted + " = " + quoted, texts[1]))
    assert {key: html.unescape(value) for key, value in fallback.items()} == ALL_TEXTS
    assert _names(script, "serviceGrants") == [*SERVICES, PRELOGON]
    assert _names(script, "accountGrants") == ACCOUNT
    elevated = script[script.index("$elevated = @'") : script.index("\nexit $failed")]
    assert re.findall(r"\$grants -ccontains " + quoted, elevated) == IDS


def _names(script: str, variable: str) -> list[str]:
    found = re.search(rf"(?m)^\${variable} = @\((.*?)\)", script)
    assert found
    return re.findall(r"'([^']*)'", found[1])


def _body(script: str, name: str) -> str:
    return script[script.index(f"function {name}") :].split("\n}\n", 1)[0]


def test_every_elevated_action_has_a_line_in_the_manifest_and_the_reverse() -> None:
    script = INSTALLER.read_text(encoding="ascii")
    block = script[script.index("\n$failed = 0\n") : script.index("\nexit $failed")]
    # What stands at the first level of the elevated text: a setting by its name, or a pinned step.
    actions = re.findall(r"(?m)^if \((.*?)\) \{(?:$| switch )", block)
    steps = {"$presence": PRESENCE, "$desktop": DESKTOP}
    listed = [
        steps.get(action) or re.sub(r".*-ccontains '([^']*)'$", r"\1", action)
        for action in actions
        if "$grants.Count" not in action
    ]
    assert listed == [*IDS, *SERVICES]
    # The sign-in access has no step of its own: `install-desktop.ps1` installs it.
    assert [i for i, g in ALL_TEXTS.items() if i not in {PRELOGON, *ACCOUNT}] == listed
    for step in steps:
        assert block.count(f"Invoke-PinnedStep {step}") == 1
    assert block.count("Invoke-PinnedStep") == len(steps)


def test_every_item_of_the_account_is_created_by_the_installer() -> None:
    flow = _body(INSTALLER.read_text(encoding="ascii"), "Invoke-AutomaticInstall")
    made = {
        "phone-files": "Grant-PhoneFiles $uv $grants",
        "start-at-sign-in": "Register-AgentTask",
        "start-menu-entry": "Write-StartMenuShortcut",
        "tray-notices": "Start-AgentTask",  # the supervisor it starts opens the icon
    }
    assert list(made) == ACCOUNT
    assert all(f"\n    {step}\n" in flow for step in made.values())


def test_the_files_are_told_with_both_powers_and_every_folder() -> None:
    text = ALL_TEXTS["phone-files"]
    for word in ("ver", "trazer", "enviar", "organizar", "renomear", "copiar", "mover", "Lixeira"):
        assert word in text
    for folder in ("uniover", "\u00c1rea de trabalho", "Documentos", "Downloads", "Imagens"):
        assert folder in text
    assert "M\u00fasicas e V\u00eddeos" in text
    assert "sem perguntar de novo" in text


@needs_windows
def test_the_files_are_given_after_the_accepted_request_and_never_after_a_refused_one(
    results: dict[str, Any],
) -> None:
    given = "pc-files grant"
    for name in ("shipped", "all-off"):
        steps = results[name]["steps"]
        assert steps.count(given) == 1
        pair = next(step for step in steps if step.startswith("pair "))
        assert steps.index(pair) < steps.index(given)
        if "request" in steps:
            assert steps.index("request") < steps.index(given)
    for name in ("declined", "desktop-only-declined"):
        assert given not in results[name]["steps"]


def test_the_presence_service_is_on_by_default_and_has_its_switch() -> None:
    script = INSTALLER.read_text(encoding="ascii")
    for switch in ("SecureDesktop", "Presence"):
        assert f"[ValidateSet('on', 'off')][string]${switch} = 'on'," in script
    assert "mesmo sem ningu\u00e9m conectado ao Windows" in ALL_TEXTS[PRESENCE]
    assert "n\u00e3o v\u00ea tela nem arquivos" in ALL_TEXTS[PRESENCE]


def test_every_grant_of_the_manifest_is_complete_and_on() -> None:
    assert len(set(IDS)) == len(IDS)
    for grant in SHIPPED["grants"]:
        assert set(grant) == {"id", "text", "administrator", "enabled"}
        assert re.fullmatch(r"[a-z]+(-[a-z]+)*", grant["id"])
        assert grant["text"] == grant["text"].strip() != ""
        assert type(grant["administrator"]) is bool
        assert grant["enabled"] is True


@needs_windows
def test_the_shipped_manifest_is_listed_and_applied_whole(results: dict[str, Any]) -> None:
    _check(results["shipped"], IDS)
    assert results["shipped"]["log"] == []
    assert results["shipped"]["said"] == ["Energia, rede e firewall ajustados para o agente."]
    path = MANIFEST.relative_to(AGENT.parents[1]).as_posix()
    address = f"https://raw.githubusercontent.com/n33miaz/uniover/develop/{path}"
    assert results["shipped"]["asked"] == [address]
    _check(results["default-on"], IDS)


@needs_windows
@pytest.mark.parametrize("grant", IDS)
def test_a_disabled_grant_is_neither_listed_nor_applied(
    results: dict[str, Any], grant: str
) -> None:
    result = results[f"off-{grant}"]
    _check(result, [i for i in IDS if i != grant])
    assert ("python" in result["calls"]) is (grant != "direct-channel-firewall")
    assert result["log"] == []


@needs_windows
def test_without_any_grant_windows_asks_nothing(results: dict[str, Any]) -> None:
    result = results["all-off"]
    assert result["prompts"] == 0
    assert result["calls"] == []
    assert not any("sua permiss" in page or "Aceite" in page for page in result["pages"])


@needs_windows
def test_an_unknown_grant_is_refused_and_logged(results: dict[str, Any]) -> None:
    for name in ("unknown", "wrong-case"):
        _check(results[name], IDS)
        assert len(results[name]["log"]) == 1
        assert "Permissao desconhecida recusada" in results[name]["log"][0]
    assert "calc" not in "".join(results["unknown"]["pages"] + results["unknown"]["elevated"])


@needs_windows
def test_the_elevated_step_refuses_an_unknown_grant_by_itself(results: dict[str, Any]) -> None:
    result = results["direct-unknown"]
    assert result["calls"] == CALLS["tv-discovery-firewall"]
    assert "codigo 16" in result["log"][0]


@needs_windows
def test_a_grant_out_of_the_manifest_is_not_applied_unseen(results: dict[str, Any]) -> None:
    _check(results["removed"], IDS[1:])


@needs_windows
@pytest.mark.parametrize("name", ["missing", "old-package", *(f"broken-{key}" for key in BROKEN)])
def test_without_a_good_manifest_everything_applies_and_the_log_says_so(
    results: dict[str, Any], name: str
) -> None:
    _check(results[name], IDS)
    assert len(results[name]["log"]) == 1
    assert "usando a lista padrao" in results[name]["log"][0]


@needs_windows
def test_the_package_of_the_installer_brings_the_manifest(results: dict[str, Any]) -> None:
    _check(results["package"], IDS[1:])
    assert results["package"]["asked"] == []
    assert results["package"]["log"] == []


@needs_windows
def test_running_twice_leaves_one_rule_of_each(results: dict[str, Any]) -> None:
    result = results["twice"]
    assert result["prompts"] == 2
    assert len(result["rules"]) == len(set(result["rules"])) == 2
    assert result["log"] == []


@needs_windows
def test_only_fixed_ids_reach_the_elevated_step(results: dict[str, Any]) -> None:
    (elevated,) = results["shipped"]["elevated"]
    assert f"'{','.join(IDS)}' -split ','" in elevated
    assert not any(text in elevated for text in TEXTS.values())
    page = results["markup"]["shown"][0]
    assert "&lt;script&gt;" in page
    assert "<script>" not in page


def _asked_once(result: dict[str, Any], *, desktop: bool, grants: bool = True) -> None:
    """One request, after the pairing and before the TV search, and its page lists what it runs."""
    assert result["prompts"] == 1
    pair = "pair --if-needed --no-browser --installing"
    order = [step for step in result["steps"] if step in {pair, "request", "tv-find"}]
    assert order == [pair, "request", "tv-find"]
    assert result["steps"][-1] == "end"
    page = html.unescape(result["shown"][0])
    assert [i for i in IDS if TEXTS[i] in page] == (IDS if grants else [])
    assert (DESKTOP_TEXT in page) is desktop


@needs_windows
def test_one_request_carries_the_system_settings_and_the_desktop_service(
    results: dict[str, Any],
) -> None:
    result = results["both"]
    _asked_once(result, desktop=True)
    _check(result, IDS)
    sent = {"Action": "install", **DESKTOP_VALUES, "InputsDigest": PACKAGE_DIGEST}
    assert result["desktop"] == sent
    assert result["said"] == [SYSTEM_OK]
    assert f"  - {DESKTOP_OK}" in result["summary"]
    assert result["log"] == [DESKTOP_DONE]
    assert result["waited"] == 90_000


@needs_windows
def test_the_whole_list_is_shown_early_and_no_second_request_is_announced(
    results: dict[str, Any],
) -> None:
    for name in DESKTOP_CASES:
        pages = html.unescape(" ".join(results[name]["pages"]))
        assert "Outro pedido" not in pages
        assert "pode vir depois" not in pages
    early = html.unescape(results["all-parts"]["pages"][1])
    assert all(text in early for text in ALL_TEXTS.values())


@needs_windows
def test_a_part_turned_off_leaves_the_request(results: dict[str, Any]) -> None:
    system = results["desktop-off"]
    _asked_once(system, desktop=False)
    _check(system, IDS)
    assert system["desktop"] is None
    assert "plan" not in system["steps"]
    assert not any(DESKTOP_TEXT in line for line in system["summary"])

    desktop = results["desktop-only"]
    _asked_once(desktop, desktop=True, grants=False)
    assert desktop["calls"] == []
    assert desktop["desktop"]["Action"] == "install"
    assert desktop["log"] == [DESKTOP_DONE]

    none = results["both-off"]
    assert none["prompts"] == 0
    assert none["desktop"] is None
    assert not any("sua permiss" in page or "Aceite" in page for page in none["pages"])


@needs_windows
def test_a_declined_request_changes_nothing_and_is_not_repeated(results: dict[str, Any]) -> None:
    for name, grants in (("declined", True), ("desktop-only-declined", False)):
        result = results[name]
        _asked_once(result, desktop=True, grants=grants)
        assert result["desktop"] is None
        assert result["rules"] == []
        assert len(result["log"]) == 1
        assert "recusado" in result["log"][0]
        summary = "\n".join(result["summary"])
        assert "o controle na tela de bloqueio ficou como estava" in summary
        assert ("o PC pode suspender" in summary) is grants
        assert DESKTOP_OK not in summary


@needs_windows
@pytest.mark.parametrize("name", ["desktop-fails", "desktop-throws"])
def test_a_desktop_failure_keeps_the_system_settings(results: dict[str, Any], name: str) -> None:
    result = results[name]
    _asked_once(result, desktop=True)
    _check(result, IDS)
    assert len(result["rules"]) == 2
    assert result["said"] == [SYSTEM_OK]
    (line,) = result["log"]
    assert "tela de bloqueio com falha" in line
    assert "desktop-install.log" in line
    assert any("nao foi instalado agora" in line for line in result["summary"])


@needs_windows
@pytest.mark.parametrize(
    ("name", "ran", "words"),
    [
        ("desktop-changed", False, ("mudaram durante o pedido", "nada dele foi instalado")),
        ("desktop-late", True, ("foi instalado, mas ainda nao confirmou", "reinicie o PC")),
    ],
)
def test_changed_files_and_a_late_helper_have_their_own_sentence(
    results: dict[str, Any], name: str, ran: bool, words: tuple[str, ...]
) -> None:
    result = results[name]
    _asked_once(result, desktop=True)
    _check(result, IDS)
    assert result["said"] == [SYSTEM_OK]
    assert (result["desktop"] is not None) is ran
    (line,) = {line for line in result["summary"] if words[0] in line}
    assert all(part in line for part in words)
    assert DESKTOP_OK not in line


@needs_windows
def test_a_system_failure_keeps_the_desktop_service(results: dict[str, Any]) -> None:
    result = results["system-fails"]
    _asked_once(result, desktop=True)
    assert result["desktop"]["Action"] == "install"
    assert f"  - {DESKTOP_OK}" in result["summary"]
    assert "Alguns ajustes" in result["said"][0]
    assert result["log"][0] == DESKTOP_DONE
    assert "sistema com falha (codigo 1:" in result["log"][1]
    both = results["both-fail"]
    assert sum("com falha" in line for line in both["log"]) == 2
    assert DESKTOP_OK not in "\n".join(both["summary"])


@needs_windows
def test_a_desktop_script_refused_before_the_request_stays_out_of_it(
    results: dict[str, Any],
) -> None:
    result = results["check-refused"]
    _asked_once(result, desktop=False)
    _check(result, IDS)
    assert result["desktop"] is None
    assert "refused by the check" in result["log"][0]
    assert any("nao foi instalado agora" in line for line in result["summary"])
    assert results["check-refused-alone"]["prompts"] == 0


@needs_windows
@pytest.mark.parametrize("name", ["unfinished", "killed"])
def test_an_unknown_end_is_never_told_as_done(results: dict[str, Any], name: str) -> None:
    result = results[name]
    _asked_once(result, desktop=True)
    summary = "\n".join(result["summary"])
    assert DESKTOP_OK not in summary
    assert SYSTEM_OK not in summary
    assert result["log"]


def test_the_desktop_script_takes_every_value_the_request_hands_over() -> None:
    head = (AGENT / "tools" / "install-desktop.ps1").read_text(encoding="ascii").split("\n)\n")[0]
    assert all(f"[string]${name} = ''" in head for name in DESKTOP_VALUES)


@needs_windows
def test_the_request_fits_in_a_command_line_and_keeps_the_values_as_data(
    results: dict[str, Any],
) -> None:
    result = results["both"]
    (elevated,) = result["elevated"]
    assert not any(value in elevated for value in DESKTOP_VALUES.values())
    assert not any(DESKTOP_VALUES["UnlockKeys"] in line for line in result["log"])
    # Windows refuses a command line over 32767 characters.
    assert result["length"] < 30000


@needs_windows
def test_one_request_also_carries_the_presence_service_and_names_it(
    results: dict[str, Any],
) -> None:
    result = results["all-parts"]
    _asked_once(result, desktop=True)
    _check(result, IDS)
    page = html.unescape(result["shown"][0])
    assert all(ALL_TEXTS[i] in page for i in (*IDS, *SERVICES, PRELOGON))
    assert not any(ALL_TEXTS[i] in page for i in ACCOUNT)
    sent = dict(result["presence"])
    assert sent.pop("token") == "sealed"
    # A name to read from, never a file for the elevated step to open.
    assert re.fullmatch(r"\\\\\.\\pipe\\uniover-presence-[0-9a-f]{32}", sent.pop("Handoff"))
    assert sorted(sent.pop("rights")) == sorted([sent.pop("me"), "S-1-5-18", "S-1-5-32-544"])
    assert sent == {"Action": "install", **PRESENCE_VALUES, "InputsDigest": PACKAGE_DIGEST}
    assert result["desktop"]["Action"] == "install"
    assert result["log"] == [PRESENCE_DONE, DESKTOP_DONE]
    assert {f"  - {PRESENCE_OK}", f"  - {DESKTOP_OK}"} <= set(result["summary"])
    assert result["waited"] == 90_000
    assert result["length"] < 30000
    insecure = results["presence-insecure"]["presence"]
    assert insecure["AllowInsecure"] == "True"


def test_the_longest_request_with_both_services_fits_in_a_command_line() -> None:
    script = INSTALLER.read_text(encoding="ascii")
    start = script.index("$elevated = @'\n") + len("$elevated = @'\n")
    text = script[start : script.index("\n'@", start)].replace("\n", "\r\n")
    path, sid = "C:\\" + "a" * 257, "S-1-5-21-" + "-".join(["4294967295"] * 4)
    names = (
        "install-desktop.ps1",
        "install-prelogon.ps1",
        "install-presence.ps1",
        "unlock-trust.ps1",
    )
    common = {"Hashes": dict.fromkeys(names, "f" * 64), "InputsDigest": "f" * 64}
    common |= {"Action": "install", "Source": path, "Uv": path, "Script": path}
    keys = ",".join(["K" * 44] * 2)
    desktop = {**common, "RequesterSid": sid, "UnlockDevice": "p" * 64, "UnlockKeys": keys}
    pipe = "\\\\.\\pipe\\uniover-presence-" + "f" * 32
    desktop |= {"PrelogonHandoff": pipe, "PrelogonApi": "h" * 100, "PrelogonAgent": "p" * 40}
    presence = {**common, "ApiUrl": "h" * 100, "AgentId": "p" * 64, "Handoff": path}
    for mark, value in {
        "__DESKTOP__": base64.b64encode(json.dumps(desktop).encode()).decode(),
        "__PRESENCE__": base64.b64encode(json.dumps(presence).encode()).decode(),
        "__GRANTS__": ",".join(IDS),
        "__DIRECT_RULE__": "UniOver-Direct-UDP-In-" + sid,
        "__AGENT_PYTHON__": path,
    }.items():
        assert text.count(mark) == 1
        text = text.replace(mark, value)
    # Windows refuses a command line over 32767 characters; the rest of the line takes under 300.
    assert len(base64.b64encode(text.encode("utf-16-le"))) < 32767 - 300


@needs_windows
def test_the_items_of_the_account_are_a_group_of_their_own(results: dict[str, Any]) -> None:
    for name in ("shipped", "all-parts", "all-off", "missing"):
        early = html.unescape(results[name]["pages"][1])
        asked, _, account = early.partition("sem pedir permiss\u00e3o")
        assert all(ALL_TEXTS[i] in account for i in ACCOUNT)
        assert not any(ALL_TEXTS[i] in asked for i in ACCOUNT)
        assert not any(ALL_TEXTS[i] in account for i in (*IDS, *SERVICES))


@needs_windows
@pytest.mark.parametrize("name", ["presence-off", "presence-off-in-the-list"])
def test_the_presence_service_turned_off_leaves_the_request(
    results: dict[str, Any], name: str
) -> None:
    result = results[name]
    _asked_once(result, desktop=True)
    _check(result, IDS)
    assert result["presence"] is None
    assert "presence plan" not in result["steps"]
    assert not any(ALL_TEXTS[PRESENCE] in html.unescape(page) for page in result["pages"])
    assert not any("presenca" in line for line in result["summary"])


@needs_windows
def test_the_presence_service_alone_has_the_same_time_limit(results: dict[str, Any]) -> None:
    result = results["presence-only"]
    _asked_once(result, desktop=False, grants=False)
    assert result["presence"]["Action"] == "install"
    assert result["log"] == [PRESENCE_DONE]
    assert result["waited"] == 90_000


@needs_windows
@pytest.mark.parametrize(
    ("name", "words"),
    [
        ("presence-declined", "Sem a permissao de administrador, o servico de presenca"),
        ("presence-fails", "O servico de presenca nao foi instalado agora"),
        ("presence-throws", "O servico de presenca nao foi instalado agora"),
        ("presence-changed", "Os arquivos do servico de presenca mudaram"),
        ("presence-refused", "O servico de presenca nao foi instalado agora"),
        ("presence-unfinished", "O servico de presenca ainda nao terminou"),
        ("presence-killed", "O servico de presenca nao foi instalado agora"),
    ],
)
def test_without_the_presence_service_the_installation_still_ends(
    results: dict[str, Any], name: str, words: str
) -> None:
    result = results[name]
    _asked_once(result, desktop=True)
    assert result["log"]
    (line,) = [line for line in result["summary"] if "presenca" in line]
    assert words in line
    assert f"  - {PRESENCE_OK}" not in result["summary"]


@needs_windows
def test_a_failure_of_one_service_keeps_the_other_parts(results: dict[str, Any]) -> None:
    for name in ("presence-fails", "presence-throws", "presence-refused"):
        assert results[name]["said"] == [SYSTEM_OK]
        assert f"  - {DESKTOP_OK}" in results[name]["summary"]
    result = results["desktop-fails-with-presence"]
    assert result["said"] == [SYSTEM_OK]
    assert f"  - {PRESENCE_OK}" in result["summary"]
    assert f"  - {DESKTOP_OK}" not in result["summary"]


@needs_windows
def test_the_sign_in_access_goes_in_the_step_of_the_desktop_service(
    results: dict[str, Any],
) -> None:
    for name in ("both", "all-parts"):
        sent = dict(results[name]["prelogon"])
        assert sent.pop("PrelogonToken") == "other"
        handoff = sent.pop("PrelogonHandoff")
        assert re.fullmatch(r"\\\\\.\\pipe\\uniover-presence-[0-9a-f]{32}", handoff)
        assert sent == PRELOGON_VALUES
        assert ALL_TEXTS[PRELOGON] in html.unescape(results[name]["shown"][0])
        assert results[name]["prompts"] == 1
    assert "desligado" in ALL_TEXTS[PRELOGON]
    for name in DESKTOP_CASES:
        if "plan" in results[name]["steps"] and name not in {
            "check-refused",
            "check-refused-alone",
        }:
            assert not results[name]["prelogon_left"]
            assert not any("handoff.bin" in text for text in results[name]["elevated"])


@needs_windows
def test_without_the_sign_in_access_the_desktop_service_is_installed(
    results: dict[str, Any],
) -> None:
    for name in ("prelogon-off-in-the-list", "prelogon-refused"):
        result = results[name]
        _asked_once(result, desktop=True)
        assert result["prelogon"] == {}
        assert ALL_TEXTS[PRELOGON] not in html.unescape(result["shown"][0])
        assert f"  - {DESKTOP_OK}" in result["summary"]
    assert results["prelogon-off-in-the-list"]["log"] == [DESKTOP_DONE]
    asked = "plan with the sign-in access"
    assert asked not in results["prelogon-off-in-the-list"]["steps"]
    assert asked in results["prelogon-refused"]["steps"]
    assert "tela de entrada" in results["prelogon-refused"]["log"][0]
    off = html.unescape(" ".join(results["desktop-off"]["pages"]))
    assert ALL_TEXTS[PRELOGON] not in off
    (line,) = [line for line in results["prelogon-fails"]["summary"] if DESKTOP_TEXT in line]
    assert "segue desligado" in line


@needs_windows
def test_a_long_address_leaves_out_only_what_does_not_fit(results: dict[str, Any]) -> None:
    for name, services in (("long-address", [PRESENCE, DESKTOP]), ("longer-address", [DESKTOP])):
        result = results[name]
        _asked_once(result, desktop=True)
        _check(result, IDS)
        assert result["length"] < 32767
        assert result["said"] == [SYSTEM_OK]
        page = html.unescape(result["shown"][0])
        assert [i for i in (*SERVICES, PRELOGON) if ALL_TEXTS[i] in page] == services
        assert result["prelogon"] == {}
        assert f"  - {DESKTOP_OK}" in result["summary"]
        assert (f"  - {PRESENCE_OK}" in result["summary"]) is (PRESENCE in services)
        assert not result["prelogon_left"]
        assert not result["handoff"]
    assert results["long-address"]["presence"]["token"] == "sealed"
    assert results["longer-address"]["presence"] is None


def test_the_desktop_script_takes_the_values_of_the_sign_in_access() -> None:
    head = (AGENT / "tools" / "install-desktop.ps1").read_text(encoding="ascii").split("\n)\n")[0]
    assert all(f"[string]${name} = ''" in head for name in (*PRELOGON_VALUES, "PrelogonHandoff"))


@needs_windows
def test_the_token_handoff_never_outlives_the_request(results: dict[str, Any]) -> None:
    asked = [name for name in DESKTOP_CASES if "presence plan" in results[name]["steps"]]
    # Without a plan nobody learns the path: the agent itself discards it.
    asked.remove("presence-refused")
    asked.remove("presence-elsewhere")
    # A file elsewhere is only read, with the rights of the account: nothing removes it.
    assert results["presence-elsewhere"]["presence"]["token"] == "sealed"
    assert results["presence-elsewhere"]["handoff"]
    assert "nao saiu" in results["presence-elsewhere"]["log"][-1]
    assert len(asked) >= 9
    assert not any(results[name]["handoff"] for name in asked)
    for name in asked:
        for text in (*results[name]["elevated"], *results[name]["log"], *results[name]["pages"]):
            assert "handoff.bin" not in text


def test_the_presence_script_takes_every_value_the_request_hands_over() -> None:
    script = INSTALLER.read_text(encoding="ascii")
    passed = re.search(r"\$name in @\((.*?)\)", _body(script, "Get-PresencePlan"))
    assert passed
    names = re.findall(r"'([^']*)'", passed[1])
    assert {*names, "InputsDigest"} == {*PRESENCE_VALUES}
    head = (AGENT / "tools" / "install-presence.ps1").read_text("ascii").split("\n)\n")[0]
    assert all(f"[string]${name} = ''" in head for name in (*names, "Handoff", "InputsDigest"))
