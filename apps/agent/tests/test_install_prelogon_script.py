"""`install-prelogon.ps1` (ADR 0046) in Windows PowerShell, on a PC that only exists in the test.

Real: the script, its files and access lists, the pipe that hands the credential over, and the
agent's own loaders of `prelogon.json` and `unlock.json`. Stand-ins: elevation, the Service Control
Manager, `sc.exe` and the Firewall, which keep their state in `pc.json` from one run to the next.
"""

import base64
import json
import os
import re
import subprocess
import sys
import threading
from collections.abc import Callable
from contextlib import nullcontext
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest

from tests.support_unlock_step import OLD as LOCK
from tests.support_unlock_step import PYTHON, _icacls
from tests.test_install_presence_script import handed_over, junction
from uniover_agent.adapters import presence_elevation
from uniover_agent.adapters.presence_elevation import powershell_path
from uniover_agent.adapters.presence_files import seal, unseal
from uniover_agent.core.pc.prelogon import PRELOGON_SERVICE, PRELOGON_SID

_BUILTIN_ADMIN_SID = re.compile(r"S-1-5-21(?:-\d+){3}-500")


def _expected_ace_sids(user_sid: str) -> set[str]:
    """Os SIDs esperados nos ACEs; o Windows abrevia o Administrador embutido (-500) como LA."""
    user = "LA" if _BUILTIN_ADMIN_SID.fullmatch(user_sid) else user_sid
    return {user, "BA", "SY"}


pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell only")

AGENT = Path(__file__).resolve().parents[1]
SCRIPT = AGENT / "tools" / "install-prelogon.ps1"
ADMINS, SYSTEM, USERS = "S-1-5-32-544", "S-1-5-18", "S-1-5-32-545"
FIRST, SECOND = "first-" + "a" * 32, "second-" + "b" * 32
VPN = "100.64.0.0/10"
RULE = "UniOver-Prelogon-UDP-In"

