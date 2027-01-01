"""The only administrator request of `install-windows.ps1` fits in a Windows command line.

Real: the flow of the installer, the functions that ask the agent, build, measure and shorten the
request, and the text of the page. Stand-ins: the agent, the pipes, the request itself, the name of
the account and every other step of the installation. Nothing here needs Windows.
"""

import html
import json
import os
import re
import subprocess
from base64 import b64decode, b64encode
from pathlib import Path
from typing import Any

import pytest

from tests.test_install_desktop_prelogon import SHELL, TOOLS, needs_powershell

WINDOWS_LIMIT = 32_767  # of the whole line, with the mark of its end
SHIPPED: dict[str, Any] = json.loads((TOOLS / "windows-permissions.json").read_text("utf-8"))
TEXTS = {grant["id"]: grant["text"] for grant in SHIPPED["grants"] if grant["administrator"]}
PRESENCE, DESKTOP, PRELOGON = SERVICES = (
    "presence-service",
    "secure-desktop-service",
    "prelogon-access",
)
SETTINGS = [name for name in TEXTS if name not in SERVICES]
HARNESS = r"""
$ErrorActionPreference = 'Stop'
$root = $env:UNIOVER_TEST_ROOT
$cases = [IO.File]::ReadAllText((Join-Path $root 'cases.json')) | ConvertFrom-Json
$file = $env:UNIOVER_TEST_INSTALLER
$ast = [System.Management.Automation.Language.Parser]::ParseFile($file, [ref]$null, [ref]$null)
$kind = [System.Management.Automation.Language.FunctionDefinitionAst]
$wanted = @('Invoke-AutomaticInstall', 'Read-WindowsGrants', 'Get-ConsentText', 'Get-DesktopPlan',
    'Get-PresencePlan', 'Get-AdministratorCommand', 'Limit-AdministratorSteps',
    'Set-SystemSettings', 'Send-PresenceHandoff', 'Remove-PresenceHandoff', 'Get-TvState')
foreach ($fn in $ast.FindAll({ param($n) $n -is $kind -and $wanted -contains $n.Name }, $true)) {
    $account = '[Security.Principal.WindowsIdentity]::GetCurrent().User.Value'
    . ([scriptblock]::Create($fn.Extent.Text.Replace($account, "'S-1-5-21-1'")))
}
foreach ($list in @($ast.EndBlock.Statements |
            Where-Object { $_.Extent.Text -match '^\$(windows|service|account)Grants =' })) {
    . ([scriptblock]::Create($list.Extent.Text))
}
foreach ($name in @('Initialize-InstallFolder', 'Open-Page', 'New-Item', 'Remove-Item',
        'Stop-Agent', 'Move-LegacyLayout', 'Write-Readme', 'Backup-Environment', 'Get-AgentSource',
        'Set-StartupNames', 'Write-StartMenuShortcut', 'Set-ConfigValues', 'Get-BaseConfig',
        'Invoke-Prepare', 'Confirm-AgentPython', 'Invoke-SelfCheck', 'Write-AgentLauncher',
        'Register-AgentTask', 'Cleanup-OldStartupShortcuts', 'Start-AgentTask',
        'Remove-EnvironmentBackup', 'Write-InstallDiagnosis', 'Get-ConfigValue',
        'Save-PowerRecord', 'Limit-PowerRecord', 'Show-TvOutcome', 'Grant-PhoneFiles')) {
    Set-Item -LiteralPath "function:$name" -Value { }
}
$env:ProgramData = $root
function Install-Adb { 'adb' }
function Write-Host([string]$Message) { $script:told += $Message }
function Write-InstallLog([string]$Message) {
    if ($script:told -cnotcontains $Message) { $script:log += $Message }
}
function Show-Step($Step, $Message) { $script:page = $Message }
function Get-GrantManifest { [IO.File]::ReadAllText((Join-Path $root 'manifest.json')) }
function Find-Uv { 'Test-Uv' }
function Find-AgentPython { $case.python }
function Invoke-NativeLive { $global:LASTEXITCODE = 0 }
function Invoke-Native([scriptblock]$Run) { @{ Code = 0; Output = [string](& $Run) } }
function Test-Uv {
    if ($args -contains 'presence') { 'UNIOVER-PRESENCE=' + $case.presence } else {
        'UNIOVER-DESKTOP=' + $case.desktop
    }
}
function Assert-InsideRoot([string]$Path) { return $Path }
function Open-PresencePipe([byte[]]$Blob, [string]$Service) {
    $server = [pscustomobject]@{ Name = [Text.Encoding]::ASCII.GetString($Blob) }
    $server | Add-Member ScriptMethod Dispose { $script:closed += $this.Name }
    $script:presencePipe = @($script:presencePipe) + @{ Server = $server; Blob = $Blob
        Service = $Service; Sent = $true }
    return '\\.\pipe\uniover-presence-' + ('f' * 32)
}
function Start-Process {
    param($FilePath, $Verb, $WindowStyle, [switch]$Wait, [switch]$PassThru, $ArgumentList)
    $line = '"' + $FilePath + '" ' + ($ArgumentList -join ' ')
    $text = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($ArgumentList[-1]))
    $script:requests += @{ length = $line.Length; text = $text; page = $script:page
        closed = @($script:closed); files = @(Get-ChildItem $case.folder -Recurse -File |
                ForEach-Object { $_.Name }) }
    $code = 0
    if ($text -match "(?m)^\`$desktop = '.") { $code += 32 }
    if ($text -match "(?m)^\`$presence = '.") { $code += 256 }
    $process = [pscustomobject]@{ ExitCode = $code }
    $process | Add-Member ScriptMethod WaitForExit { param($Milliseconds) $true } -PassThru
}
$results = @{}
foreach ($case in $cases) {
    $script:log = @(); $script:told = @(); $script:closed = @(); $script:requests = @()
    $script:page = ''; $script:presencePipe = @(); $script:presenceHandoff = @()
    $script:releaseInputs = @{ InputsDigest = 'f' * 64; Hashes = @{ 'install-desktop.ps1' = 'f' * 64
            'install-prelogon.ps1' = 'f' * 64; 'install-presence.ps1' = 'f' * 64
            'unlock-trust.ps1' = 'f' * 64 } }
    $base = $root; $config = 'unused'; $source = $case.source; $AdministratorWaitSeconds = 1
    $Presence = 'on'; $SecureDesktop = 'on'; $tvKindGiven = $false
    . Invoke-AutomaticInstall
    $results[$case.name] = @{ log = @($script:log); told = @($script:told)
        closed = @($script:closed); requests = @($script:requests); ready = $script:prelogonReady
        grants = @($grants.Id)
        left = @(Get-ChildItem $case.folder -Recurse -File | ForEach-Object { $_.Name }) }
}
[IO.File]::WriteAllText((Join-Path $root 'results.json'), (ConvertTo-Json $results -Depth 5))
"""
ADDRESSES = {
    "ordinary": 30,
    "long": 1_500,
    "longer": 3_000,
    # Around the point where the sign-in access stops fitting.
    **{f"around-{size}": size for size in range(900, 1_301, 25)},
}


