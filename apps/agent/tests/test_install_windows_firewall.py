"""The direct channel firewall rule of `install-windows.ps1`.

The elevated script runs for real in Windows PowerShell 5.1, but every command that would reach the
system (firewall, power, network adapter, elevation) is a stand-in kept in memory.
"""

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="needs Windows PowerShell")

AGENT = Path(__file__).resolve().parents[1]
INSTALLER = AGENT / "tools" / "install-windows.ps1"
POWERSHELL = str(
    Path(os.environ.get("SystemRoot", r"C:\Windows"))
    / "System32/WindowsPowerShell/v1.0/powershell.exe"
)
PYTHON = "C:\\Users\\Jo\u00e3o d'\u00c1vila \u2019x\\uv\\python.exe"

HARNESS = r"""
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$case = [IO.File]::ReadAllText($env:UNIOVER_TEST_CASE) | ConvertFrom-Json
$parser = [System.Management.Automation.Language.Parser]
$ast = $parser::ParseFile($env:UNIOVER_TEST_INSTALLER, [ref]$null, [ref]$null)
$kind = [System.Management.Automation.Language.FunctionDefinitionAst]
$wanted = @('Get-AdministratorCommand', 'Set-SystemSettings', 'Invoke-Native',
    'Get-PythonImage', 'Find-AgentPython', 'Confirm-AgentPython')
foreach ($fn in $ast.FindAll({ param($n) $n -is $kind -and $wanted -contains $n.Name }, $true)) {
    . ([scriptblock]::Create($fn.Extent.Text))
}
$script:rules = @($case.rules | Where-Object { $_ })
$script:log = @()
$script:prompts = 0
function Write-InstallLog([string]$Message) { $script:log += $Message }
function Invoke-NetworkStep($What, $Failure, $Attempt) { & $Attempt $true }
function Get-NetAdapter { param([switch]$Physical, $ErrorAction) }
function Test-PowerCfg { $global:LASTEXITCODE = 0 }
function Get-NetFirewallRule {
    param($Name, $Direction, $Action, $ErrorAction)
    $script:rules | Where-Object {
        (-not $Name -or $_.Name -eq $Name) -and
        (-not $Direction -or $_.Direction -eq $Direction) -and
        (-not $Action -or $_.Action -eq $Action)
    }
}
function Get-NetFirewallApplicationFilter {
    param([Parameter(ValueFromPipeline)]$Rule)
    process { [pscustomobject]@{ Program = $Rule.Program } }
}
function Remove-NetFirewallRule {
    param([Parameter(ValueFromPipeline)]$Rule)
    process {
        if ($case.fail -eq 'remove-block' -and $Rule.Action -eq 'Block') { throw 'denied' }
        $script:rules = @($script:rules | Where-Object { $_.Name -ne $Rule.Name })
    }
}
function New-NetFirewallRule {
    param($Name, $DisplayName, $Direction, $Protocol, $LocalPort, $Program, $Action,
        [string[]]$Profile, $RemoteAddress, $ErrorAction)
    if ($case.fail -eq 'create' -and $Program) { throw 'denied' }
    $script:rules += [pscustomobject]@{ Name = $Name; Direction = $Direction; Protocol = $Protocol
        LocalPort = $LocalPort; Program = $Program; Action = $Action
        Profile = ($Profile -join ','); RemoteAddress = $RemoteAddress }
}
function Start-Process {
    param($FilePath, $Verb, $WindowStyle, [switch]$Wait, [switch]$PassThru, $ArgumentList)
    $script:prompts++
    if ($case.fail -eq 'refused') { throw 'refused' }
    $text = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($ArgumentList[-1]))
    $safe = $text -replace '(?m)^\$powercfg = .*$', '$$powercfg = "Test-PowerCfg"'
    $safe = $safe -replace 'exit \$failed', '$failed'
    if ($safe -eq $text -or $safe -match "powercfg\.exe'") { throw 'stand-ins not applied' }
    [pscustomobject]@{ ExitCode = [int](& ([scriptblock]::Create($safe)) | Select-Object -Last 1) }
}
$said = @()
foreach ($python in @($case.pythons)) { $said += [string](Set-SystemSettings $python) }
$found = $null
if ($case.uv) {
    $base = $case.base
    $found = Find-AgentPython $case.uv
    Confirm-AgentPython 'C:\other\python.exe'
}
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
@{ rules = @($script:rules); log = @($script:log); prompts = $script:prompts; said = $said
   sid = $sid; found = $found } | ConvertTo-Json -Depth 4 -Compress
"""


