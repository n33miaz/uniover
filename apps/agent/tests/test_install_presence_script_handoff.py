"""A passagem do token entre o instalador e o passo elevado, no Windows PowerShell."""

import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from tests.test_install_presence_script import (
    SCRIPT,
    Layout,
    Run,
    handed_over,
    powershell,
    run_harness,
    write,
)
from uniover_agent.adapters.presence_pipe import PIPE_PREFIX

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell só no Windows")

# A leitura da passagem e o `Install-Data` de verdade, com as ACLs só anotadas.
HANDOFF_HARNESS = r"""
$ErrorActionPreference = 'Stop'
$root = $env:UNIOVER_TEST_ROOT
. $env:UNIOVER_TEST_SCRIPT -Action install -Handoff $env:UNIOVER_TEST_HANDOFF -AgentId sala-pc `
    -ApiUrl https://api.exemplo.com
$DataParent = Join-Path $root 'pd\UniOver'
$DataRoot = Join-Path $DataParent 'presence'
$DataLogs = Join-Path $DataRoot 'logs'
foreach ($path in @($DataParent, $DataRoot, $DataLogs)) {
    if (-not $path.StartsWith($root + '\')) { throw "fora da pasta do teste: $path" }
}
$TrustedOwners += [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
function Set-ProtectedAcl([string]$Path, [object[]]$Rules) { }
function New-ProtectedFolder([string]$Path, [object[]]$Rules) {
    New-Item -ItemType Directory -Path $Path | Out-Null
}
function Write-Log([string]$Message) { }
$HandoffWaitSeconds = 1
try {
    if (Get-Command Read-Handoff -ErrorAction SilentlyContinue) { Read-Handoff }
    Install-Data
    $result = 'ok'
} catch {
    $result = 'failed: ' + $_.Exception.Message
}
$written = Join-Path $DataRoot 'token.bin'
if (Test-Path -LiteralPath $written) {
    Write-Output ('CALL token:' + [IO.File]::ReadAllText($written))
}
$seen = Get-Variable Requester -ValueOnly -ErrorAction SilentlyContinue
# Both ends run with this token: its default owner is the user, or Administrators when elevated.
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().Owner.Value
Write-Output ('CALL requester:' + ($seen -eq $owner))
Write-Output "RESULT $result"
"""


def read_handoff(root: Path, handoff: str) -> Run:
    return run_harness(Layout(root), HANDOFF_HARNESS, extra={"UNIOVER_TEST_HANDOFF": handoff})


def test_the_elevated_step_reads_what_the_agent_hands_over(tmp_path: Path) -> None:
    with handed_over(b"sealed") as pipe:
        run = read_handoff(tmp_path, str(pipe))
    assert run.result == "ok"
    assert run.calls == ["token:sealed", "requester:True"]


# The side of the installer, in a process of its own: serves until the other one has read.
INSTALLER_SIDE = r"""
$ErrorActionPreference = 'Stop'
$parser = [Management.Automation.Language.Parser]
$ast = $parser::ParseFile($env:UNIOVER_TEST_INSTALLER, [ref]$null, [ref]$null)
$kind = [Management.Automation.Language.FunctionDefinitionAst]
$names = 'Open-PresencePipe', 'Send-PresenceHandoff', 'Get-FolderAccounts'
foreach ($found in $ast.FindAll({ param($n) $n -is $kind -and $names -contains $n.Name }, $true)) {
    . ([scriptblock]::Create($found.Extent.Text))
}
function Write-InstallLog([string]$Message) { [Console]::Error.WriteLine($Message) }
[Console]::Out.WriteLine((Open-PresencePipe ([Text.Encoding]::ASCII.GetBytes('sealed'))))
while (-not (Send-PresenceHandoff)) { Start-Sleep -Milliseconds 50 }
[void][Console]::In.ReadLine()
"""


