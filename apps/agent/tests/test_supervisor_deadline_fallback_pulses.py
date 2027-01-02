"""Testes do pulso do supervisor e dos mutexes do lançador."""

import os
import subprocess
import time
from pathlib import Path

import pytest

from .launcher_isolation import isolated_launcher
from .support_supervisor_deadlines import run_launcher, starts, stop
from .test_launcher_recovery import POWERSHELL, folder
from .test_supervisor_guardrails import CURRENT, wait_for

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


def spawn_decoy(script: Path) -> subprocess.Popen[bytes]:
    script.parent.mkdir(parents=True, exist_ok=True)
    script.write_text("Start-Sleep -Seconds 300\n", encoding="ascii")
    return subprocess.Popen(  # noqa: S603 - PowerShell do sistema; script do próprio teste
        [
            str(POWERSHELL),
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(script),
        ],
        creationflags=0x08000000,
    )


def busy_supervisor() -> str:
    """Supervisor novo que perde o mutex: anota a partida e sai com 43."""
    return "Add-Content -LiteralPath $env:UNIOVER_TEST_MARKER -Value 'x'\nexit 43\n"


def test_a_mutex_holder_with_a_frozen_pulse_is_swept_again(tmp_path: Path) -> None:
    base = tmp_path / "UniOver"
    app = folder(base, "app", "x", CURRENT)
    (app / "tools" / "run-agent.ps1").write_text(busy_supervisor(), encoding="ascii")
    runtime = base / "runtime"
    runtime.mkdir()
    alive = runtime / "supervisor-alive"
    alive.write_text("x", encoding="ascii")
    old = time.time() - 3600
    os.utime(alive, (old, old))
    launcher = run_launcher(tmp_path, stale="5", extra={"UNIOVER_LAUNCHER_BUSY_WAIT_SECONDS": "2"})
    decoy = None
    try:
        assert wait_for(lambda: starts(tmp_path) >= 1, 60)
        decoy = spawn_decoy(base / "run-agent.ps1")
        assert decoy.wait(timeout=90) is not None
        log = (base / "logs" / "supervisor.log").read_text("utf-8")
        assert "refaco a varredura" in log
        before = log.split("refaco a varredura")[0]
        assert before.count("ja ha um supervisor vivo") >= 2
        assert "supervisor.unresponsive" in (runtime / "diagnostics.jsonl").read_text("utf-8")
    finally:
        if decoy is not None and decoy.poll() is None:
            decoy.kill()
        stop(launcher)


def test_a_mutex_holder_with_a_fresh_pulse_is_left_alone(tmp_path: Path) -> None:
    base = tmp_path / "UniOver"
    app = folder(base, "app", "x", CURRENT)
    (app / "tools" / "run-agent.ps1").write_text(busy_supervisor(), encoding="ascii")
    runtime = base / "runtime"
    runtime.mkdir()
    alive = runtime / "supervisor-alive"
    alive.write_text("x", encoding="ascii")
    launcher = run_launcher(tmp_path, stale="5", extra={"UNIOVER_LAUNCHER_BUSY_WAIT_SECONDS": "2"})
    decoy = None
    try:
        assert wait_for(lambda: starts(tmp_path) >= 1, 60)
        decoy = spawn_decoy(base / "run-agent.ps1")
        end = time.monotonic() + 15
        while time.monotonic() < end:
            alive.write_text("x", encoding="ascii")
            time.sleep(0.5)
        assert decoy.poll() is None
    finally:
        if decoy is not None and decoy.poll() is None:
            decoy.kill()
        stop(launcher)


def test_a_fallback_that_stops_its_pulse_is_watched_and_restarted(tmp_path: Path) -> None:
    base = tmp_path / "UniOver"
    base.mkdir()
    (base / "run-agent.fallback.ps1").write_text(
        "# supervisor-alive\n"
        "Add-Content -LiteralPath $env:UNIOVER_TEST_MARKER -Value 'fallback'\n"
        "Start-Sleep -Seconds 300\n",
        encoding="ascii",
    )
    launcher = run_launcher(tmp_path, stale="3")
    try:
        assert wait_for(lambda: starts(tmp_path) >= 2, 120)
        log = (base / "logs" / "supervisor.log").read_text("utf-8")
        assert "sem sinal" in log
    finally:
        stop(launcher)


def test_a_healthy_fallback_that_never_writes_the_pulse_is_never_killed(tmp_path: Path) -> None:
    base = tmp_path / "UniOver"
    base.mkdir()
    (base / "run-agent.fallback.ps1").write_text(
        "Add-Content -LiteralPath $env:UNIOVER_TEST_MARKER -Value 'fallback'\n"
        "Start-Sleep -Seconds 300\n",
        encoding="ascii",
    )
    launcher = run_launcher(tmp_path, stale="3")
    try:
        assert wait_for(lambda: starts(tmp_path) >= 1, 60)
        time.sleep(20)
        assert starts(tmp_path) == 1
        log = base / "logs" / "supervisor.log"
        assert not log.exists() or "sem sinal" not in log.read_text("utf-8")
    finally:
        stop(launcher)


def test_the_launcher_creates_the_pulse_file_before_the_supervisor_starts(tmp_path: Path) -> None:
    base = tmp_path / "UniOver"
    app = folder(base, "app", "x", CURRENT)
    (app / "tools" / "run-agent.ps1").write_text(
        "Add-Content -LiteralPath $env:UNIOVER_TEST_MARKER -Value ([string](Test-Path -LiteralPath "
        "(Join-Path $env:LOCALAPPDATA 'UniOver\\runtime\\supervisor-alive')))\n"
        "Start-Sleep -Seconds 300\n",
        encoding="ascii",
    )
    launcher_copy = isolated_launcher(tmp_path)
    text = launcher_copy.read_text(encoding="ascii")
    start_line = "$process = [System.Diagnostics.Process]::Start($info)\n"
    assert text.count(start_line) == 1
    hold = (
        "    for ($i = 0; $i -lt 600 -and -not (Test-Path -LiteralPath $env:UNIOVER_TEST_MARKER); "
        "$i++) { Start-Sleep -Milliseconds 100 }\n"
    )
    launcher_copy.write_text(text.replace(start_line, start_line + hold), encoding="ascii")
    launcher = run_launcher(tmp_path, stale="300", script=launcher_copy)
    try:
        assert wait_for(lambda: starts(tmp_path) >= 1, 60)
        seen = (tmp_path / "started.txt").read_text(encoding="utf-8-sig").split()
        assert seen[0] == "True"
    finally:
        stop(launcher)
