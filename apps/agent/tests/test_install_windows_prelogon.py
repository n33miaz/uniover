"""The sign-in access in the only administrator request of `install-windows.ps1` (ADR 0046).

Real: the functions that read the answer of the agent, hand the sealed secrets over and read the end
of the request. Stand-ins: the agent, the pipes, the request itself and the name of the account.
Nothing here needs Windows; `test_windows_permissions.py` runs the whole installer there.
"""

import json
import os
import subprocess
from base64 import b64encode
from typing import Any

import pytest

from tests.test_install_desktop_prelogon import SHELL, TOOLS, needs_powershell

HARNESS = r"""
$ErrorActionPreference = 'Stop'
$root = $env:UNIOVER_TEST_ROOT
$cases = [IO.File]::ReadAllText((Join-Path $root 'cases.json')) | ConvertFrom-Json
$file = $env:UNIOVER_TEST_INSTALLER
$ast = [System.Management.Automation.Language.Parser]::ParseFile($file, [ref]$null, [ref]$null)
$kind = [System.Management.Automation.Language.FunctionDefinitionAst]
$wanted = @('Get-DesktopPlan', 'Send-PresenceHandoff', 'Remove-PresenceHandoff',
    'Get-AdministratorCommand', 'Set-SystemSettings')
foreach ($fn in $ast.FindAll({ param($n) $n -is $kind -and $wanted -contains $n.Name }, $true)) {
    $account = '[Security.Principal.WindowsIdentity]::GetCurrent().User.Value'
    . ([scriptblock]::Create($fn.Extent.Text.Replace($account, "'S-1-5-21-1'")))
}
$env:ProgramData = $root
function Write-InstallLog([string]$Message) { $script:log += $Message }
function Test-Uv { $script:asked += $args -join ' ' }
function Invoke-Native([scriptblock]$Run) {
    [void](& $Run)
    @{ Code = 0; Output = $case.output }
}
function Assert-InsideRoot([string]$Path) { return $Path }
function Open-PresencePipe([byte[]]$Blob, [string]$Service) {
    $script:opened += [Text.Encoding]::ASCII.GetString($Blob)
    return 'the pipe'
}
function New-Pipe([string]$Name, [bool]$Reader) {
    $server = [pscustomobject]@{ Name = $Name }
    $server | Add-Member ScriptMethod EndWaitForConnection { param($Wait) }
    $server | Add-Member ScriptMethod Write {
        param($Bytes, $From, $Length)
        $script:given += $this.Name
    }
    $server | Add-Member ScriptMethod Dispose { $script:gone += $this.Name }
    return @{ Server = $server; Blob = [byte[]]@(1); Sent = $false
        Wait = [pscustomobject]@{ IsCompleted = $Reader } }
}
function Start-Process {
    param($FilePath, $Verb, $WindowStyle, [switch]$Wait, [switch]$PassThru, $ArgumentList)
    $process = [pscustomobject]@{ ExitCode = $case.exit }
    $process | Add-Member ScriptMethod WaitForExit { param($Milliseconds) $true } -PassThru
}
$results = @{}
foreach ($case in $cases) {
    $script:asked = @()
    $script:log = @(); $script:opened = @(); $script:given = @(); $script:gone = @()
    $script:presencePipe = @(); $script:presenceHandoff = @(); $script:prelogonReady = $false
    $script:desktopLine = ''; $script:releaseInputs = @{ InputsDigest = 'd' }
    $source = $root; $AdministratorWaitSeconds = 1; $step = ''; $order = @()
    if ($case.output) {
        $plan = Get-DesktopPlan 'Test-Uv' ([bool]$case.wanted)
        $step = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($plan))
        Remove-PresenceHandoff
    } elseif ($case.pipes) {
        $pipes = @((New-Pipe 'presence' $false), (New-Pipe 'prelogon' $false))
        $script:presencePipe = $pipes
        $order += Send-PresenceHandoff
        $pipes[1].Wait.IsCompleted = $true
        $order += Send-PresenceHandoff
        $pipes[0].Wait.IsCompleted = $true
        $order += Send-PresenceHandoff
        $order += Send-PresenceHandoff
        Remove-PresenceHandoff
        $order += @($script:presencePipe).Count
    } else { [void](Set-SystemSettings '' @() 'AAAA') }
    $results[$case.name] = @{
        step = $step; log = @($script:log); opened = @($script:opened); given = @($script:given)
        gone = @($script:gone); order = @($order); line = $script:desktopLine
        ready = $script:prelogonReady; asked = @($script:asked)
    }
}
[IO.File]::WriteAllText((Join-Path $root 'results.json'), (ConvertTo-Json $results -Depth 4))
"""
ENDS = {
    32: "funciona tambem",
    160: "segue desligado",
    128: "reinicie",
    64: "mudaram",
    96: "nao foi",
}


