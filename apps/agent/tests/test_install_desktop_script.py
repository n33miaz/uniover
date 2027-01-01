"""`install-desktop.ps1`: reaproveita o instalador da presença com os valores do serviço novo."""

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from tests.test_install_presence_script import HARNESS as INSTALL_HARNESS
from tests.test_install_presence_script import Layout, Run, read, run_harness, write
from uniover_agent.adapters import presence_elevation

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell só no Windows")

SCRIPT = Path(__file__).resolve().parents[1] / "tools" / "install-desktop.ps1"
SCRIPTS = (
    "unlock-trust.ps1",
    "install-desktop.ps1",
    "install-presence.ps1",
    "install-prelogon.ps1",
)
ADMINS, SYSTEM, USERS = "S-1-5-32-544", "S-1-5-18", "S-1-5-32-545"

# The installer's rules applied for real to the scripts folder. Only an elevated process can give a
# folder to Administrators, so the test account stays as owner, with a rule of its own.
REAL_ACL = r"""
function Set-ProtectedAcl([string]$Path, [object[]]$Rules) {
    if (-not $Path.EndsWith('\app\tools')) { return }
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $all = $Rules + (New-Rule $me 'FullControl')
    if ($env:UNIOVER_TEST_OPEN) { $all += New-Rule $UsersSid 'Modify' }
    (Get-Item -LiteralPath $Path).SetAccessControl((New-ProtectedAcl $all))
}

try {
    switch"""

HARNESS = r"""
$ErrorActionPreference = 'Stop'
$sid = $env:UNIOVER_TEST_SID
. $env:UNIOVER_TEST_SCRIPT -Action install -Source $env:UNIOVER_TEST_SOURCE -Uv 'C:\nada\uv.exe' `
    -RequesterSid $sid
$refused = ''
try { Assert-InstallArguments } catch { $refused = $_.Exception.Message }
$guard = ''
try { Assert-ProgramPaths } catch { $guard = $_.Exception.Message }
# The guard still refuses roots outside the known system folders or for another service.
$strays = @()
$folder = Get-Variable -Name ServiceFolder -ValueOnly -ErrorAction SilentlyContinue
$expected = @{ ProgramRoot = $ProgramRoot; DataRoot = $DataRoot; ServiceFolder = $folder }
$bad = @(
    @{ ProgramRoot = 'C:\elsewhere\UniOver\desktop' },
    @{ DataRoot = 'C:\elsewhere\UniOver\desktop' },
    @{ ProgramRoot = (Join-Path $ProgramParent 'other') },
    @{ ProgramRoot = (Join-Path $ProgramParent 'presence') },
    @{ DataRoot = (Join-Path $DataParent 'presence') },
    @{
        ServiceFolder = 'other'
        ProgramRoot = (Join-Path $ProgramParent 'other')
        DataRoot = (Join-Path $DataParent 'other')
    }
)
foreach ($case in $bad) {
    foreach ($key in $expected.Keys) { Set-Variable -Name $key -Value $expected[$key] }
    foreach ($key in $case.Keys) { Set-Variable -Name $key -Value $case[$key] }
    try { Assert-ProgramPaths; $strays += ($case.Values -join ',') } catch { }
}
foreach ($key in $expected.Keys) { Set-Variable -Name $key -Value $expected[$key] }
$names = @(
    'session-1.key', 'session-4000.key', 'session-x.key', 'other.txt',
    'session-1-2.key', 'session-4000-123456789.key', 'session-1-1234567890.key',
    'session-1-.key', 'session-1-2-3.key', 'session-1-2.key.bak'
)
foreach ($name in $names) {
    [IO.File]::WriteAllText((Join-Path $env:UNIOVER_TEST_SOURCE $name), 'x')
}
$keys = @()
try { $keys = @(Get-SessionKeyNames $env:UNIOVER_TEST_SOURCE) } catch { }
[pscustomobject]@{
    keys = @($keys)
    guard = $guard; strays = @($strays)
    service = $ServiceName; account = $ServiceAccount; command = $ServiceCommand
    privs = $ServicePrivileges; pth = $PthName; import = $ImportCheck; log = $InstallLogName
    program = $ProgramRoot; data = $DataRoot
    source = $Source; known = @($KnownDataFiles); refused = $refused
} | ConvertTo-Json -Compress
"""


