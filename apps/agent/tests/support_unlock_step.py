"""Shared setup of the tests of the installer step that writes `unlock.json` (ADR 0041).

Real: the step, its file and access list, the agent's loader and guard, and `run_helper` reading the
file and logging. Stand-ins: elevation, the Service Control Manager, the pipe and, in the first
installation, showing the window (a person who types). The test account
counts as Administrators, because only an elevated process can hand a file over to that group.
"""

import base64
import json
import os
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

import pytest

from uniover_agent.adapters import presence_elevation
from uniover_agent.adapters.file_guard_windows import AdminFileGuard
from uniover_agent.adapters.presence_elevation import PathSecurity, powershell_path

AGENT = Path(__file__).resolve().parents[1]
SCRIPT = AGENT / "tools" / "install-desktop.ps1"
ADMINS, SYSTEM, USERS = "S-1-5-32-544", "S-1-5-18", "S-1-5-32-545"
OWNER_RIGHTS = "S-1-3-4"
DEVICE = "pc-sala"
# Two ordinary public keys (RFC 8032, tests 1 and 2) and one of small order.
KEY = base64.b64encode(
    bytes.fromhex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")
).decode()
NEXT_KEY = base64.b64encode(
    bytes.fromhex("3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c")
).decode()
WEAK_KEY = base64.b64encode(bytes([1]) + bytes(31)).decode()
OLD = json.dumps({"device": DEVICE, "keys": [KEY]})
TRUST = json.loads(
    (AGENT.parents[1] / "contracts/agent/secure-desktop/vectors/unlock-trust.v1.json").read_text(
        "utf-8"
    )
)["vectors"][0]
SCRIPTS = (
    "unlock-trust.ps1",
    "install-desktop.ps1",
    "install-presence.ps1",
    "install-prelogon.ps1",
)

# Runs the installer's own code (`check`) or the real helper up to its pipe (`helper`).
PYTHON = r"""
import logging, os, sys, types
from pathlib import Path
src, mode, *rest = sys.argv[1:]
sys.path.insert(0, src)
from uniover_agent import adapters
from uniover_agent.adapters import presence_elevation as acl
real, me = acl._read_security, acl._current_user_sid()
def read(path):
    if not path.is_file():
        return acl.PathSecurity(False, acl._ADMINS, ())
    found = real(path)
    as_admin = lambda sid: acl._ADMINS if sid == me else sid
    grants = tuple((as_admin(sid), mask) for sid, mask in found.grants)
    return acl.PathSecurity(found.reparse, as_admin(found.owner), grants)
acl._read_security = read
if mode == 'check':
    code, *args = rest
    sys.argv = ['-c', *args]
    exec(code)
    sys.exit(0)
from uniover_agent.composition import secure_desktop
win = types.ModuleType('fake')
win.HELPER_LOG, win.LOG_DIR, win.PIPE_INSTANCES = 'desktop-helper.log', 'logs', 4
win.data_dir = lambda: Path(rest[0])
win.own_session = lambda: 1
win.drop_privileges = lambda: None
win.write_secret = lambda *_: b's' * 32
win.Win32DesktopApi = win.DesktopWorker = lambda *_, **__: None
win.send_events = win.grab_rgb = None
def pipe(*_, **__):
    if os.environ.get('UNIOVER_TEST_PIPE') == 'refused':
        raise OSError('no pipe in this test')
    return 1
def leave(*_):
    raise SystemExit(0)
win.create_pipe, win.accept = pipe, leave
sys.modules['uniover_agent.adapters.secure_desktop_windows'] = win
adapters.secure_desktop_windows = win
secure_desktop._watch_unlock = lambda *_, **__: None
secure_desktop.run_helper(1, 'S-1-5-21-1-2-3-1001')
logging.shutdown()
"""