@pytest.fixture(scope="module")
def ran(tmp_path_factory: pytest.TempPathFactory) -> dict[str, dict[str, Any]]:
    root = tmp_path_factory.mktemp("installer")

    def plan(name: str, **changes: str) -> str:
        folder = root / name
        folder.mkdir()
        (folder / "handoff.bin").write_text("sealed", encoding="ascii")
        values = {"Source": "s", "Uv": "u", "RequesterSid": "r", "Unexpected": "x"}
        values |= {"PrelogonHandoff": str(folder / "handoff.bin")}
        values |= {"PrelogonApi": "https://a.test", "PrelogonAgent": "sala"} | changes
        given = {key: value for key, value in values.items() if value}
        line = "UNIOVER-DESKTOP=" + b64encode(json.dumps(given).encode()).decode()
        return f"{line}\nO acesso segue desligado: HTTP 404."

    none = {"PrelogonHandoff": "", "PrelogonApi": "", "PrelogonAgent": ""}
    cases: list[dict[str, Any]] = [
        {"name": "given", "output": plan("given"), "wanted": True},
        {"name": "off-in-the-list", "output": plan("off-in-the-list"), "wanted": False},
        {"name": "no-credential", "output": plan("no-credential", **none), "wanted": True},
        {
            "name": "unreadable",
            "output": plan("unreadable", PrelogonHandoff=str(root / "absent" / "x")),
            "wanted": True,
        },
        {"name": "pipes", "pipes": True},
        *({"name": str(code), "exit": code} for code in ENDS),
    ]
    empty = {"output": "", "pipes": False, "wanted": False, "exit": 0}
    (root / "cases.json").write_text(json.dumps([empty | case for case in cases]), "ascii")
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
    for name, result in found.items():
        result["left"] = (root / name / "handoff.bin").exists()
    return found


@needs_powershell
def test_the_credential_enters_the_step_by_a_pipe(ran: dict[str, dict[str, Any]]) -> None:
    result = ran["given"]
    step = json.loads(result["step"])
    assert step["PrelogonHandoff"] == "the pipe"
    assert (step["PrelogonApi"], step["PrelogonAgent"]) == ("https://a.test", "sala")
    assert result["opened"] == ["sealed"]
    assert result["ready"] is True
    assert "Unexpected" not in step
    assert not result["left"]


@needs_powershell
@pytest.mark.parametrize("name", ["off-in-the-list", "no-credential", "unreadable"])
def test_without_the_credential_the_desktop_service_is_still_asked_for(
    ran: dict[str, dict[str, Any]], name: str
) -> None:
    result = ran[name]
    step = json.loads(result["step"])
    assert (step["Action"], step["Source"]) == ("install", "s")
    assert not any(key.startswith("Prelogon") for key in step)
    assert result["ready"] is False
    if name == "off-in-the-list":
        assert not result["left"]
        assert result["log"] == []
    else:
        assert any("tela de entrada" in line for line in result["log"])
    if name == "no-credential":
        assert "HTTP 404" in result["log"][0]
        assert "UNIOVER-DESKTOP" not in result["log"][0]


@needs_powershell
def test_the_agent_is_told_whether_the_access_was_chosen(ran: dict[str, dict[str, Any]]) -> None:
    for name, end in (("given", " --prelogon"), ("off-in-the-list", "")):
        (command,) = ran[name]["asked"]
        assert command.endswith(f"-m uniover_agent.composition.secure_desktop{end}")


@needs_powershell
def test_each_secret_waits_for_its_own_reader(ran: dict[str, dict[str, Any]]) -> None:
    result = ran["pipes"]
    # The second reader may come first, and nothing is delivered twice.
    assert result["order"] == [False, False, True, True, 0]
    assert result["given"] == ["prelogon", "presence"]
    assert result["gone"] == ["presence", "prelogon"]


@needs_powershell
@pytest.mark.parametrize("code", ENDS)
def test_the_end_of_the_request_has_its_sentence(ran: dict[str, dict[str, Any]], code: int) -> None:
    assert ENDS[code] in ran[str(code)]["line"]


def test_the_step_of_the_package_includes_the_script() -> None:
    script = (TOOLS / "install-windows.ps1").read_text(encoding="ascii")
    assert "tools/(?:install-desktop|install-prelogon|install-presence|unlock-trust)" in script
    step = script[script.index("$desktop = '__DESKTOP__'") :].split("exit $failed")[0]
    assert "5 { $failed += 160 }" in step
