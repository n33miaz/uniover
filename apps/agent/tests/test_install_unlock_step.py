"""The installer step that writes `unlock.json` (ADR 0041), in Windows PowerShell and a test folder.

Real: the step, its file and access list, the agent's loader and guard, and `run_helper` reading the
file and logging. Stand-ins: elevation, the Service Control Manager, the pipe and, in the first
installation, showing the window (a person who types). The test account
counts as Administrators, because only an elevated process can hand a file over to that group.
"""

import base64
import json
import os
import re
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

import pytest

from uniover_agent.adapters import presence_elevation
from uniover_agent.adapters.elevated_inputs import EXIT_HELPER_LATE
from uniover_agent.adapters.file_guard_windows import AdminFileGuard
from uniover_agent.adapters.presence_elevation import PathSecurity, powershell_path

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell only")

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


@pytest.fixture
def pc(tmp_path: Path) -> Pc:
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


def test_the_harness_reads_accents_whatever_the_python_encoding_is(pc: Pc) -> None:
    assert pc.run("accent") == "failed: não"


def test_the_step_writes_a_file_the_helper_loads_and_only_admins_open(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert pc.run("set", "Sala do João", (KEY, NEXT_KEY)) == "ok"
    assert json.loads(pc.file.read_bytes()) == {"device": "Sala do João", "keys": [KEY, NEXT_KEY]}
    assert pc.names == {"logs", "unlock.json"}
    assert pc.services == ["stop", "start"]
    log = (pc.data / "logs" / "desktop-helper.log").read_text(encoding="utf-8")
    assert "ajudante no ar" in log
    assert "unlock.json" not in log
    assert {sid for sid, _mask in _security_as_admin(pc.file).grants} == {ADMINS, SYSTEM}
    assert _refusal(pc, monkeypatch) is None


def test_the_real_file_belongs_to_admins_and_is_closed_to_users(pc: Pc) -> None:
    pc.run("none")
    assert "sddl:O:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)" in pc.calls


@pytest.mark.parametrize("right", ["W", "AD", "D", "WDAC", "WO", "M"])
def test_the_guard_refuses_the_file_once_users_can_change_it(
    pc: Pc, monkeypatch: pytest.MonkeyPatch, right: str
) -> None:
    assert pc.run("set") == "ok"
    _icacls(pc.file, "/grant", f"*{USERS}:({right})")
    assert _refusal(pc, monkeypatch) is not None


@pytest.mark.parametrize(
    ("device", "keys"),
    [
        ("", (KEY,)),
        ("é" * 128, (KEY,)),
        ("lone-surrogate", (KEY,)),
        (DEVICE, ()),
        (DEVICE, (KEY, NEXT_KEY, KEY)),
        (DEVICE, (base64.b64encode(bytes(31)).decode(),)),
        (DEVICE, (KEY, WEAK_KEY)),
        (DEVICE, ("A" * 64 * 1024,)),
    ],
    ids=["empty", "256-bytes", "surrogate", "no-key", "3-keys", "31-bytes", "weak", "64-kib"],
)
def test_values_the_helper_would_refuse_change_nothing(
    pc: Pc, device: str, keys: tuple[str, ...]
) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    result = pc.run("set", device, keys)
    assert result.startswith("failed: a protecao pedida para a tela de bloqueio NAO esta ligada")
    assert pc.file.read_text(encoding="ascii") == OLD
    assert pc.names == {"logs", "unlock.json"}
    assert pc.services == []


def test_a_device_of_255_bytes_is_accepted(pc: Pc) -> None:
    assert pc.run("set", "a" * 255) == "ok"


@pytest.mark.parametrize("fail", ["not-elevated", "no-service"])
def test_without_elevation_or_the_service_nothing_is_touched(pc: Pc, fail: str) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    result = pc.run("set", keys=(NEXT_KEY,), fail=fail)
    assert "NAO esta ligada" in result
    assert result.endswith("nada mudou")
    assert pc.file.read_text(encoding="ascii") == OLD
    assert pc.names == {"logs", "unlock.json"}
    assert pc.services == []


def test_rotating_the_keys_swaps_the_file_in_one_step(pc: Pc) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    assert pc.run("set", keys=(NEXT_KEY, KEY)) == "ok"
    assert "old file still there: True" in pc.calls
    assert json.loads(pc.file.read_bytes())["keys"] == [NEXT_KEY, KEY]
    assert _users_masks(pc.file) == []
    assert pc.names == {"logs", "unlock.json"}
    assert pc.services == ["stop", "start"]


@pytest.mark.parametrize("previous", [True, False], ids=["rotation", "first-time"])
@pytest.mark.parametrize("fail", ["move", "open-after-move", "start", "silent", "open-before-load"])
def test_a_failure_leaves_the_previous_state(pc: Pc, fail: str, previous: bool) -> None:
    before = None
    if previous:
        # Written by the step itself, so the rollback has its access list to bring back.
        assert pc.run("set") == "ok"
        pc.file.write_text(OLD, encoding="ascii")
        before = (pc.file.stat().st_ino, presence_elevation._read_security(pc.file))
    result = pc.run("set", keys=(NEXT_KEY,), fail=fail)
    assert result.startswith("failed: a protecao pedida para a tela de bloqueio NAO esta ligada")
    if previous:
        # The very same file, with its own access list: never a trusted copy of an untrusted one.
        assert pc.file.read_text(encoding="ascii") == OLD
        assert (pc.file.stat().st_ino, presence_elevation._read_security(pc.file)) == before
        assert _users_masks(pc.file) == []
        assert result.endswith("o arquivo anterior foi mantido")
        assert pc.names == {"logs", "unlock.json"}
    else:
        assert result.endswith("nenhum arquivo ficou")
        assert pc.names == {"logs"}
    assert pc.services[-2:] == ["stop", "start"]


def test_the_sign_in_access_is_a_field_of_the_same_protected_file(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert pc.run("access") == "ok"
    lock = {"device": DEVICE, "keys": [KEY]}
    assert json.loads(pc.file.read_bytes()) == {**lock, "prelogon": True}
    assert "access opens: Running" in pc.calls
    assert _refusal(pc, monkeypatch) is None
    assert pc.run("access-off") == "ok"
    assert json.loads(pc.file.read_bytes()) == lock
    assert pc.services == ["stop", "start"]
    assert _refusal(pc, monkeypatch) is None
    assert {sid for sid, _mask in _security_as_admin(pc.file).grants} == {ADMINS, SYSTEM}
    assert pc.run("access-off") == "ok"
    assert pc.services == []
    assert pc.names == {"logs", "unlock.json"}


def test_an_access_that_fails_brings_back_the_very_same_file(pc: Pc) -> None:
    assert pc.run("set") == "ok"
    before = (pc.file.stat().st_ino, presence_elevation._read_security(pc.file))
    result = pc.run("access", keys=(NEXT_KEY,), fail="access")
    assert result.startswith("failed: o acesso antes do logon NAO foi ligado: the access failed")
    assert json.loads(pc.file.read_bytes()) == {"device": DEVICE, "keys": [KEY]}
    assert (pc.file.stat().st_ino, presence_elevation._read_security(pc.file)) == before
    assert pc.names == {"logs", "unlock.json"}
    assert pc.services == ["stop", "start", "stop", "start"]


def test_the_field_never_leaves_a_file_that_others_can_change(pc: Pc) -> None:
    _write_with_old_access(pc.file, users="M")
    on = json.dumps({"device": DEVICE, "keys": [KEY], "prelogon": True})
    pc.file.write_text(on, encoding="ascii")
    assert pc.run("access-off").startswith("failed: ")
    assert pc.file.read_text(encoding="ascii") == on
    assert _users_masks(pc.file)


def test_a_service_that_was_stopped_stays_stopped_after_a_failure(pc: Pc) -> None:
    assert "NAO esta ligada" in pc.run("set", fail="was-stopped")
    assert pc.services == ["stop", "start", "stop"]


def test_the_helper_log_is_followed_across_a_rotation(pc: Pc) -> None:
    # Full enough that the helper's first line moves the old log away.
    log = pc.data / "logs" / "desktop-helper.log"
    log.write_text("unlock.json recusado: old line\n" + "x" * 999_990 + "\n", encoding="ascii")
    assert pc.run("set") == "ok"
    assert log.with_name("desktop-helper.log.1").exists()


def test_removing_the_keys_restarts_the_helper_without_the_file(pc: Pc) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    assert pc.run("clear") == "ok"
    assert pc.names == {"logs"}
    assert pc.services == ["stop", "start"]


def test_a_removal_the_helper_does_not_confirm_puts_the_file_back(pc: Pc) -> None:
    assert pc.run("set") == "ok"
    pc.file.write_text(OLD, encoding="ascii")
    assert "NAO foi desligada" in pc.run("clear", fail="silent")
    assert pc.file.read_text(encoding="ascii") == OLD
    assert _users_masks(pc.file) == []
    assert pc.names == {"logs", "unlock.json"}


@pytest.mark.parametrize("step", ["set", "clear"])
def test_a_file_held_by_a_reader_stays_and_the_step_can_be_retried(pc: Pc, step: str) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    with pc.file.open("rb"):
        result = pc.run(step, keys=(NEXT_KEY,))
        assert "em uso por outro programa; tente de novo" in result
        assert result.endswith("o arquivo anterior foi mantido")
        assert pc.file.read_text(encoding="ascii") == OLD
        assert pc.names == {"logs", "unlock.json"}
        assert pc.services[-2:] == ["stop", "start"]
    assert pc.run(step, keys=(NEXT_KEY,)) == "ok"
    assert pc.names == ({"logs", "unlock.json"} if step == "set" else {"logs"})


@pytest.mark.parametrize("after", ["set", "clear", "install"])
def test_a_failed_restoration_keeps_the_helper_stopped_until_the_file_is_back(
    pc: Pc, after: str
) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    result = pc.run("clear", fail="hold-previous")
    assert result.endswith("o estado anterior NAO voltou por inteiro; o servico ficou parado")
    assert pc.services == ["stop", "start", "stop"]
    # Without the file the helper has no lock, so a reboot must not start it either.
    assert "autostart: disabled" in pc.calls
    assert pc.names == {"logs", "unlock.json.previous"}
    # The only good copy goes back in place before anything else, even if the next step fails.
    failed = pc.run(after, keys=(WEAK_KEY,), fail="runtime" if after == "install" else "start")
    assert failed.startswith("failed: ")
    assert pc.calls[1] == "autostart: delayed-auto"
    assert pc.file.read_text(encoding="ascii") == OLD
    assert pc.names == {"logs", "unlock.json"}


def test_a_new_file_that_cannot_be_undone_keeps_the_helper_stopped(pc: Pc) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    result = pc.run("set", keys=(NEXT_KEY,), fail="hold-new")
    assert result.endswith("o estado anterior NAO voltou por inteiro; o servico ficou parado")
    assert pc.services == ["stop", "start", "stop"]
    assert (pc.data / "unlock.json.previous").read_text(encoding="ascii") == OLD
    # A file is in place, so the lock stays on after a reboot.
    assert "autostart: disabled" not in pc.calls


@pytest.mark.parametrize(
    ("fail", "report"),
    [
        ("no-stop", "o servico NAO parou"),
        ("hold-previous-no-disable", "o servico AINDA sobe com o Windows, sem a trava"),
    ],
)
def test_a_rollback_that_leaves_the_service_unsafe_says_so(pc: Pc, fail: str, report: str) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    result = pc.run("clear", fail=fail)
    assert result.endswith(f"o estado anterior NAO voltou por inteiro; {report}")
    assert pc.services == ["stop", "start", "stop"]


def test_a_brief_reader_does_not_stop_the_restoration(pc: Pc) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    result = pc.run("clear", fail="hold-previous-briefly")
    assert result.endswith("o arquivo anterior foi mantido")
    assert pc.file.read_text(encoding="ascii") == OLD
    assert pc.names == {"logs", "unlock.json"}
    assert pc.services == ["stop", "start", "stop", "start"]


def test_uninstall_with_a_file_held_removes_the_rest_and_can_be_run_again(pc: Pc) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    key, helper_log = pc.data / "session-4242.key", pc.data / "logs" / "desktop-helper.log"
    leftover = pc.data / "unlock.json.previous"
    for path in (key, helper_log, leftover):
        path.write_text("x", encoding="ascii")
    program = pc.root / "pf" / "UniOver" / "desktop"
    (program / "app").mkdir()
    (program / "app" / "main.py").write_text("x", encoding="ascii")
    with pc.file.open("rb"), helper_log.open("rb"):
        result = pc.run("uninstall")
        assert result.startswith("failed: ")
        assert "rode a remocao de novo" in result
        assert pc.file.read_text(encoding="ascii") == OLD
        assert not program.exists()
        assert pc.names == {"logs", "unlock.json"}
        for path in (pc.file, helper_log):
            assert str(path) in result
            assert f"nao consegui apagar {path}: " in _install_log(pc)
    assert pc.run("uninstall") == "ok"
    assert not pc.data.exists()


def test_uninstall_keeps_the_file_while_the_service_does_not_stop(pc: Pc) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    assert pc.run("uninstall", fail="never-stops") == "failed: the service did not stop"
    assert pc.file.read_text(encoding="ascii") == OLD


@pytest.mark.parametrize("fail", ["", "restarted"])
def test_uninstall_removes_the_file_only_with_the_service_stopped(pc: Pc, fail: str) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    assert pc.run("uninstall", fail=fail) == "ok"
    assert "lock goes: Stopped" in pc.calls
    assert "lock goes: Running" not in pc.calls


def test_a_reinstall_closes_an_old_file_to_users_and_changes_nothing_else(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    _write_with_old_access(pc.file)
    leftover = pc.data / "unlock.json.previous"
    _write_with_old_access(leftover)
    before = (pc.file.stat().st_ino, pc.file.stat().st_mtime_ns)
    old = presence_elevation._read_security(pc.file)
    # A reader that is already there does not get in the way.
    with pc.file.open("rb"):
        assert pc.run("install") == "ok"
    assert pc.file.read_text(encoding="ascii") == OLD
    assert (pc.file.stat().st_ino, pc.file.stat().st_mtime_ns) == before
    new = presence_elevation._read_security(pc.file)
    assert new.owner == old.owner
    assert sorted(new.grants) == sorted(grant for grant in old.grants if grant[0] != USERS)
    assert _users_masks(leftover) == []
    assert _refusal(pc, monkeypatch) is None


def test_a_reinstall_does_not_make_a_file_users_could_change_trusted(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    _write_with_old_access(pc.file, users="M")
    before = presence_elevation._read_security(pc.file)
    assert pc.run("install") == "ok"
    assert presence_elevation._read_security(pc.file) == before
    assert f"{pc.file} continua como estava: " in _install_log(pc)
    assert _refusal(pc, monkeypatch) is not None


def test_a_reinstall_that_cannot_close_the_file_keeps_the_lock_and_says_so(pc: Pc) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    # Nobody, not even the owner, may change this access list.
    rules = [f"*{OWNER_RIGHTS}:(RX)", f"*{USERS}:(R)"]
    # An elevated runner creates the file with explicit rules of these two, which stay when
    # inheritance goes. Removed first, while this account may still change the list.
    _icacls(pc.file, "/remove:g", f"*{SYSTEM}", f"*{ADMINS}")
    _icacls(pc.file, "/inheritance:r", "/grant:r", *rules)
    before = presence_elevation._read_security(pc.file)
    assert {sid for sid, _mask in before.grants} == {OWNER_RIGHTS, USERS}
    assert pc.run("install") == "ok"
    assert pc.file.read_text(encoding="ascii") == OLD
    assert presence_elevation._read_security(pc.file) == before
    assert f"{pc.file} continua como estava: " in _install_log(pc)


@pytest.mark.parametrize("fail", ["", "runtime"], ids=["installed", "failed"])
@pytest.mark.parametrize("pinned", [True, False], ids=["pinned", "not-pinned"])
def test_a_reinstall_neither_creates_nor_changes_the_file(pc: Pc, pinned: bool, fail: str) -> None:
    if pinned:
        pc.file.write_text(OLD, encoding="ascii")
    assert pc.run("install", fail=fail) == ("failed: the runtime failed" if fail else "ok")
    assert pc.file.exists() is pinned
    if pinned:
        assert pc.file.read_text(encoding="ascii") == OLD


def test_a_failed_first_install_does_not_drop_a_file_left_there(pc: Pc) -> None:
    # Without a registered service the rollback cleans the known data files.
    pc.file.write_text(OLD, encoding="ascii")
    script = HARNESS.replace("return $Binary }", "return $null }")
    assert script != HARNESS
    with pytest.MonkeyPatch.context() as patch:
        patch.setitem(globals(), "HARNESS", script)
        assert pc.run("install", fail="runtime") == "failed: the runtime failed"
    assert pc.file.read_text(encoding="ascii") == OLD


def test_uninstall_removes_the_file_and_its_leftovers(pc: Pc) -> None:
    for name in ("unlock.json", "unlock.json.new", "unlock.json.previous"):
        (pc.data / name).write_text(OLD, encoding="ascii")
    assert pc.run("uninstall") == "ok"
    assert not pc.data.exists()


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


def test_the_first_installation_turns_the_lock_on_in_the_same_elevation(pc: Pc) -> None:
    assert _install_with_candidates(pc, code=TRUST["code"]) == "ok"
    assert json.loads(pc.file.read_bytes()) == {"device": TRUST["device"], "keys": TRUST["keys"]}
    # The window comes from the copy ordinary users cannot change.
    tools = pc.root / "pf" / "UniOver" / "desktop" / "app" / "tools"
    assert f"window from: {tools / 'unlock-trust.ps1'}" in pc.calls
    assert pc.services == ["stop", "start", "stop", "start"]


@pytest.mark.parametrize("earlier", [True, False], ids=["earlier-file", "no-file"])
def test_not_now_installs_the_service_and_leaves_the_lock_as_it_was(pc: Pc, earlier: bool) -> None:
    if earlier:
        pc.file.write_text(OLD, encoding="ascii")
    assert _install_with_candidates(pc) == "ok"
    assert "cancel: Agora não" in pc.calls
    assert len(_on_screen(pc)) == 1
    assert pc.file.exists() is earlier
    if earlier:
        assert pc.file.read_text(encoding="ascii") == OLD
    assert pc.services == ["stop", "start"]


@pytest.mark.parametrize("missing", ["DEVICE", "KEYS"])
def test_without_candidates_the_installation_shows_nothing(pc: Pc, missing: str) -> None:
    assert _install_with_candidates(pc, code=TRUST["code"], without=missing) == "ok"
    assert _on_screen(pc) == []
    assert not pc.file.exists()
    assert pc.services == ["stop", "start"]


@pytest.mark.parametrize("earlier", [True, False], ids=["earlier-file", "no-file"])
def test_a_lock_that_fails_keeps_the_service_and_the_earlier_file(pc: Pc, earlier: bool) -> None:
    if earlier:
        assert pc.run("set") == "ok"
        pc.file.write_text(OLD, encoding="ascii")
    assert _install_with_candidates(pc, code=TRUST["code"], fail="second-start") == "ok"
    assert "NAO esta ligada" in _on_screen(pc)[-1]
    assert pc.names == ({"logs", "unlock.json"} if earlier else {"logs"})
    if earlier:
        assert pc.file.read_text(encoding="ascii") == OLD
    assert "delete" not in pc.calls
    assert pc.services[-2:] == ["stop", "start"]


def test_candidates_out_of_format_do_not_open_the_window(pc: Pc) -> None:
    assert _install_with_candidates(pc, keys="x") == "ok"
    assert _on_screen(pc) == ["message: Não deu certo: chave publica fora do formato"]
    assert not pc.file.exists()


def test_a_service_that_does_not_come_back_is_not_reported_as_installed(pc: Pc) -> None:
    result = _install_with_candidates(pc, code=TRUST["code"], fail="no-restart")
    assert result.startswith("failed: o servico foi instalado, mas nao voltou")
    assert not pc.file.exists()


def test_an_update_refreshes_the_scripts_and_does_not_open_the_window(pc: Pc) -> None:
    tools = pc.root / "pf" / "UniOver" / "desktop" / "app" / "tools"
    tools.mkdir(parents=True)
    for name in SCRIPTS:
        (tools / name).write_text("old", encoding="ascii")
    assert _install_with_candidates(pc, code=TRUST["code"], first=False) == "ok"
    assert _on_screen(pc) == []
    assert not pc.file.exists()
    for name in SCRIPTS:
        assert (tools / name).read_bytes() == (AGENT / "tools" / name).read_bytes()


def test_only_the_code_window_calls_the_step_and_receives_the_candidates() -> None:
    # Whoever picks the PC and the keys signs their own approval, so only the script that checks
    # them against the typed code (test_unlock_trust_step.py) may pass them on.
    text = SCRIPT.read_text(encoding="ascii")
    for name in ("Set-UnlockFile", "Clear-UnlockFile"):
        callers = {
            script.name: [
                line.strip()
                for line in script.read_text(encoding="utf-8-sig").splitlines()
                if name in line and not line.lstrip().startswith("#")
            ]
            for script in (AGENT / "tools").glob("*.ps1")
        }
        found = {script: lines for script, lines in callers.items() if lines}
        assert found.keys() == {SCRIPT.name, "unlock-trust.ps1"}
        assert len(found["unlock-trust.ps1"]) == 1
        assert [line.startswith(f"function {name}") for line in found[SCRIPT.name]] == [True]
    parameters = text[text.index("param(") : text.index("Set-StrictMode")]
    assert re.findall(r"\$(\w*(?:Device|Key)\w*)", parameters) == ["UnlockDevice", "UnlockKeys"]
    uses = [
        line.strip()
        for line in text[text.index("Set-StrictMode") :].splitlines()
        if re.search(r"\$Unlock(Device|Keys)\b", line)
    ]
    # Only the condition that opens the window and the call that hands them over to be checked.
    assert len(uses) == 2
    assert uses[0].endswith("{ Invoke-FirstUnlock }")
    assert "unlock-trust.ps1" in uses[1]


def test_a_helper_that_never_becomes_ready_fails_the_unlock_step(pc: Pc) -> None:
    pc.file.write_text(OLD, encoding="ascii")
    result = pc.run("set", keys=(NEXT_KEY,), fail="no-pipe")
    assert result.startswith("failed: ")
    assert "o ajudante nao confirmou a leitura" in result
    assert pc.file.read_text(encoding="ascii") == OLD


def test_an_install_with_a_console_user_waits_for_the_helper(pc: Pc) -> None:
    assert pc.run("install") == "ok"
    assert "ajudante da tela de bloqueio no ar" in _install_log(pc)


def test_an_install_whose_helper_never_becomes_ready_ends_with_its_own_code(pc: Pc) -> None:
    assert _install_with_candidates(pc, code=TRUST["code"], fail="no-pipe") == "ok"
    assert pc.code == EXIT_HELPER_LATE
    assert "o ajudante nao confirmou a leitura" in _install_log(pc)
    # The service stays as installed, and the first unlock step waits for a helper that answers.
    assert "delete" not in pc.calls
    assert pc.services[-1] == "start"
    assert _on_screen(pc) == []
    assert not pc.file.exists()


def test_an_install_that_fails_keeps_the_ordinary_failure(pc: Pc) -> None:
    assert pc.run("install", fail="runtime") == "failed: the runtime failed"
    assert pc.code == 0  # the script then ends with 1


@pytest.mark.parametrize("console", ["none", "unknown"])
def test_an_install_without_a_known_console_user_only_logs_it(pc: Pc, console: str) -> None:
    pc.extra["UNIOVER_TEST_CONSOLE"] = console
    assert pc.run("install", fail="no-pipe") == "ok"
    assert "ajudante da tela de bloqueio nao visto" in _install_log(pc)