def _run(sid: str, source: Path) -> dict[str, object]:
    env = os.environ | {
        "UNIOVER_TEST_SCRIPT": str(SCRIPT),
        "UNIOVER_TEST_SID": sid,
        "UNIOVER_TEST_SOURCE": str(source),
    }
    from uniover_agent.adapters.presence_elevation import powershell_path  # noqa: PLC0415

    result = subprocess.run(  # noqa: S603 - o PowerShell do sistema, com um script do teste
        [
            str(powershell_path()),
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            HARNESS,
        ],
        capture_output=True,
        text=True,
        env=env,
        timeout=120,
        check=True,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    return json.loads(result.stdout.strip().splitlines()[-1])  # type: ignore[no-any-return]


def test_desktop_installer_overrides_presence_values(tmp_path: Path) -> None:
    values = _run("S-1-5-21-1-2-3-1001", tmp_path)
    assert values["service"] == "UniOverDesktop"
    assert values["account"] == "LocalSystem"
    assert values["command"] == "desktop-service"
    assert values["privs"] == (
        "SeTcbPrivilege/SeAssignPrimaryTokenPrivilege/SeIncreaseQuotaPrivilege/"
        "SeChangeNotifyPrivilege"
    )
    assert values["pth"] == "uniover-desktop.pth"
    assert values["import"] == "uniover_agent.composition.secure_desktop"
    assert values["log"] == "desktop-install.log"
    assert str(values["program"]).endswith(r"\UniOver\desktop")
    assert str(values["data"]).endswith(r"\UniOver\desktop")
    # Os parâmetros do script de fora chegam inteiros depois de carregar o da presença.
    assert values["source"] == str(tmp_path)

    # Origem incompleta: recusada antes de qualquer mudança.
    assert "incompleto" in str(values["refused"])


def test_desktop_installer_path_guard_accepts_only_its_own_roots(tmp_path: Path) -> None:
    values = _run("S-1-5-21-1-2-3-1001", tmp_path)
    # Install and uninstall start with this guard: it must pass for the desktop roots.
    assert values["guard"] == ""
    assert values["strays"] == []


def test_desktop_installer_removes_the_key_of_any_session(tmp_path: Path) -> None:
    values = _run("S-1-5-21-1-2-3-1001", tmp_path)
    assert {"session-1.key", "session-4000.key"} <= set(values["keys"])  # type: ignore[call-overload]


def test_desktop_installer_removes_numbered_key_files(tmp_path: Path) -> None:
    values = _run("S-1-5-21-1-2-3-1001", tmp_path)
    assert sorted(values["keys"]) == [  # type: ignore[call-overload]
        "session-1-2.key",
        "session-1.key",
        "session-4000-123456789.key",
        "session-4000.key",
    ]


def test_desktop_installer_refuses_requester_that_is_not_a_user_sid(tmp_path: Path) -> None:
    values = _run("S-1-5-18", tmp_path)
    assert "RequesterSid" in str(values["refused"])


@pytest.fixture
def desktop(tmp_path: Path) -> Layout:
    """The agent's source and an earlier installation whose scripts say `old`."""
    write(tmp_path / "source" / "src" / "uniover_agent" / "main.py", "# new")
    write(tmp_path / "source" / "pyproject.toml", "")
    write(tmp_path / "source" / "uv.lock", "")
    for name in SCRIPTS:
        write(tmp_path / "source" / "tools" / name, f"new {name}")
        write(_tools(tmp_path) / name, "old")
    return Layout(tmp_path)


def _tools(root: Path) -> Path:
    return root / "pf" / "UniOver" / "desktop" / "app" / "tools"


def _install(layout: Layout, **options: Any) -> Run:
    harness = INSTALL_HARNESS.replace("'presence'", "'desktop'")
    harness = harness.replace("\ntry {\n    switch", REAL_ACL)
    assert REAL_ACL in harness
    return run_harness(layout, harness, script=SCRIPT, **options)


def test_the_scripts_land_in_a_folder_ordinary_users_cannot_write(desktop: Layout) -> None:
    # They come from beside the running script, never from the source folder.
    assert _install(desktop).result == "ok"
    tools = _tools(desktop.root)
    assert {path.name: read(path) for path in tools.iterdir()} == {
        name: read(SCRIPT.with_name(name)) for name in SCRIPTS
    }
    me = presence_elevation._current_user_sid()
    for path in (tools, *tools.iterdir()):
        grants = presence_elevation._read_security(path).grants
        assert {sid for sid, _mask in grants} == {me, ADMINS, SYSTEM, USERS}
        users = [mask for sid, mask in grants if sid == USERS]
        assert users
        assert not any(mask & presence_elevation._WRITE_RIGHTS for mask in users)


def test_scripts_others_could_change_undo_the_installation(desktop: Layout) -> None:
    result = _install(desktop, extra={"UNIOVER_TEST_OPEN": "1"}).result
    assert result.startswith("failed: ")
    assert result.endswith("pode ser alterada por outros usuarios deste PC")
    assert {read(path) for path in _tools(desktop.root).iterdir()} == {"old"}


def test_a_failed_update_brings_the_earlier_scripts_back(desktop: Layout) -> None:
    assert _install(desktop, fail_at="pip").result.startswith("failed: uv pip install")
    assert {read(path) for path in _tools(desktop.root).iterdir()} == {"old"}


def test_a_source_without_the_scripts_is_refused(tmp_path: Path) -> None:
    for name in ("pyproject.toml", "uv.lock"):
        write(tmp_path / name, "")
    for name in ("main.py", "composition/secure_desktop.py"):
        write(tmp_path / "src" / "uniover_agent" / name, "")
    values = _run("S-1-5-21-1-2-3-1001", tmp_path)
    assert str(values["refused"]).endswith(r"falta tools\unlock-trust.ps1")