HARNESS = r"""
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$ErrorActionPreference = 'Stop'
$root = $env:UNIOVER_TEST_ROOT
$given = @{ Action = $env:UNIOVER_TEST_ACTION; ServiceWaitSeconds = 5 }
$DesktopUpdate = $given.Action -eq 'desktop update'
if ($DesktopUpdate) { $given.Action = 'install' }
if ($env:UNIOVER_TEST_HANDOFF) {
    $given += @{
        Handoff = $env:UNIOVER_TEST_HANDOFF; ApiUrl = $env:UNIOVER_TEST_API; AgentId = 'sala-pc'
        ExtraRanges = $env:UNIOVER_TEST_RANGES
    }
}
if ($env:UNIOVER_TEST_RANGES) { $given.ExtraRanges = $env:UNIOVER_TEST_RANGES }
. $env:UNIOVER_TEST_SCRIPT @given
$LockWaitSeconds = [int]$env:UNIOVER_TEST_WAIT
Assert-PrelogonPaths
$ProgramFilesRoot = Join-Path $root 'pf'
$ProgramDataRoot = Join-Path $root 'pd'
$ProgramParent = Join-Path $ProgramFilesRoot 'UniOver'
$ProgramRoot = Join-Path $ProgramParent 'desktop'
$DataParent = Join-Path $ProgramDataRoot 'UniOver'
$DesktopData = Join-Path $DataParent 'desktop'
$DataRoot = Join-Path $DataParent 'prelogon'
$DataLogs = Join-Path $DataRoot 'logs'
foreach ($path in @($ProgramRoot, $DataRoot, $DesktopData, $DataLogs)) {
    if (-not $path.StartsWith($root + '\')) { throw "outside the test folder: $path" }
}
Assert-PrelogonPaths
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
# The test account counts as Administrators; OWNER RIGHTS comes with the folders of pytest.
$TrustedOwners += @($me.Value, 'S-1-3-4')
$Fail = $env:UNIOVER_TEST_FAIL
$State = Join-Path $root 'pc.json'
$Pc = [IO.File]::ReadAllText($State) | ConvertFrom-Json
$Calls = New-Object System.Collections.Generic.List[string]
$Held = ''
$Python = Join-Path $ProgramRoot 'python\cpython\python.exe'
$FullPython = Join-Path $ProgramRoot 'python\cpython-full\python.exe'

function Test-Elevated { return $Fail -ne 'not-elevated' }
function Add-Call([string]$Text) {
    $Calls.Add($Text)
    # Who reaches the lock of the setup while a step runs.
    $lock = Join-Path $ProgramParent 'prelogon-setup.lock'
    if (Test-Path -LiteralPath $lock) {
        $access = (Get-Item -LiteralPath $lock -Force).GetAccessControl('Access')
        $script:Held = $access.GetSecurityDescriptorSddlForm('Access')
    }
    # Only the first time, because undoing repeats some of the steps; with `!`, every time.
    foreach ($one in $Fail.Split('+')) {
        $step = $one.TrimStart('!')
        if (-not $step -or -not $Text.StartsWith($step)) { continue }
        $seen = @($Calls | Where-Object { $_.StartsWith($step) }).Count
        if ($seen -eq 1 -or $one -ne $step) { throw "failed on purpose: $step" }
    }
}
function Get-CimInstance([string]$ClassName, [string]$Filter) {
    if ($Filter -eq "Name='UniOverDesktop'") {
        if (-not $Pc.desktop) { return }
        $binary = '"' + $Python + '" -I -m uniover_agent.main desktop-service'
        return [pscustomobject]@{
            PathName = $binary; StartMode = 'Auto'; State = 'Running'; ProcessId = 0
        }
    }
    if ($Filter -ne "Name='UniOverPrelogon'") { throw "unexpected service: $Filter" }
    $found = $Pc.service
    if ($null -eq $found) { return }
    return [pscustomobject]@{
        PathName = $found.binary; StartMode = $found.start; State = $found.state; ProcessId = 0
    }
}
function Invoke-CimMethod {
    param($InputObject, [string]$ClassName, [string]$MethodName, [hashtable]$Arguments)
    Add-Call "cim $MethodName"
    if ($MethodName -eq 'Create') {
        if ($Arguments.Name -ne 'UniOverPrelogon') { throw 'unexpected service' }
        $Pc.service = [pscustomobject]@{
            binary = ''; start = ''; state = 'Stopped'; account = ''; settings = @()
            access = ''
        }
    }
    if ($Arguments.ContainsKey('PathName')) { $Pc.service.binary = $Arguments.PathName }
    if ($Arguments.ContainsKey('StartMode')) { $Pc.service.start = $Arguments.StartMode }
    if ($Arguments.ContainsKey('StartName')) { $Pc.service.account = $Arguments.StartName }
    return [pscustomobject]@{ ReturnValue = 0 }
}
function Get-Service {
    [CmdletBinding()] param([string]$Name)
    if ($Name -eq 'UniOverDesktop') {
        if ($Fail -eq 'desktop query') { Write-Error 'failed on purpose: desktop query'; return }
        if ($Pc.desktop) { return [pscustomobject]@{ Status = 'Running' } }
        Write-Error "no service named $Name" -Category ObjectNotFound
        return
    }
    if ($Name -ne 'UniOverPrelogon') { throw "unexpected service: $Name" }
    if ($null -eq $Pc.service) { return }
    $start = if ($Pc.service.start -eq 'Auto') { 'Automatic' } else { $Pc.service.start }
    return [pscustomobject]@{ Status = $Pc.service.state; StartType = $start } |
        Add-Member -MemberType ScriptMethod -Name WaitForStatus -Value { } -PassThru
}
function Stop-Service([string]$Name, [switch]$Force) {
    if ($Name -ne 'UniOverPrelogon') { throw "unexpected service: $Name" }
    Add-Call 'stop'
    $Pc.service.state = 'Stopped'
}
function Start-Service([string]$Name) {
    if ($Name -ne 'UniOverPrelogon') { throw "unexpected service: $Name" }
    Add-Call 'start'
    if ($Pc.service.start -eq 'Disabled') { throw 'a disabled service does not start' }
    $Pc.service.state = 'Running'
}
$RealInvoke = ${function:Invoke-Checked}
function Invoke-Checked([string]$What, [string]$Exe, [string[]]$Arguments) {
    if ($Exe -eq (Join-Path ([Environment]::SystemDirectory) 'sc.exe')) {
        Add-Call ('sc ' + ($Arguments -join ' '))
        if ($Arguments[1] -ne 'UniOverPrelogon') { throw 'unexpected service' }
        $modes = @{ 'auto' = 'Auto'; 'demand' = 'Manual'; 'disabled' = 'Disabled' }
        switch ($Arguments[0]) {
            'config' { $Pc.service.start = $modes[$Arguments[3]] }
            'delete' { $Pc.service = $null }
            'sdset' { $Pc.service.access = $Arguments[2] }
            default { $Pc.service.settings = @($Pc.service.settings) + ($Arguments -join ' ') }
        }
        return ''
    }
    $known = @($Python, $FullPython) -contains $Exe
    if (-not $known -or $Arguments[0] -ne '-I' -or $Arguments[1] -ne '-c') {
        throw "unexpected program: $Exe"
    }
    Add-Call "python $What"
    $rest = @($Arguments | Select-Object -Skip 2)
    $all = @((Join-Path $root 'stand_in.py'), $env:UNIOVER_TEST_SRC, 'check') + $rest
    & $RealInvoke $What $env:UNIOVER_TEST_PYTHON $all
}
function Get-NetFirewallRule {
    [CmdletBinding()] param([string]$Name)
    if ($Fail -eq 'rule read') { throw 'failed on purpose: rule read' }
    if ($Pc.rule -and $Pc.rule.name -eq $Name) {
        $enabled = if ($Pc.rule.enabled) { 'True' } else { 'False' }
        return [pscustomobject]@{ Name = $Name; Enabled = $enabled }
    }
    if ($Pc.aside -and $Pc.aside.name -eq $Name) {
        $enabled = if ($Pc.aside.enabled) { 'True' } else { 'False' }
        return [pscustomobject]@{ Name = $Name; Enabled = $enabled }
    }
    Write-Error "no rule named $Name" -Category ObjectNotFound
}
function Rename-NetFirewallRule {
    [CmdletBinding()] param([string]$Name, [string]$NewName)
    Add-Call "rule rename $NewName"
    if ($Pc.rule -and $Pc.rule.name -eq $Name) {
        if ($Pc.aside -or $Pc.rule.enabled) { throw 'only one closed rule is put aside' }
        $Pc.aside = $Pc.rule
        $Pc.aside.name = $NewName
        $Pc.rule = $null
    } elseif ($Pc.aside -and $Pc.aside.name -eq $Name -and -not $Pc.rule) {
        $Pc.rule = $Pc.aside
        $Pc.rule.name = $NewName
        $Pc.aside = $null
    } else { throw "no rule to rename: $Name" }
}
function Enable-NetFirewallRule {
    [CmdletBinding()] param([string]$Name)
    Add-Call 'rule enable'
    if ($Pc.rule.name -ne $Name) { throw "unexpected rule: $Name" }
    $Pc.rule.enabled = $true
}
function Get-NetFirewallAddressFilter {
    [CmdletBinding()] param([Parameter(ValueFromPipeline = $true)]$Rule)
    process { return [pscustomobject]@{ RemoteAddress = @($Pc.rule.addresses) } }
}
function Get-NetFirewallApplicationFilter {
    [CmdletBinding()] param([Parameter(ValueFromPipeline = $true)]$Rule)
    process { return [pscustomobject]@{ Program = $Pc.rule.program } }
}
function Remove-NetFirewallRule {
    [CmdletBinding()] param([Parameter(ValueFromPipeline = $true)]$Rule)
    process {
        Add-Call 'rule remove'
        $place = if ($Pc.rule -and $Pc.rule.name -eq $Rule.Name) { 'rule' } else { 'aside' }
        $Pc.$place = $null
    }
}
function Disable-NetFirewallRule {
    [CmdletBinding()] param([string]$Name)
    Add-Call 'rule disable'
    $found = @($Pc.rule, $Pc.aside | Where-Object { $_ -and $_.name -eq $Name })
    if (-not $found) { Write-Error "no rule named $Name" -Category ObjectNotFound; return }
    $found[0].enabled = $false
}
function New-NetFirewallRule {
    [CmdletBinding()]
    param([string]$Name, [string]$DisplayName, [string]$Direction, [string]$Protocol,
        [string]$Program, [string]$Service, [string]$Action, [string]$Profile,
        [string[]]$RemoteAddress, [string]$Enabled)
    Add-Call "rule new $Enabled"
    if ($Pc.rule) { throw 'the rule already exists' }
    $Pc.rule = [pscustomobject]@{
        name = $Name; direction = $Direction; protocol = $Protocol; program = $Program
        service = $Service; action = $Action; profile = $Profile
        addresses = @($RemoteAddress); enabled = ($Enabled -eq 'True')
    }
}
# Only an elevated process can give a file to Administrators: the test account stays as the owner.
$SealedSecurity = ${function:New-UnlockSecurity}
function New-UnlockSecurity {
    $security = & $SealedSecurity
    $security.SetOwner($me)
    $rule = 'System.Security.AccessControl.FileSystemAccessRule'
    $security.AddAccessRule((New-Object $rule($me, 'FullControl', 'Allow')))
    return $security
}
function Set-ProtectedAcl([string]$Path, [object[]]$Rules) {
    $acl = New-ProtectedAcl ($Rules + (New-Rule $me 'FullControl'))
    (Get-Item -LiteralPath $Path).SetAccessControl($acl)
}
# The setup of the lock screen service, which fails after the sign-in access was closed.
function Restore-UnlockPrevious { }
function Install-Presence { Add-Call 'desktop install'; throw 'the desktop failed' }
function Invoke-PrelogonScript([string]$Do, [hashtable]$Values = @{}) {
    Add-Call "script $Do"
    $PrelogonAction = $Do
    foreach ($name in $Values.Keys) { Set-Variable -Name $name -Value $Values[$name] }
    Invoke-PrelogonAction
}
try {
    if ($Fail -eq 'data folder') { $DataRoot = Join-Path $DataParent 'presence' }
    Assert-PrelogonPaths
    if ($DesktopUpdate) {
        $HelperLog = Join-Path $root 'no-helper.log'
        Install-Desktop
    } else { Invoke-PrelogonAction }
    $result = 'ok'
} catch { $result = 'failed: ' + $_.Exception.Message }
[IO.File]::WriteAllText($State, (ConvertTo-Json $Pc -Depth 5))
foreach ($call in $Calls) { Write-Output "CALL $call" }
Write-Output "HELD $Held"
Write-Output "RESULT $result"
"""