def _run(tmp_path: Path, **case: Any) -> dict[str, Any]:
    spec = tmp_path / "case.json"
    spec.write_text(json.dumps({"pythons": [], "rules": [], "fail": "", **case}), encoding="utf-8")
    script = tmp_path / "harness.ps1"
    script.write_text(HARNESS, encoding="ascii")
    done = subprocess.run(  # noqa: S603 - system PowerShell with stand-ins
        [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
        env={
            **os.environ,
            "UNIOVER_TEST_CASE": str(spec),
            "UNIOVER_TEST_INSTALLER": str(INSTALLER),
        },
        capture_output=True,
        encoding="utf-8",
        timeout=60,
        stdin=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    result: dict[str, Any] = json.loads(done.stdout)
    return result


def _direct(result: dict[str, Any]) -> list[dict[str, Any]]:
    return [rule for rule in result["rules"] if rule["Name"].startswith("UniOver-Direct-UDP-In-")]


def _block(name: str, program: str = PYTHON, profile: int = 3) -> dict[str, Any]:
    return {
        "Name": name,
        "Direction": "Inbound",
        "Action": "Block",
        "Profile": profile,
        "Program": program,
    }


def test_the_rule_allows_only_local_udp_to_the_agent_interpreter(tmp_path: Path) -> None:
    result = _run(tmp_path, pythons=[PYTHON])
    assert _direct(result) == [
        {
            "Name": f"UniOver-Direct-UDP-In-{result['sid']}",
            "Direction": "Inbound",
            "Protocol": "UDP",
            "LocalPort": None,
            "Program": PYTHON,
            "Action": "Allow",
            "Profile": "Private,Domain",
            "RemoteAddress": "LocalSubnet",
        }
    ]
    assert result["prompts"] == 1
    assert result["log"] == []


def test_running_again_follows_the_new_path_without_a_second_rule(tmp_path: Path) -> None:
    moved = "C:\\new\\python.exe"
    other = {**_block("UniOver-Direct-UDP-In-S-1-5-21-9"), "Action": "Allow"}
    result = _run(tmp_path, pythons=[PYTHON, PYTHON, moved], rules=[other])
    assert [rule["Program"] for rule in _direct(result)] == [PYTHON, moved]
    assert len(result["rules"]) == 3  # the other account's rule, this one and the TV discovery


def test_only_the_block_windows_made_for_this_interpreter_leaves(tmp_path: Path) -> None:
    kept = [
        _block("UDP Query User{2}other", "C:\\other\\python.exe"),
        _block("UDP Query User{3}public", profile=4),
        _block("TCP Query User{4}"),
        _block("made-by-hand"),
    ]
    result = _run(
        tmp_path, pythons=[PYTHON], rules=[_block("UDP Query User{1}", PYTHON.lower()), *kept]
    )
    blocks = [rule["Name"] for rule in result["rules"] if rule["Action"] == "Block"]
    assert blocks == [rule["Name"] for rule in kept]


@pytest.mark.parametrize("fail", ["create", "remove-block", "refused"])
def test_a_failure_is_logged_and_does_not_stop_the_installation(tmp_path: Path, fail: str) -> None:
    result = _run(tmp_path, pythons=[PYTHON], rules=[_block("UDP Query User{1}")], fail=fail)
    assert len(result["log"]) == 1
    assert ("codigo 8" in result["log"][0]) is (fail != "refused")
    assert result["said"][0]
    assert "Energia, rede e firewall ajustados" not in result["said"][0]


def test_without_an_interpreter_the_other_settings_still_apply(tmp_path: Path) -> None:
    result = _run(tmp_path, pythons=[None])
    assert [rule["Name"] for rule in result["rules"]] == ["UniOver-SSDP-In"]
    assert "ficou de fora" in result["said"][0]


def test_the_interpreter_is_the_base_one_and_a_later_change_is_logged(tmp_path: Path) -> None:
    base = tmp_path / "UniOver"
    subprocess.run(  # noqa: S603 - the test interpreter creating a venv in tmp_path
        [sys.executable, "-m", "venv", "--without-pip", str(base / "runtime" / "venv")],
        check=True,
        timeout=60,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    uv = tmp_path / "uv.cmd"
    # Stand-in for uv: drops `run --no-project --no-dev --python 3.14 python` and runs a venv.
    uv.write_text(
        f'@"{base}\\runtime\\venv\\Scripts\\python.exe" %7 %8 %9 -c "import os,sys;'
        "print('UNIOVER-PYTHON='+os.path.realpath(sys._base_executable))\"\n",
        encoding="ascii",
    )
    result = _run(tmp_path, uv=str(uv), base=str(base))
    expected = os.path.realpath(getattr(sys, "_base_executable", sys.executable))
    assert result["found"].lower() == expected.lower()
    assert len(result["log"]) == 1
    assert "C:\\other\\python.exe" in result["log"][0]


def test_the_person_reads_about_the_rule_before_the_only_prompt() -> None:
    text = INSTALLER.read_text(encoding="ascii")
    version = (AGENT / ".python-version").read_text(encoding="ascii").strip()
    assert f"--no-project --no-dev --python {version} python" in text
    flow = text[text.index("function Invoke-AutomaticInstall") :]
    assert "deixar o celular falar direto com este PC" in flow
    assert flow.index("$consent = ") < flow.index("Set-SystemSettings $agentPython")
    assert text[text.index("function Set-SystemSettings") :].count("-Verb RunAs") == 1