def _plan(folder: Path, service: str, values: dict[str, str]) -> str:
    handoff = folder / service / f"{service}.bin"
    handoff.parent.mkdir(parents=True)
    handoff.write_text(service, encoding="ascii")
    name = "Handoff" if service == "presence" else "PrelogonHandoff"
    return b64encode(json.dumps({**values, name: str(handoff)}).encode()).decode()


def _case(root: Path, name: str, address: str, source: str = "app") -> dict[str, str]:
    folder = root / name  # `source` has no drive: only Windows has a `C:`
    common = {"Source": source, "Uv": "C:\\uv\\uv.exe"}
    desktop = {**common, "RequesterSid": "S-1-5-21-1", "UnlockDevice": "pc"}
    desktop |= {"UnlockKeys": ",".join(["K" * 44] * 2)}
    desktop |= {"PrelogonApi": address, "PrelogonAgent": "sala-pc"}
    return {
        "name": name,
        "folder": str(folder),
        "source": source,
        "python": "C:\\python\\python.exe",
        "desktop": _plan(folder, "prelogon", desktop),
        "presence": _plan(folder, "presence", {**common, "ApiUrl": address, "AgentId": "sala-pc"}),
    }


@pytest.fixture(scope="module")
def ran(tmp_path_factory: pytest.TempPathFactory) -> dict[str, dict[str, Any]]:
    root = tmp_path_factory.mktemp("limit")
    start = "https://api.example.test/"
    cases = [_case(root, name, start.ljust(size, "a")) for name, size in ADDRESSES.items()]
    cases.append(_case(root, "nothing-fits", start, "a" * 5_000))
    (root / "cases.json").write_text(json.dumps(cases), encoding="ascii")
    (root / "manifest.json").write_text(json.dumps(SHIPPED), encoding="ascii")
    (root / "harness.ps1").write_text(HARNESS, encoding="ascii")
    assert SHELL
    done = subprocess.run(  # noqa: S603 - the system PowerShell with the test's own script
        [SHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(root / "harness.ps1")],
        env={k: v for k, v in os.environ.items() if k.upper() != "PSMODULEPATH"}
        | {
            "UNIOVER_TEST_ROOT": str(root),
            "UNIOVER_TEST_INSTALLER": str(TOOLS / "install-windows.ps1"),
        },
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


def _step(text: str, name: str) -> dict[str, Any]:
    data = re.search(rf"(?m)^\${name} = '(.*)'", text)
    assert data
    values: dict[str, Any] = json.loads(b64decode(data[1])) if data[1] else {}
    return values


def _check(result: dict[str, Any], services: list[str]) -> None:
    """One request that fits, with the settings and `services`, and no trace of the others."""
    (request,) = result["requests"]
    assert request["length"] < WINDOWS_LIMIT
    assert f"'{','.join(SETTINGS)}' -split" in request["text"]
    listed = [name for name, text in TEXTS.items() if text in html.unescape(request["page"])]
    assert listed == [*SETTINGS, *services]
    assert [name for name in result["grants"] if name in TEXTS] == listed
    assert result["ready"] is (PRELOGON in services)

    desktop, presence = (_step(request["text"], name) for name in ("desktop", "presence"))
    assert bool(desktop) is (DESKTOP in services)
    assert bool(presence) is (PRESENCE in services)
    prelogon = [name for name in desktop if name.startswith("Prelogon")]
    assert len(prelogon) == (3 if PRELOGON in services else 0)

    # What was left out is already gone when the request opens; the rest waits for its reader.
    handoffs = {PRESENCE: "presence", PRELOGON: "prelogon"}
    kept = {value for name, value in handoffs.items() if name in services}
    assert {name.removesuffix(".bin") for name in request["files"]} == kept
    assert sorted(request["closed"]) == sorted({*handoffs.values()} - kept)
    assert sorted(result["closed"]) == ["prelogon", "presence"]
    assert result["left"] == []

    told = "\n".join(result["told"])
    assert "Energia, rede e firewall ajustados" in told
    assert ("O app mostra este PC ligado" in told) is (PRESENCE in services)
    assert ("O controle funciona tambem na tela de bloqueio" in told) is (DESKTOP in services)


def _left_out(result: dict[str, Any]) -> list[tuple[str, int]]:
    found = [re.search(r"^(.*) fora do pedido .* (\d+) caracteres", x) for x in result["log"]]
    return [(line[1], int(line[2])) for line in found if line]


@needs_powershell
def test_an_ordinary_address_loses_nothing(ran: dict[str, dict[str, Any]]) -> None:
    _check(ran["ordinary"], [*SERVICES])
    assert _left_out(ran["ordinary"]) == []
    assert len(ran["ordinary"]["log"]) == 2  # the two services were installed


@needs_powershell
@pytest.mark.parametrize(
    ("name", "services", "out"),
    [
        ("long", [PRESENCE, DESKTOP], ["prelogon-access"]),
        ("longer", [DESKTOP], ["prelogon-access", "presence-service"]),
        ("nothing-fits", [], ["prelogon-access", "presence-service", "secure-desktop-service"]),
    ],
)
def test_what_does_not_fit_is_left_out_everywhere(
    ran: dict[str, dict[str, Any]], name: str, services: list[str], out: list[str]
) -> None:
    result = ran[name]
    _check(result, services)
    assert [service for service, _ in _left_out(result)] == out
    assert all(length > WINDOWS_LIMIT for _, length in _left_out(result))
    assert not any("api.example.test" in line for line in result["log"])
    told = "\n".join(result["told"])
    assert ("presenca nao foi instalado agora" in told) is (PRESENCE in out)
    assert ("bloqueio nao foi instalado agora" in told) is (DESKTOP in out)


@needs_powershell
def test_only_a_line_windows_would_refuse_is_shortened(ran: dict[str, dict[str, Any]]) -> None:
    margin = 100
    kept = []
    for name in (name for name in ADDRESSES if name.startswith("around-")):
        out = _left_out(ran[name])
        kept.append(not out)
        _check(ran[name], [PRESENCE, DESKTOP] if out else [*SERVICES])
        assert all(length > WINDOWS_LIMIT - margin for _, length in out)
    assert kept == sorted(kept, reverse=True)
    assert {*kept} == {True, False}
