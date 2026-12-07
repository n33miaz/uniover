"""`install-desktop.ps1`: reaproveita o instalador da presença com os valores do serviço novo."""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell só no Windows")

SCRIPT = Path(__file__).resolve().parents[1] / "tools" / "install-desktop.ps1"

HARNESS = r"""
$ErrorActionPreference = 'Stop'
$sid = $env:UNIOVER_TEST_SID
. $env:UNIOVER_TEST_SCRIPT -Action install -Source $env:UNIOVER_TEST_SOURCE -Uv 'C:\nada\uv.exe' `
    -RequesterSid $sid
$refused = ''
try { Assert-InstallArguments } catch { $refused = $_.Exception.Message }
[pscustomobject]@{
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
        [str(powershell_path()), "-NoProfile", "-NonInteractive", "-Command", HARNESS],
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
    assert "session-1.key" in values["known"]  # type: ignore[operator]
    # Origem incompleta: recusada antes de qualquer mudança.
    assert "incompleto" in str(values["refused"])


def test_desktop_installer_refuses_requester_that_is_not_a_user_sid(tmp_path: Path) -> None:
    values = _run("S-1-5-18", tmp_path)
    assert "RequesterSid" in str(values["refused"])
