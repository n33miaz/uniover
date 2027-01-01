"""Supervisor `run-agent.ps1`: o atalho do Menu Iniciar e o script que ele abre."""

import os
import subprocess
import time
from pathlib import Path

import pytest

from .test_supervisor_guardrails import (  # noqa: F401 - registers the `pc` fixture
    POWERSHELL,
    RUNNER,
    SYSTEM32,
    Pc,
    pc_fixture,
    wait_for,
)

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


def test_the_start_menu_shortcut_is_created_once_and_points_at_the_open_script(pc: Pc) -> None:
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    tools = pc.base / "app" / "tools"
    tools.mkdir(parents=True)
    script = tools / "tray-open.vbs"
    script.write_bytes((RUNNER.parent / "tray-open.vbs").read_bytes())
    link = pc.roaming / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "uniover.lnk"
    with pc.running():
        assert wait_for(link.exists, 30), pc.supervisor_log()
        assert wait_for(lambda: pc.starts() >= 1, 90)
        # O atalho aparece antes de ser gravado: o horario so vale depois do agente subir.
        first = link.stat().st_mtime_ns
    # Um supervisor novo (depois de uma atualizacao) nao refaz o que ja esta certo.
    with pc.running():
        assert wait_for(lambda: pc.starts() >= 2, 30)
        time.sleep(2)
    assert link.stat().st_mtime_ns == first
    read = subprocess.run(  # noqa: S603 - PowerShell do sistema lendo o atalho que o teste criou
        [
            str(POWERSHELL),
            "-NoProfile",
            "-Command",
            "$l = (New-Object -ComObject WScript.Shell).CreateShortcut($env:UNIOVER_TEST_LINK);"
            " $l.TargetPath; $l.Arguments",
        ],
        env=os.environ | {"UNIOVER_TEST_LINK": str(link)},
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
        creationflags=0x08000000,
    )
    target, arguments = read.stdout.strip().splitlines()[:2]
    assert target.lower().endswith("wscript.exe")
    assert arguments == f'"{script}"'


def test_without_the_open_script_no_shortcut_is_made(pc: Pc) -> None:
    pc.uv(["ping -n 300 127.0.0.1 > nul", "exit /b 0"])
    with pc.running():
        assert wait_for(lambda: pc.starts() >= 1, 90)
        time.sleep(1)
    assert not (pc.roaming / "Microsoft").exists()


def test_the_open_script_clears_the_closed_signal(tmp_path: Path) -> None:
    """O atalho: apaga `tray-closed` (o supervisor abre o icone) e nao mexe em mais nada."""
    base = tmp_path / "UniOver"
    (base / "app" / "tools").mkdir(parents=True)
    (base / "runtime").mkdir()
    script = base / "app" / "tools" / "tray-open.vbs"
    script.write_bytes((RUNNER.parent / "tray-open.vbs").read_bytes())
    flag = base / "runtime" / "tray-closed"
    flag.write_text("", encoding="ascii")
    other = base / "runtime" / "restart-now"
    other.write_text("", encoding="ascii")

    done = subprocess.run(  # noqa: S603 - wscript do sistema; script do repositorio
        [str(SYSTEM32 / "wscript.exe"), str(script)],
        env=os.environ | {"LOCALAPPDATA": str(tmp_path / "local")},
        check=False,
        timeout=60,
        creationflags=0x08000000,
    )

    assert done.returncode == 0
    assert wait_for(lambda: not flag.exists(), 10)
    assert other.exists()


def test_the_open_script_finds_the_installation_from_a_staged_version(tmp_path: Path) -> None:
    """Na troca sem queda o atalho aponta para `app.staging\\<sha>\\tools` e acha o runtime."""
    base = tmp_path / "UniOver"
    tools = base / "app.staging" / ("a" * 40) / "tools"
    tools.mkdir(parents=True)
    (base / "runtime").mkdir()
    script = tools / "tray-open.vbs"
    script.write_bytes((RUNNER.parent / "tray-open.vbs").read_bytes())
    flag = base / "runtime" / "tray-closed"
    flag.write_text("", encoding="ascii")

    done = subprocess.run(  # noqa: S603 - wscript do sistema; script do repositorio
        [str(SYSTEM32 / "wscript.exe"), "//B", "//Nologo", str(script)],
        env=os.environ | {"LOCALAPPDATA": str(tmp_path / "local")},
        check=False,
        timeout=60,
        creationflags=0x08000000,
    )

    assert done.returncode == 0
    assert wait_for((base / "runtime" / "tray-start-request").exists, 10)
    assert not flag.exists()
    assert not (base / "app.staging" / "runtime").exists()