@dataclass
class Pc:
    root: Path
    calls: list[str] = field(default_factory=list)
    held: str = ""

    @property
    def shared(self) -> Path:
        return self.root / "pf" / "UniOver" / "desktop"

    @property
    def python(self) -> Path:
        return self.shared / "python" / "cpython" / "python.exe"

    @property
    def data(self) -> Path:
        return self.root / "pd" / "UniOver" / "prelogon"

    @property
    def file(self) -> Path:
        return self.data / "prelogon.json"

    @property
    def lock(self) -> Path:
        return self.root / "pd" / "UniOver" / "desktop" / "unlock.json"

    @property
    def setup_lock(self) -> Path:
        return self.shared.parent / "prelogon-setup.lock"

    @property
    def log(self) -> Path:
        return self.root / "pd" / "UniOver" / "prelogon-install.log"

    @property
    def state(self) -> dict[str, Any]:
        found: dict[str, Any] = json.loads((self.root / "pc.json").read_text("utf-8-sig"))
        return found

    def change(self, **values: Any) -> None:
        (self.root / "pc.json").write_text(json.dumps(self.state | values), "utf-8")

    @property
    def credential(self) -> str | None:
        """What the component would send to the API, or `None` without the file."""
        if not self.file.exists():
            return None
        return unseal(base64.b64decode(json.loads(self.file.read_bytes())["credential"]))

    @property
    def mode(self) -> tuple[str, str, bool]:
        state = self.state
        return state["service"]["start"], state["service"]["state"], state["rule"]["enabled"]

    @property
    def snapshot(self) -> tuple[Any, ...]:
        stored = self.file.read_bytes() if self.file.exists() else None
        names = sorted(path.name for path in self.data.iterdir()) if self.data.exists() else None
        return self.state, stored, names

    def run(  # noqa: PLR0913 - each test changes one of them, always by name
        self,
        action: str,
        credential: str = "",
        *,
        blob: bytes = b"",
        api: str = "https://api.example.com",
        ranges: str = "",
        fail: str = "",
        wait: int = 30,
    ) -> str:
        harness = self.root / "harness.ps1"
        harness.write_text(HARNESS, encoding="utf-8-sig")
        (self.root / "stand_in.py").write_text(PYTHON, encoding="utf-8")
        blob = seal(credential) if credential else blob
        with handed_over(blob) if blob else nullcontext("") as pipe:
            env = {k: v for k, v in os.environ.items() if k.upper() != "PSMODULEPATH"} | {
                "UNIOVER_TEST_ROOT": str(self.root),
                "UNIOVER_TEST_SCRIPT": str(SCRIPT),
                "UNIOVER_TEST_ACTION": action,
                "UNIOVER_TEST_HANDOFF": str(pipe),
                "UNIOVER_TEST_API": api,
                "UNIOVER_TEST_RANGES": ranges,
                "UNIOVER_TEST_FAIL": fail,
                "UNIOVER_TEST_WAIT": str(wait),
                "UNIOVER_TEST_SRC": str(AGENT / "src"),
                "UNIOVER_TEST_PYTHON": sys.executable,
            }
            flags = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"]
            done = subprocess.run(  # noqa: S603 - the system PowerShell with the test's own script
                [str(powershell_path()), *flags, str(harness)],
                capture_output=True,
                encoding="utf-8",
                errors="replace",
                env=env,
                check=False,
                timeout=110,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        lines = done.stdout.splitlines()
        results = [line.removeprefix("RESULT ") for line in lines if line.startswith("RESULT ")]
        assert results, f"the harness did not finish: {done.stdout}\n{done.stderr}"
        self.calls = [line.removeprefix("CALL ") for line in lines if line.startswith("CALL ")]
        self.held = next(line.removeprefix("HELD ") for line in lines if line.startswith("HELD "))
        return results[-1]


OFF = ("Disabled", "Stopped", False)
ON = ("Auto", "Running", True)


@pytest.fixture
def pc(tmp_path: Path) -> Pc:
    """A PC with the lock screen service installed and its lock turned on."""
    made = Pc(tmp_path)
    made.python.parent.mkdir(parents=True)
    made.python.write_bytes(b"")
    (made.shared / "app").mkdir()
    made.lock.parent.mkdir(parents=True)
    made.lock.write_text(LOCK, "ascii")
    (tmp_path / "pc.json").write_text(
        json.dumps({"desktop": True, "service": None, "rule": None, "aside": None}), "utf-8"
    )
    return made


@pytest.fixture
def on(pc: Pc) -> Pc:
    """The same PC with the mode turned on."""
    assert pc.run("install", FIRST, ranges=VPN) == "ok"
    assert pc.run("enable") == "ok"
    assert pc.mode == ON
    return pc


def grants(path: Path) -> dict[str, int]:
    """Who has access, without the test account (it stands for Administrators)."""
    me = presence_elevation._current_user_sid()
    found: dict[str, int] = {}
    for sid, mask in presence_elevation._read_security(path).grants:
        if sid != me:
            found[sid] = found.get(sid, 0) | mask
    return found


# --- Install ---


def test_an_install_without_a_credential_finishes_off(pc: Pc) -> None:
    assert pc.run("install") == "ok"
    assert pc.mode == OFF
    assert not pc.file.exists()
    service = pc.state["service"]
    assert service["account"] == r"NT AUTHORITY\LocalService"
    assert service["binary"] == f'"{pc.python}" -I -m uniover_agent.main prelogon-service'
    assert "sidtype UniOverPrelogon unrestricted" in service["settings"]
    assert "privs UniOverPrelogon SeChangeNotifyPrivilege" in service["settings"]
    assert "start" not in pc.calls
    assert not [call for call in pc.calls if call.startswith("sc config") and "auto" in call]


def test_an_install_with_a_credential_finishes_off_and_keeps_it(pc: Pc) -> None:
    assert pc.run("install", FIRST, ranges=VPN) == "ok"
    assert pc.mode == OFF
    assert pc.credential == FIRST
    data = json.loads(pc.file.read_bytes())
    assert (data["api_url"], data["agent_id"]) == ("https://api.example.com", "sala-pc")
    assert data["extra_ranges"] == [VPN]
    assert sorted(path.name for path in pc.data.iterdir()) == ["logs", "prelogon.json"]


def test_only_the_service_reads_the_file_and_writes_only_its_logs(pc: Pc) -> None:
    assert pc.run("install", FIRST) == "ok"
    writes = presence_elevation._WRITE_RIGHTS
    for path in (pc.data, pc.file, pc.data / "logs"):
        found = grants(path)
        assert set(found) == {ADMINS, SYSTEM, PRELOGON_SID}, path
        assert bool(found[PRELOGON_SID] & writes) is (path.name == "logs"), path


def test_an_install_closes_a_data_folder_that_was_left_open(pc: Pc) -> None:
    assert pc.run("install", FIRST) == "ok"
    _icacls(pc.data, "/grant", f"*{USERS}:(OI)(CI)(M)")
    assert USERS in grants(pc.data)
    assert pc.run("install", SECOND) == "ok"
    assert USERS not in grants(pc.data)
    assert USERS not in grants(pc.file)


def test_a_data_folder_that_is_a_link_is_refused(pc: Pc) -> None:
    elsewhere = pc.root / "elsewhere"
    elsewhere.mkdir()
    junction(pc.data, elsewhere)
    assert "e um link" in pc.run("install", FIRST)
    assert list(elsewhere.iterdir()) == []
    assert pc.state["service"] is None


@pytest.mark.parametrize("credential", ["", SECOND])
def test_a_reinstall_turns_the_mode_off(on: Pc, credential: str) -> None:
    assert on.run("install", credential) == "ok"
    assert on.mode == OFF
    # Without a new one the stored one stays: the API does not issue another over it.
    assert on.credential == (credential or FIRST)
    assert sorted(path.name for path in on.data.iterdir()) == ["logs", "prelogon.json"]


@pytest.mark.parametrize(
    "fail", ["sc sdset", "cim Change", "sc sidtype", "sc privs", "rule rename", "rule new"]
)
def test_a_failed_reinstall_restores_the_mode_and_the_credential(on: Pc, fail: str) -> None:
    before = on.snapshot
    assert on.run("install", SECOND, fail=fail).startswith("failed: failed on purpose")
    state, stored, names = on.snapshot
    assert (stored, names) == before[1:]
    assert on.mode == ON
    assert state["rule"] == before[0]["rule"]
    assert state["service"]["binary"] == before[0]["service"]["binary"]


def test_a_failed_reinstall_ignores_what_an_earlier_run_left_aside(on: Pc) -> None:
    stale = on.data / "prelogon.json.previous"
    stale.write_text("{}", "ascii")
    assert on.run("install", SECOND, fail="cim Change").startswith("failed: failed on purpose")
    assert on.credential == FIRST
    assert on.mode == ON


def test_a_refused_credential_leaves_no_copy_behind(on: Pc) -> None:
    before = on.snapshot
    assert "credencial" in on.run("install", SECOND, api="http://api.example.com")
    assert on.snapshot[1:] == before[1:]
    assert on.mode == ON


def test_a_reinstall_does_not_use_a_credential_left_half_way(on: Pc) -> None:
    (on.data / "prelogon.json.new").write_bytes(on.file.read_bytes())
    assert on.run("install") == "ok"
    assert sorted(path.name for path in on.data.iterdir()) == ["logs", "prelogon.json"]


def test_new_ranges_reach_the_stored_credential(on: Pc) -> None:
    assert on.run("install", ranges=VPN) == "ok"
    assert on.credential == FIRST
    assert json.loads(on.file.read_bytes())["extra_ranges"] == VPN.split(",")


def test_an_install_that_cannot_read_the_state_changes_nothing(on: Pc) -> None:
    before = on.snapshot
    assert on.run("install", SECOND, fail="rule read").startswith("failed: failed on purpose")
    assert on.snapshot == before
    assert not {"stop", "rule disable"} & set(on.calls)


def test_a_reinstall_is_closed_before_the_code_runs(on: Pc) -> None:
    before = on.snapshot
    assert on.run("install", SECOND, fail="python importa").startswith("failed: failed on purpose")
    first = next(i for i, call in enumerate(on.calls) if call.startswith("python"))
    assert {"stop", "rule disable"} <= set(on.calls[:first])
    assert on.snapshot == before


@pytest.mark.parametrize("fail", ["cim Create", "sc sidtype", "rule new"])
def test_a_failed_first_install_leaves_nothing(pc: Pc, fail: str) -> None:
    assert pc.run("install", FIRST, fail=fail).startswith("failed: failed on purpose")
    assert (pc.state["service"], pc.state["rule"]) == (None, None)
    assert not pc.data.exists()
    assert pc.python.exists()  # the folder belongs to the lock screen service
    assert "failed on purpose" in pc.log.read_text("utf-8")


@pytest.mark.parametrize(("action", "fail"), [("install", "!cim Change"), ("enable", "!start")])
def test_a_restore_that_fails_leaves_the_mode_off(on: Pc, action: str, fail: str) -> None:
    assert on.run(action, SECOND, fail=fail).startswith("failed: failed on purpose")
    assert on.mode == OFF
    assert "nao voltou por inteiro" in on.log.read_text("utf-8")


# --- A failed setup of the lock screen service ---


def _set_mode(pc: Pc, start: str, state: str, rule: bool) -> None:
    found = pc.state
    pc.change(
        service=found["service"] | {"start": start, "state": state},
        rule=found["rule"] | {"enabled": rule},
    )


@pytest.mark.parametrize(
    "mode",
    [
        ("Manual", "Stopped", False),
        ("Manual", "Stopped", True),
        ("Manual", "Running", False),
        ("Auto", "Stopped", False),
        ("Disabled", "Running", True),
        ON,
    ],
)
def test_a_failed_desktop_setup_returns_the_state_it_found(
    on: Pc, mode: tuple[str, str, bool]
) -> None:
    _set_mode(on, *mode)
    before = on.snapshot
    assert on.run("desktop update") == "failed: the desktop failed"
    closed = on.calls[: on.calls.index("desktop install")]
    assert {"rule disable", "sc config UniOverPrelogon start= disabled"} <= set(closed)
    assert on.mode == mode
    assert on.snapshot == before
    if mode == ("Manual", "Stopped", False):
        assert not {"start", "rule enable"} & set(on.calls)  # not even for a moment


def test_a_desktop_setup_that_cannot_close_the_access_returns_its_state(on: Pc) -> None:
    _set_mode(on, "Manual", "Running", False)
    before = on.snapshot
    fail = "sc config UniOverPrelogon start= disabled"
    assert on.run("desktop update", fail=f"!{fail}").startswith("failed: ")
    assert "desktop install" not in on.calls
    assert on.snapshot == before


def test_a_state_that_cannot_be_read_stops_the_desktop_setup(on: Pc) -> None:
    before = on.snapshot
    assert on.run("desktop update", fail="rule read").startswith("failed: failed on purpose")
    assert on.snapshot == before
    assert on.calls == ["script disable"]


@pytest.mark.parametrize("spoil", ["lock", "program"])
def test_a_failed_desktop_setup_does_not_open_what_it_cannot_trust(on: Pc, spoil: str) -> None:
    if spoil == "lock":
        on.lock.unlink()
    else:
        _open(on.shared / "app", "M")
    assert on.run("desktop update") == "failed: the desktop failed"
    assert on.mode == OFF


def test_a_failed_return_leaves_the_access_off(on: Pc) -> None:
    assert on.run("desktop update", fail="!start") == "failed: the desktop failed"
    assert on.mode == OFF
    assert "nao voltou por inteiro" in on.log.read_text("utf-8")


def test_a_restore_without_a_saved_state_changes_nothing(on: Pc) -> None:
    before = on.snapshot
    assert on.run("restore").startswith("failed: ")
    assert (on.snapshot, on.calls) == (before, [])


def test_without_the_lock_screen_service_nothing_is_installed(pc: Pc) -> None:
    pc.change(desktop=False)
    before = pc.snapshot
    assert "nao esta instalado" in pc.run("install", FIRST)
    assert pc.snapshot == before


@pytest.mark.parametrize("place", ["python/cpython/python.exe", "python", "app", "."])
def test_a_program_other_accounts_can_change_is_refused(pc: Pc, place: str) -> None:
    _icacls(pc.shared / place, "/grant", f"*{USERS}:(M)")
    before = pc.snapshot
    assert pc.run("install", FIRST).endswith("pode ser alterada por outros usuarios deste PC")
    assert pc.snapshot == before


@pytest.mark.parametrize("action", ["install", "enable"])
def test_a_program_folder_that_is_a_link_is_refused(on: Pc, action: str) -> None:
    app = on.shared / "app"
    app.rename(on.root / "elsewhere")
    junction(app, on.root / "elsewhere")
    before = on.snapshot
    assert on.run(action).endswith("e um link")
    assert on.snapshot == before


def test_another_data_folder_is_refused(pc: Pc) -> None:
    before = pc.snapshot
    assert "pasta de dados inesperada" in pc.run("install", fail="data folder")
    assert pc.snapshot == before


@pytest.mark.parametrize("action", ["install", "enable", "disable", "restore", "uninstall"])
def test_nothing_happens_without_elevation(on: Pc, action: str) -> None:
    before = on.snapshot
    assert "elevacao" in on.run(action, fail="not-elevated")
    assert on.snapshot == before


# --- Enable ---


def test_a_credential_given_later_turns_the_mode_on(pc: Pc) -> None:
    assert pc.run("install") == "ok"
    assert pc.run("enable", FIRST, ranges=f"{VPN},10.8.0.0/24") == "ok"
    assert pc.mode == ON
    assert pc.credential == FIRST
    rule = pc.state["rule"]
    assert rule["program"] == str(pc.python)
    assert rule["service"] == PRELOGON_SERVICE
    assert (rule["direction"], rule["protocol"]) == ("Inbound", "UDP")
    assert (rule["action"], rule["profile"]) == ("Allow", "Private")
    assert rule["addresses"] == ["LocalSubnet", VPN, "10.8.0.0/24"]


def test_the_stored_credential_turns_the_mode_on_with_its_ranges(pc: Pc) -> None:
    assert pc.run("install", FIRST, ranges=VPN) == "ok"
    assert pc.run("enable") == "ok"
    assert pc.mode == ON
    assert pc.state["rule"]["addresses"] == ["LocalSubnet", VPN]


def test_a_replacement_credential_takes_the_place_of_the_stored_one(on: Pc) -> None:
    assert on.run("enable", SECOND) == "ok"
    assert on.mode == ON
    assert on.credential == SECOND
    assert on.state["rule"]["addresses"] == ["LocalSubnet"]
    assert sorted(path.name for path in on.data.iterdir()) == ["logs", "prelogon.json"]


def _open(path: Path, right: str) -> None:
    _icacls(path, "/grant", f"*{USERS}:({right})")


def _no_lock(pc: Pc) -> None:
    pc.lock.unlink()


def _open_lock(pc: Pc) -> None:
    _open(pc.lock, "M")


def _bad_lock(pc: Pc) -> None:
    pc.lock.write_text("{}", "ascii")


@pytest.mark.parametrize("spoil", [_no_lock, _open_lock, _bad_lock])
@pytest.mark.parametrize("credential", ["", SECOND])
def test_enable_refuses_without_a_valid_protected_lock(
    pc: Pc, spoil: Callable[[Pc], None], credential: str
) -> None:
    assert pc.run("install", FIRST) == "ok"
    spoil(pc)
    before = pc.snapshot
    assert "trava" in pc.run("enable", credential)
    assert pc.snapshot == before


def test_enable_refuses_without_a_credential(pc: Pc) -> None:
    assert pc.run("install") == "ok"
    before = pc.snapshot
    assert "credencial" in pc.run("enable")
    assert pc.snapshot == before


@pytest.mark.parametrize("right", ["M", "R"])
def test_enable_refuses_a_stored_file_other_accounts_reach(pc: Pc, right: str) -> None:
    assert pc.run("install", FIRST) == "ok"
    _open(pc.file, right)
    before = pc.snapshot
    assert "credencial" in pc.run("enable")
    assert pc.snapshot == before


@pytest.mark.parametrize(
    "given",
    [
        {"blob": b"not sealed"},
        {"credential": "short"},
        {"credential": SECOND, "api": "http://api.example.com"},
        {"credential": SECOND, "ranges": "8.8.8.0/24"},
    ],
)
def test_enable_refuses_what_the_component_would_not_read(on: Pc, given: dict[str, Any]) -> None:
    before = on.snapshot
    assert "credencial" in on.run("enable", **given)
    assert on.snapshot == before
    assert "stop" not in on.calls


def test_enable_refuses_before_the_install(pc: Pc) -> None:
    before = pc.snapshot
    assert "nao esta instalado" in pc.run("enable", FIRST)
    assert pc.snapshot == before


def test_enable_refuses_a_program_other_accounts_can_change(pc: Pc) -> None:
    assert pc.run("install", FIRST) == "ok"
    _open(pc.shared / "app", "M")
    before = pc.snapshot
    assert pc.run("enable").endswith("pode ser alterada por outros usuarios deste PC")
    assert pc.snapshot == before


@pytest.mark.parametrize("fail", ["rule new", "sc config", "start"])
def test_a_failed_enable_goes_back_to_off(pc: Pc, fail: str) -> None:
    assert pc.run("install") == "ok"
    before = pc.snapshot
    assert pc.run("enable", FIRST, fail=fail).startswith("failed: failed on purpose")
    assert pc.snapshot == before
    assert pc.mode == OFF


@pytest.mark.parametrize("fail", ["stop", "start"])
def test_a_failed_replacement_brings_the_earlier_credential_back(on: Pc, fail: str) -> None:
    before = on.snapshot
    assert on.run("enable", SECOND, fail=fail).startswith("failed: failed on purpose")
    assert on.snapshot == before
    assert on.mode == ON


def test_an_enable_that_cannot_finish_leaves_the_mode_off(pc: Pc) -> None:
    assert pc.run("install", FIRST) == "ok"
    said = pc.run("enable", SECOND, fail="rule remove")
    assert "a copia anterior nao saiu: UniOver-Prelogon-UDP-In.previous" in said
    assert "start" in pc.calls  # it had been turned on
    assert pc.mode == OFF
    assert pc.state["aside"] is not None  # what was not cleaned stays for the next run
    assert pc.run("enable") == "ok"
    assert pc.mode == ON
    assert pc.state["aside"] is None


def test_an_enable_that_cannot_finish_nor_close_says_what_is_on(pc: Pc) -> None:
    assert pc.run("install", FIRST) == "ok"
    said = pc.run("enable", fail="rule remove+!stop")
    assert "a copia anterior nao saiu" in said
    assert "o servico continua no ar" in said
    assert pc.mode == ("Disabled", "Running", False)


def test_a_replacement_that_cannot_finish_keeps_the_mode_on(on: Pc) -> None:
    assert "a copia anterior nao saiu" in on.run("enable", SECOND, fail="rule remove")
    assert on.mode == ON
    assert on.credential == SECOND


# --- One action at a time ---


@pytest.mark.parametrize("action", ["install", "enable", "disable", "uninstall"])
def test_an_action_does_not_start_while_another_runs(on: Pc, action: str) -> None:
    before, log = on.snapshot, on.log.read_bytes()
    with on.setup_lock.open("wb"):
        said = on.run(action, SECOND if action in {"install", "enable"} else "", wait=1)
    assert "outra instalacao, mudanca ou remocao" in said
    assert (on.snapshot, on.log.read_bytes(), on.calls) == (before, log, [])


def test_an_action_waits_for_the_one_that_runs(on: Pc) -> None:
    held = on.setup_lock.open("wb")
    release = threading.Timer(4, held.close)
    release.start()
    try:
        assert on.run("disable") == "ok"
        assert held.closed
    finally:
        release.join()
    assert on.mode == OFF


def test_a_lock_nobody_holds_does_not_block_and_leaves(on: Pc) -> None:
    on.setup_lock.write_bytes(b"")
    assert on.run("disable", wait=1) == "ok"
    assert on.mode == OFF
    assert not on.setup_lock.exists()


def test_only_administrators_and_the_system_reach_the_lock(pc: Pc) -> None:
    assert pc.run("install") == "ok"
    me = presence_elevation._current_user_sid()
    entries = re.findall(r"\(([^)]*)\)", pc.held)
    found = {entry.split(";")[-1] for entry in entries}
    expected = _expected_ace_sids(me)
    assert found == expected
    assert pc.held.startswith("D:P")
    assert not pc.setup_lock.exists()


@pytest.mark.parametrize(
    "sid,expected",
    [
        (
            "S-1-5-21-3844424287-2097225502-1594716964-1001",
            {"S-1-5-21-3844424287-2097225502-1594716964-1001", "BA", "SY"},
        ),
        ("S-1-5-21-3844424287-2097225502-1594716964-500", {"LA", "BA", "SY"}),
    ],
)
def test_expected_ace_sids_handles_both_spellings(sid: str, expected: set[str]) -> None:
    assert _expected_ace_sids(sid) == expected


def test_the_lock_leaves_no_folder_behind(pc: Pc) -> None:
    pc.shared.parent.rename(pc.root / "elsewhere")
    pc.change(desktop=False)
    assert pc.run("disable") == "ok"
    assert not pc.shared.parent.exists()


# --- Who may change the service ---


@pytest.mark.parametrize("action", ["install", "enable"])
def test_an_existing_service_gets_its_own_permissions_back(on: Pc, action: str) -> None:
    access = on.state["service"]["access"]
    given = {
        sid: {rights[i : i + 2] for i in range(0, len(rights), 2)}
        for rights, sid in re.findall(r"\(A;;(\w+);;;(\w+)\)", access)
    }
    change = {"DC", "SD", "WD", "WO", "GA", "GW"}
    assert access.startswith("D:(")
    assert {sid for sid, rights in given.items() if rights & change} == {"BA"}
    assert given["OW"] == {"RC"}  # an owner has no right of its own over the list
    on.change(service=on.state["service"] | {"access": "D:(A;;DCWDWO;;;BU)"})
    assert on.run(action) == "ok"
    assert on.state["service"]["access"] == access
    first = next(i for i, call in enumerate(on.calls) if call.startswith("cim Change"))
    assert any(call.startswith("sc sdset") for call in on.calls[:first])


# --- What a failure gives back ---


def test_a_failed_enable_leaves_a_folder_it_refused_alone(on: Pc) -> None:
    elsewhere = on.root / "elsewhere"
    on.data.rename(elsewhere)
    (elsewhere / "prelogon.json.new").write_text("kept", "ascii")
    junction(on.data, elsewhere)
    assert "e um link" in on.run("enable", SECOND)
    assert (elsewhere / "prelogon.json.new").read_text("ascii") == "kept"


def test_a_failed_enable_leaves_a_file_it_did_not_create(on: Pc) -> None:
    (on.data / "prelogon.json.new").write_text("kept", "ascii")
    on.lock.unlink()
    before = on.snapshot
    assert "trava" in on.run("enable", SECOND)
    assert on.snapshot == before


@pytest.mark.parametrize("name", ["prelogon.json", "prelogon.json.previous"])
def test_a_failed_install_without_a_service_keeps_the_earlier_files(pc: Pc, name: str) -> None:
    assert pc.run("install", FIRST) == "ok"
    stored = pc.file.read_bytes()
    pc.file.rename(pc.data / name)
    pc.change(service=None, rule=None)
    before = pc.snapshot
    assert pc.run("install", SECOND, fail="cim Create").startswith("failed: failed on purpose")
    assert pc.snapshot == before
    assert (pc.data / name).read_bytes() == stored


def test_a_failed_install_returns_the_whole_earlier_rule(on: Pc) -> None:
    on.change(rule=on.state["rule"] | {"local_port": "5000", "profile": "Domain"})
    before = on.state["rule"]
    assert on.run("install", SECOND, fail="rule new").startswith("failed: failed on purpose")
    assert on.state["rule"] == before
    assert on.state["aside"] is None


def test_the_shared_program_stays_when_its_service_cannot_be_looked_up(on: Pc) -> None:
    assert "UniOverDesktop" in on.run("uninstall", fail="desktop query")
    assert on.python.exists()
    assert on.state["service"] is None
    assert not on.data.exists()


def test_the_rule_receives_only_the_ranges_the_component_accepted(pc: Pc) -> None:
    assert pc.run("install", FIRST, ranges=VPN) == "ok"
    data = json.loads(pc.file.read_bytes())
    data["EXTRA_RANGES"] = [*data.pop("extra_ranges"), "192.0.2.0/24"]
    pc.file.write_text(json.dumps(data), "ascii")
    assert pc.run("enable") == "ok"
    assert pc.state["rule"]["addresses"] == ["LocalSubnet"]


@pytest.mark.parametrize("action", ["install", "enable"])
@pytest.mark.parametrize("place", ["app/module.py", "python/cpython/Lib/module.py"])
def test_a_loaded_file_other_accounts_can_change_is_refused(
    on: Pc, action: str, place: str
) -> None:
    module = on.shared / place
    module.parent.mkdir(exist_ok=True)
    module.write_text("", "ascii")
    _open(module, "M")
    before = on.snapshot
    assert on.run(action).endswith("pode ser alterada por outros usuarios deste PC")
    assert on.snapshot == before
    assert not [call for call in on.calls if call.startswith("python")]


def test_the_runtime_behind_the_short_version_link_is_used(pc: Pc) -> None:
    full = pc.python.parent.with_name("cpython-full")
    pc.python.parent.rename(full)
    junction(pc.python.parent, full)
    assert pc.run("install", FIRST) == "ok"
    assert pc.state["rule"]["program"] == str(full / "python.exe")


def _script(folder: Path, command: str) -> subprocess.CompletedProcess[str]:
    env = {k: v for k, v in os.environ.items() if k.upper() != "PSMODULEPATH"}
    env["PSExecutionPolicyPreference"] = "Bypass"
    return subprocess.run(  # noqa: S603 - the system PowerShell with a copy of the script
        [str(powershell_path()), "-NoProfile", "-NonInteractive", "-Command", command],
        cwd=folder,
        capture_output=True,
        encoding="utf-8",
        errors="replace",
        env=env,
        check=False,
        timeout=110,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )


@pytest.mark.parametrize("opened", ["install-desktop.ps1", "install-presence.ps1", "."])
def test_a_neighbor_script_other_accounts_can_change_is_never_loaded(
    tmp_path: Path, opened: str
) -> None:
    tools = tmp_path / "tools"
    tools.mkdir()
    (tools / SCRIPT.name).write_bytes(SCRIPT.read_bytes())
    for name in ("install-desktop.ps1", "install-presence.ps1"):
        (tools / name).write_text("Set-Content loaded x; exit 7", "ascii")
    me = "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value"
    trusted = f"@('{ADMINS}', '{SYSTEM}', 'S-1-3-4', {me})"
    # Loaded with a dot, the inert neighbor would end the process before the check exists.
    check = (
        "$ast = [Management.Automation.Language.Parser]::ParseFile("
        f"'{tools / SCRIPT.name}', [ref]$null, [ref]$null); "
        "$found = $ast.Find({ $args[0].Name -eq 'Assert-ScriptsProtected' }, $false); "
        ". ([scriptblock]::Create($found.Extent.Text)); "
        f"Assert-ScriptsProtected '{tools}' {trusted}"
    )
    accepted = _script(tmp_path, f"$ErrorActionPreference = 'Stop'; {check}; exit 5")
    assert accepted.returncode == 5, accepted.stderr
    _open(tools / opened, "M")
    assert "pode ser alterada" in _script(tmp_path, check).stderr.replace("\n", "")
    done = _script(tmp_path, f"& '{tools / SCRIPT.name}' -Action install; exit $LASTEXITCODE")
    assert done.returncode == 1
    assert not (tmp_path / "loaded").exists()


# --- Disable and removal ---


def test_disable_stops_the_service_and_the_rule_and_keeps_the_credential(on: Pc) -> None:
    assert on.run("disable") == "ok"
    assert on.mode == OFF
    assert on.credential == FIRST


@pytest.mark.parametrize("fail", ["rule disable", "sc config", "stop"])
def test_disable_repeats_a_step_that_failed_once(on: Pc, fail: str) -> None:
    assert on.run("disable", fail=fail) == "ok"
    assert on.mode == OFF


@pytest.mark.parametrize(
    ("fail", "left"),
    [("!rule disable", "ativada"), ("!sc config", "partida ligada"), ("!stop", "no ar")],
)
def test_a_failed_disable_closes_the_rest_and_names_what_is_on(
    on: Pc, fail: str, left: str
) -> None:
    assert left in on.run("disable", fail=fail)
    closed = [now == off for now, off in zip(on.mode, OFF, strict=True)]
    assert closed.count(True) == 2


def test_disable_closes_a_rule_it_cannot_read_and_says_so(on: Pc) -> None:
    assert "nao deu para conferir a regra" in on.run("disable", fail="rule read")
    assert on.mode == OFF


def _leave_aside(pc: Pc, enabled: bool = True) -> None:
    """The earlier rule, as a change that stopped half way leaves it."""
    pc.change(aside=pc.state["rule"] | {"name": f"{RULE}.previous", "enabled": enabled})


def test_disable_closes_the_rule_put_aside_or_names_it(on: Pc) -> None:
    assert on.run("disable") == "ok"
    _leave_aside(on)
    assert f"({RULE}.previous)" in on.run("disable", fail="!rule disable")
    assert on.run("disable") == "ok"
    assert on.state["aside"]["enabled"] is False
    assert on.mode == OFF


def test_a_failed_desktop_setup_does_not_open_the_rule_put_aside(on: Pc) -> None:
    assert on.run("disable") == "ok"
    _leave_aside(on)
    assert on.run("desktop update") == "failed: the desktop failed"
    assert on.state["aside"]["enabled"] is False
    assert on.mode == OFF
    assert not {"start", "rule enable"} & set(on.calls)


def test_disable_works_on_a_pc_without_the_component(pc: Pc) -> None:
    pc.change(desktop=False)
    before = pc.snapshot
    assert pc.run("disable") == "ok"
    assert pc.snapshot == before


def test_the_removal_leaves_nothing_of_the_component(on: Pc) -> None:
    (on.data / "logs" / "prelogon.log").write_text("x")
    (on.data / "logs" / "prelogon.log.2").write_text("x")
    (on.data / "logs" / "prelogon.log.rotating").write_text("x")
    assert on.run("uninstall") == "ok"
    assert (on.state["service"], on.state["rule"]) == (None, None)
    assert not on.data.exists()
    assert not on.log.exists()
    # The program folder and the lock belong to the lock screen service, which is still here.
    assert on.python.exists()
    assert on.lock.exists()


def test_the_removal_takes_the_program_folder_nobody_else_uses(on: Pc) -> None:
    on.change(desktop=False)
    assert on.run("uninstall") == "ok"
    assert not on.shared.exists()


def test_a_rule_that_stays_does_not_hold_the_rest_and_is_told(on: Pc) -> None:
    assert on.run("uninstall", fail="rule remove").startswith("failed: failed on purpose")
    assert on.state["service"] is None
    assert not on.data.exists()
    assert on.log.exists()
    assert on.run("uninstall") == "ok"
    assert on.state["rule"] is None


def test_the_removal_names_what_it_leaves(on: Pc) -> None:
    kept = on.data / "logs" / "notes.txt"
    kept.write_text("x")
    said = on.run("uninstall", fail="!rule remove")
    assert str(kept) in said
    assert "a regra UniOver-Prelogon-UDP-In" in said
    assert on.log.exists()


@pytest.mark.parametrize("fail", ["!sc config", "!stop", "!sc delete", "!rule remove"])
def test_a_removal_that_fails_half_way_leaves_the_access_off(on: Pc, fail: str) -> None:
    said = on.run("uninstall", fail=fail)
    state = on.state
    if fail == "!sc config":  # with the service gone, nothing is left of its startup
        assert said == "ok"
    else:
        assert f"failed on purpose: {fail[1:]}" in said
    if fail == "!sc delete":
        assert (state["service"]["start"], state["service"]["state"]) == ("Disabled", "Stopped")
        assert "o servico UniOverPrelogon" in said
    else:
        assert state["service"] is None
    if fail == "!rule remove":
        assert state["rule"]["enabled"] is False
    else:
        assert state["rule"] is None
    assert not on.data.exists()
    assert on.run("uninstall") == "ok"
    assert (on.state["service"], on.state["rule"]) == (None, None)


def test_the_startup_is_disabled_before_anything_is_removed(on: Pc) -> None:
    assert on.run("uninstall") == "ok"
    disabled = next(i for i, call in enumerate(on.calls) if call.startswith("sc config"))
    assert on.calls[disabled].endswith("disabled")
    assert disabled < min(on.calls.index(call) for call in ("stop", "rule remove"))


def test_the_program_stays_while_its_service_is_registered(on: Pc) -> None:
    on.change(desktop=False)
    said = on.run("uninstall", fail="!sc delete")
    assert on.python.exists()
    assert str(on.shared) in said
    assert not on.data.exists()
    assert on.run("uninstall") == "ok"
    assert not on.shared.exists()


def test_the_removal_tells_about_a_log_it_could_not_open(on: Pc) -> None:
    with on.log.open("rb"):  # held by another program, which does not let it be deleted
        said = on.run("uninstall")
    assert str(on.log) in said
    assert on.state["service"] is None
    assert on.run("uninstall") == "ok"
    assert not on.log.exists()


# --- The credential and the names ---


def test_the_credential_never_reaches_a_log_or_a_command(on: Pc) -> None:
    assert on.run("enable", SECOND, fail="start").startswith("failed: ")
    sealed = json.loads(on.file.read_bytes())["credential"]
    written = on.log.read_text("utf-8") + "\n".join(on.calls)
    for secret in (FIRST, SECOND, sealed):
        assert secret not in written


def test_the_script_names_the_service_the_helper_recognizes() -> None:
    text = SCRIPT.read_text("ascii")
    assert f"$ServiceName = '{PRELOGON_SERVICE}'" in text
    assert f"'{PRELOGON_SID}'" in text