HARNESS = r"""
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$ErrorActionPreference = 'Stop'
$root = $env:UNIOVER_TEST_ROOT
$given = @{
    Action = $env:UNIOVER_TEST_ACTION; ServiceWaitSeconds = 30; Source = $env:UNIOVER_TEST_SOURCE
    UnlockDevice = $env:UNIOVER_TEST_DEVICE; UnlockKeys = $env:UNIOVER_TEST_KEYS
    InputsDigest = 'a' * 64
}
. $env:UNIOVER_TEST_SCRIPT @given
$ProgramFilesRoot = Join-Path $root 'pf'
$ProgramDataRoot = Join-Path $root 'pd'
$ProgramParent = Join-Path $ProgramFilesRoot 'UniOver'
$ProgramRoot = Join-Path $ProgramParent 'desktop'
$DataParent = Join-Path $ProgramDataRoot 'UniOver'
$DataRoot = Join-Path $DataParent 'desktop'
$DataLogs = Join-Path $DataRoot 'logs'
$HelperLog = Join-Path $DataLogs 'desktop-helper.log'
$LogFile = Join-Path $root 'install.log'
# The script listed the session keys while loading, from the real data folder: list the test one.
$KnownDataFiles = @($KnownDataFiles | Where-Object { $_ -notlike 'session-*.key' }) +
    @(Get-SessionKeyNames $DataRoot)
foreach ($path in @($ProgramRoot, $DataRoot, $HelperLog)) {
    if (-not $path.StartsWith($root + '\')) { throw "outside the test folder: $path" }
}
Assert-ProgramPaths
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
$TrustedOwners += $me.Value
$Fail = $env:UNIOVER_TEST_FAIL
$Binary = '"' + $ProgramRoot + '\python\python.exe" -I -m uniover_agent.main desktop-service'
$Calls = New-Object System.Collections.Generic.List[string]
$Starts = @{ Count = 0 }
$Service = @{ Status = 'Running'; Registered = -not $env:UNIOVER_TEST_FIRST }
# An alias wins over the functions the window's script defines later: nothing is ever shown.
Set-Alias Show-UnlockWindow Show-TestWindow
Set-Alias Show-UnlockMessage Show-TestMessage
function Show-TestMessage([string]$Text) { $Calls.Add("message: $Text") }
function Show-TestWindow($Window) {
    $Calls.Add('window from: ' + (Get-Command New-UnlockWindow).ScriptBlock.File)
    $Calls.Add('cancel: ' + $Window.Form.CancelButton.Text)
    if ($env:UNIOVER_TEST_CODE) {
        $Window.Field.Text = $env:UNIOVER_TEST_CODE
        $click = [System.Reflection.BindingFlags]'Instance, NonPublic'
        $method = $Window.Confirm.GetType().GetMethod('OnClick', $click)
        [void]$method.Invoke($Window.Confirm, @([EventArgs]::Empty))
    }
    $Window.Form.Dispose()
}

function Add-Writer([string]$Path) {
    & (Join-Path $env:SystemRoot 'System32\icacls.exe') $Path /grant '*S-1-5-32-545:(M)' | Out-Null
}
function Invoke-TestPython([string]$What, [string[]]$Arguments) {
    $all = @((Join-Path $root 'stand_in.py'), $env:UNIOVER_TEST_SRC) + $Arguments
    Invoke-Checked $What $env:UNIOVER_TEST_PYTHON $all | Out-Null
}
$SealedSecurity = ${function:New-UnlockSecurity}
$sealed = (& $SealedSecurity).GetSecurityDescriptorSddlForm('Owner, Access')
$Calls.Add("sddl:$sealed")
function New-UnlockSecurity {
    $security = & $SealedSecurity
    $security.SetOwner($me)
    $rule = 'System.Security.AccessControl.FileSystemAccessRule'
    $security.AddAccessRule((New-Object $rule($me, 'FullControl', 'Allow')))
    return $security
}
function Test-Elevated { return ($Fail -ne 'not-elevated') }
function Get-CimInstance([string]$ClassName) {
    if ($env:UNIOVER_TEST_CONSOLE -eq 'unknown') { throw 'no answer' }
    $user = if ($env:UNIOVER_TEST_CONSOLE -ne 'none') { 'PC\someone' }
    return [pscustomobject]@{ UserName = $user }
}
function Get-NetFirewallRule {
    [CmdletBinding()] param([string]$Name)
    Write-Error "no rule named $Name" -Category ObjectNotFound
}
function Get-ServiceBinary {
    if ($Service.Registered -and $Fail -ne 'no-service') { return $Binary }
}
function Get-PresenceService {
    $status = if ($Fail -eq 'was-stopped') { 'Stopped' } else { $Service.Status }
    return [pscustomobject]@{ Status = $status }
}
function Invoke-ServicePython([string]$What, [string]$Code, [string[]]$Arguments) {
    Get-ServicePython | Out-Null
    $swap = $Code -eq $UnlockMove -and $Arguments[0].EndsWith('.new')
    if ($swap) {
        $Calls.Add('old file still there: ' + (Test-Path -LiteralPath $Arguments[1]))
        if ($Fail -eq 'move') { throw 'the move failed' }
    }
    Invoke-TestPython $What (@('check', $Code) + $Arguments)
    if ($swap -and $Fail -eq 'open-after-move') { Add-Writer $Arguments[1] }
}
$Held = @{ Stream = $null }
function Hold-File([string]$Name) {
    # An ordinary reader: it shares reading and writing, never deletion.
    $path = Join-Path $DataRoot $Name
    $Held.Stream = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite')
}
function Start-Sleep([int]$Milliseconds) {
    if ($Fail -eq 'hold-previous-briefly' -and $Held.Stream) { $Held.Stream.Dispose() }
    [Threading.Thread]::Sleep($Milliseconds)
}
function Set-ServiceStart([string]$Mode) {
    $Calls.Add("autostart: $Mode")
    if ($Fail -eq 'hold-previous-no-disable') { throw 'the start type did not change' }
}
function Stop-PresenceService {
    $Calls.Add('stop')
    if ($Fail -eq 'no-stop' -and $Starts.Count -eq 1) { throw 'the service did not stop' }
    if ($Fail -eq 'never-stops') { throw 'the service did not stop' }
    $Service.Status = 'Stopped'
}
function Start-PresenceService {
    $Calls.Add('start')
    $Starts.Count++
    $env:UNIOVER_TEST_PIPE = ''
    if ($Fail -eq 'no-pipe' -and $Starts.Count -eq 1) {
        $env:UNIOVER_TEST_PIPE = 'refused'
        $script:ServiceWaitSeconds = 1
    }
    if ($Starts.Count -eq 1) {
        if ($Fail -in @('start', 'was-stopped', 'no-stop')) { throw 'the service did not start' }
        if ($Fail -like 'hold-previous*') { Hold-File $UnlockPrevious; throw 'the start failed' }
        if ($Fail -eq 'hold-new') { Hold-File $UnlockName; throw 'the start failed' }
        if ($Fail -eq 'silent') { $script:ServiceWaitSeconds = 1; return }
        if ($Fail -eq 'open-before-load') { Add-Writer (Join-Path $DataRoot $UnlockName) }
    }
    if ($Starts.Count -eq 2 -and $Fail -eq 'second-start') { throw 'the service did not start' }
    if ($Starts.Count -ge 2 -and $Fail -eq 'no-restart') { throw 'the service did not start' }
    Invoke-TestPython 'helper' @('helper', $DataRoot)
    $Service.Status = 'Running'
}
function Assert-InstallArguments { }
function Install-Runtime {
    if ($Fail -eq 'runtime') { throw 'the runtime failed' }
    if ($Source) {
        $app = Join-Path $ProgramRoot 'app'
        New-Item -ItemType Directory -Path $app | Out-Null
        Copy-ProtectedScripts $app
    }
    return 'python.exe'
}
function Register-PresenceService([string]$Python) { $Service.Registered = $true }
function Set-ServiceBinary([string]$Binary) { }
function Start-PreviousService { }
function Remove-PresenceServiceEntry {
    $Calls.Add('delete')
    # Windows restarts a service that crashed; it can happen just before the entry is deleted.
    if ($Fail -eq 'restarted') { $Service.Status = 'Running' }
}
$RemoveDataFile = ${function:Remove-DataFile}
function Remove-DataFile([string]$Path) {
    if ($Path.EndsWith('\' + $UnlockName)) { $Calls.Add('lock goes: ' + $Service.Status) }
    & $RemoveDataFile $Path
}
function Set-ProtectedAcl([string]$Path, [object[]]$Rules) {
    if (-not $Path.EndsWith('\app\tools')) { return }
    $acl = New-ProtectedAcl ($Rules + (New-Rule $me 'FullControl'))
    (Get-Item -LiteralPath $Path).SetAccessControl($acl)
}
function New-ProtectedFolder([string]$Path, [object[]]$Rules) {
    New-Item -ItemType Directory -Path $Path | Out-Null
}
try {
    $given = [IO.File]::ReadAllText((Join-Path $root 'given.json')) | ConvertFrom-Json
    # Windows PowerShell replaces a lone surrogate while it reads JSON.
    if ($given.device -eq 'lone-surrogate') { $given.device = [string][char]0xD800 }
    switch ($env:UNIOVER_TEST_STEP) {
        'set' { Set-UnlockFile $given.device @($given.keys) }
        'clear' { Clear-UnlockFile }
        'access' {
            Set-UnlockFile $given.device @($given.keys) {
                $Calls.Add('access opens: ' + (Get-PresenceService).Status)
                if ($Fail -eq 'access') { throw 'the access failed' }
            }
        }
        'access-off' { Clear-PrelogonField }
        'install' { Install-Desktop }
        'uninstall' { Uninstall-Desktop }
        'none' { }
        'accent' { throw 'não' }
    }
    $result = 'ok'
} catch {
    $result = 'failed: ' + $_.Exception.Message
}
foreach ($call in $Calls) { Write-Output "CALL $call" }
Write-Output "CODE $ExitCode"
Write-Output "RESULT $result"
"""