@pytest.mark.parametrize("version", ["5.1", "7"])
def test_the_elevated_step_reads_what_the_installer_hands_over(
    tmp_path: Path, version: str
) -> None:
    shell = powershell() if version == "5.1" else shutil.which("pwsh")
    if shell is None:
        pytest.skip("PowerShell 7 is not installed")
    script = tmp_path / "installer-side.ps1"
    write(script, INSTALLER_SIDE)
    environment = {key: value for key, value in os.environ.items() if key != "PSMODULEPATH"}
    environment["UNIOVER_TEST_INSTALLER"] = str(SCRIPT.with_name("install-windows.ps1"))
    with subprocess.Popen(  # noqa: S603 - a PowerShell of this PC with the text of the test
        [shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        env=environment,
    ) as installer:
        assert installer.stdin is not None
        assert installer.stdout is not None
        try:
            run = read_handoff(tmp_path, installer.stdout.readline().strip())
            installer.stdin.write("\n")
            installer.stdin.close()
            assert installer.wait(20) == 0
        finally:
            installer.kill()
    assert run.result == "ok"
    assert run.calls == ["token:sealed", "requester:True"]


def test_the_installer_pipe_names_only_options_that_net_6_has() -> None:
    """PowerShell 7.2 runs on .NET 6, where naming `FirstPipeInstance` fails the conversion."""
    source = SCRIPT.with_name("install-windows.ps1").read_text(encoding="utf-8-sig")
    body = source.partition("function Open-PresencePipe(")[2].partition("\n}\n")[0]
    calls = [line for line in body.splitlines() if "'Out'" in line]
    assert len(calls) == 2
    for call in calls:
        # One instance at most: both runtimes then ask Windows for the first instance by themselves.
        assert "'Out', 1, 'Byte', 'Asynchronous', " in call


# The installer's pipe, on a name that another server already holds with room for more instances.
TAKEN_NAME = r"""
$ErrorActionPreference = 'Stop'
$parser = [Management.Automation.Language.Parser]
$ast = $parser::ParseFile($env:UNIOVER_TEST_INSTALLER, [ref]$null, [ref]$null)
$kind = [Management.Automation.Language.FunctionDefinitionAst]
$names = 'Open-PresencePipe', 'Get-FolderAccounts'
$taken = 'uniover-presence-test-' + [Guid]::NewGuid().ToString('N')
foreach ($found in $ast.FindAll({ param($n) $n -is $kind -and $names -contains $n.Name }, $true)) {
    $guid = "'uniover-presence-' + [Guid]::NewGuid().ToString('N')"
    $text = $found.Extent.Text.Replace($guid, '$taken')
    . ([scriptblock]::Create($text))
}
$other = New-Object System.IO.Pipes.NamedPipeServerStream($taken, 'Out', -1, 'Byte', 'Asynchronous')
try { [void](Open-PresencePipe (New-Object byte[] 6)); 'created' }
catch { $_.Exception.GetBaseException().GetType().Name }
finally { $other.Dispose() }
"""


@pytest.mark.parametrize("version", ["5.1", "7"])
def test_the_installer_refuses_a_pipe_name_already_taken(tmp_path: Path, version: str) -> None:
    shell = powershell() if version == "5.1" else shutil.which("pwsh")
    if shell is None:
        pytest.skip("PowerShell 7 is not installed")
    script = tmp_path / "taken-name.ps1"
    write(script, TAKEN_NAME)
    environment = {key: value for key, value in os.environ.items() if key != "PSMODULEPATH"}
    environment["UNIOVER_TEST_INSTALLER"] = str(SCRIPT.with_name("install-windows.ps1"))
    result = subprocess.run(  # noqa: S603 - a PowerShell of this PC with the text of the test
        [shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
        capture_output=True,
        text=True,
        env=environment,
        timeout=60,
        check=True,
    )
    assert result.stdout.strip() == "UnauthorizedAccessException"


@pytest.mark.parametrize("prefix", ["", "\\\\?\\", "\\\\.\\"], ids=["plain", "long", "device"])
def test_a_file_named_as_the_handoff_survives_and_is_not_read(tmp_path: Path, prefix: str) -> None:
    """The elevated step reaches files that the caller does not: a path never says what to open."""
    protected = tmp_path / "protected.bin"
    write(protected, "of an administrator")
    run = read_handoff(tmp_path, prefix + str(protected))
    assert protected.read_text(encoding="ascii") == "of an administrator"
    assert run.result == "failed: passagem do token fora do formato"
    assert not [call for call in run.calls if call.startswith("token:")]


def test_a_handoff_larger_than_a_token_is_refused(tmp_path: Path) -> None:
    with handed_over(b"x" * 4097) as pipe:
        run = read_handoff(tmp_path, str(pipe))
    assert run.result == "failed: passagem do token fora do tamanho esperado"


def test_a_handoff_nobody_serves_fails_instead_of_waiting(tmp_path: Path) -> None:
    run = read_handoff(tmp_path, PIPE_PREFIX + "0" * 32)
    assert run.result.startswith("failed: ")