@dataclass
class Pc:
    """A test PC: its data folder and what the last run did."""

    root: Path
    result: str = ""
    code: int = 0
    calls: list[str] = field(default_factory=list)
    extra: dict[str, str] = field(default_factory=dict)

    @property
    def data(self) -> Path:
        return self.root / "pd" / "UniOver" / "desktop"

    @property
    def file(self) -> Path:
        return self.data / "unlock.json"

    @property
    def names(self) -> set[str]:
        return {path.name for path in self.data.iterdir()}

    @property
    def services(self) -> list[str]:
        return [call for call in self.calls if call in {"stop", "start"}]

    def run(
        self, step: str, device: str = DEVICE, keys: tuple[str, ...] = (KEY,), *, fail: str = ""
    ) -> str:
        given = json.dumps({"device": device, "keys": keys})
        (self.root / "given.json").write_text(given, encoding="ascii")
        (self.root / "stand_in.py").write_text(PYTHON, encoding="utf-8")
        harness = self.root / "harness.ps1"
        harness.write_text(HARNESS, encoding="utf-8-sig")
        env = {k: v for k, v in os.environ.items() if k.upper() != "PSMODULEPATH"} | {
            "UNIOVER_TEST_ROOT": str(self.root),
            "UNIOVER_TEST_SCRIPT": str(SCRIPT),
            "UNIOVER_TEST_ACTION": "uninstall" if step == "uninstall" else "install",
            "UNIOVER_TEST_STEP": step,
            "UNIOVER_TEST_FAIL": fail,
            "UNIOVER_TEST_SRC": str(AGENT / "src"),
            "UNIOVER_TEST_PYTHON": sys.executable,
            **self.extra,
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
        (self.code,) = [int(line[5:]) for line in lines if line.startswith("CODE ")]
        self.result = results[-1]
        return self.result


@pytest.fixture(name="pc")
def pc_fixture(tmp_path: Path) -> Pc:
    made = Pc(tmp_path)
    (made.data / "logs").mkdir(parents=True)
    (tmp_path / "pf" / "UniOver" / "desktop").mkdir(parents=True)
    return made


def _security_as_admin(path: Path) -> PathSecurity:
    me = presence_elevation._current_user_sid()
    found = presence_elevation._read_security(path)
    grants = tuple((ADMINS if sid == me else sid, mask) for sid, mask in found.grants)
    return PathSecurity(found.reparse, ADMINS if found.owner == me else found.owner, grants)


def _icacls(path: Path, *arguments: str) -> None:
    icacls = Path(os.environ["SystemRoot"]) / "System32" / "icacls.exe"
    subprocess.run(  # noqa: S603 - the system icacls on the test's own file
        [str(icacls), str(path), *arguments],
        capture_output=True,
        check=True,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )


def _write_with_old_access(path: Path, users: str = "R") -> None:
    """The file as the previous version left it: ordinary users have a rule of their own."""
    path.write_text(OLD, encoding="ascii")
    me = presence_elevation._current_user_sid()
    full = [f"*{sid}:(F)" for sid in (me, SYSTEM, ADMINS)]
    _icacls(path, "/inheritance:r", "/grant:r", *full, f"*{USERS}:({users})")
    assert _users_masks(path)


def _install_log(pc: Pc) -> str:
    return (pc.root / "install.log").read_text(encoding="utf-8")


def _refusal(pc: Pc, monkeypatch: pytest.MonkeyPatch) -> str | None:
    """The answer of the guard the helper uses, on the access list the step really left."""
    security = _security_as_admin(pc.file)
    closed = PathSecurity(False, ADMINS, ())
    monkeypatch.setattr(
        presence_elevation, "_read_security", lambda path: security if path == pc.file else closed
    )
    return AdminFileGuard().refusal(pc.file)


def _users_masks(path: Path) -> list[int]:
    return [mask for sid, mask in presence_elevation._read_security(path).grants if sid == USERS]


def _install_with_candidates(  # noqa: PLR0913 - what changes in each test, all by name
    pc: Pc, *, code: str = "", fail: str = "", first: bool = True, without: str = "", keys: str = ""
) -> str:
    pc.extra = {
        "UNIOVER_TEST_SOURCE": str(AGENT),
        "UNIOVER_TEST_DEVICE": TRUST["device"],
        "UNIOVER_TEST_KEYS": keys or ",".join(TRUST["keys"]),
        "UNIOVER_TEST_CODE": code,
        "UNIOVER_TEST_FIRST": "1" if first else "",
    }
    if without:
        pc.extra[f"UNIOVER_TEST_{without}"] = ""
    return pc.run("install", fail=fail)


def _on_screen(pc: Pc) -> list[str]:
    return [call for call in pc.calls if call.startswith(("window", "message"))]
