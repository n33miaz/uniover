# ruff: noqa: E501 - scripts de PowerShell em texto
"""Supervisor `run-agent.ps1`: volta atrás e remoção de pastas, no PowerShell de verdade."""

import os
import re
import subprocess
import time
from pathlib import Path

import pytest

from uniover_agent.adapters.update_status import STATUS_FILE, FileUpdateStatus

from .support_run_agent import BAD, OLD, POWERSHELL, RUNNER, TASKKILL, WINDOWS_ONLY, Pc
from .support_run_agent import pc as pc  # noqa: PLC0414 - fixture
from .test_current_pointer import link_folder

pytestmark = WINDOWS_ONLY


def test_rolling_back_swaps_the_folders_blocks_the_bad_version_and_says_so(pc: Pc) -> None:
    pc.version(pc.source, BAD)
    pc.version(pc.previous, OLD)
    (pc.runtime / "update-trial.txt").write_text(BAD + "|1", encoding="ascii")
    done = pc.run("Invoke-Rollback")
    assert done.returncode == 0, done.stderr
    assert done.stdout.split() == ["True"]  # um único valor: o `if` do laço principal depende disso
    assert (pc.source / ".version").read_text(encoding="ascii").strip() == OLD
    assert not pc.previous.exists()
    assert (pc.runtime / f"app.rejected-{BAD[:12]}" / ".version").is_file()
    assert (pc.runtime / ".blocked-versions").read_text(encoding="ascii").split() == [BAD]
    assert not (pc.runtime / "update-trial.txt").exists()
    state = pc.state()
    assert (state["outcome"], state["rolledBack"], state["blockedSha"]) == (
        "rolled_back",
        True,
        BAD,
    )
    read = FileUpdateStatus(pc.runtime / STATUS_FILE, pc.source).read()
    assert (read.installed_sha, read.blocked_sha, read.rolled_back) == (OLD, BAD, True)


def test_rolling_back_never_removes_anything_behind_a_linked_folder(pc: Pc) -> None:
    pc.version(pc.source, BAD)
    pc.version(pc.previous, OLD)
    outside = pc.base.parent / "outside"
    pc.runtime.rename(outside)
    kept = outside / f"app.rejected-{BAD[:12]}" / "keep.txt"
    kept.parent.mkdir()
    kept.write_text("keep", encoding="ascii")
    link_folder(pc.runtime, outside)

    done = pc.run("Invoke-Rollback")

    assert kept.is_file()
    assert done.stdout.split() == ["False"], done.stderr
    assert (pc.source / ".version").read_text(encoding="ascii").strip() == BAD


@pytest.mark.parametrize("linked", ["runtime", "base", None])
def test_only_a_folder_of_the_installation_is_removed(pc: Pc, linked: str | None) -> None:
    outside = pc.base.parent / "outside"
    if linked is not None:
        folder = pc.runtime if linked == "runtime" else pc.base
        folder.rename(outside)
        link_folder(folder, outside)
    environment = pc.runtime / "venv"
    (environment / "Scripts").mkdir(parents=True)

    done = pc.run("Remove-InstallFolder (Join-Path $runtime 'venv')")

    assert done.stderr == ""
    # The installation folder may be a link, as when it was moved to another disk.
    assert environment.exists() is (linked == "runtime")


def test_the_supervisor_never_removes_a_folder_by_recursion() -> None:
    lines = RUNNER.read_text(encoding="ascii").splitlines()
    assert [line for line in lines if re.search(r"Remove-Item\b.*-Recurse", line)] == []


def test_there_is_no_rolling_back_without_a_previous_version(pc: Pc) -> None:
    pc.version(pc.source, BAD)
    done = pc.run("Invoke-Rollback")
    assert done.stdout.split() == ["False"]
    assert (pc.source / ".version").read_text(encoding="ascii").strip() == BAD
    assert not (pc.runtime / ".blocked-versions").exists()


def test_a_flag_left_behind_is_only_good_for_ten_minutes(pc: Pc) -> None:
    fresh = pc.runtime / "rollback-now"
    fresh.touch()
    stale = pc.runtime / "old-rollback"
    stale.touch()
    old = time.time() - 11 * 60
    os.utime(stale, (old, old))
    done = pc.run(
        "Test-FreshFlag (Join-Path $runtime 'rollback-now'); Test-FreshFlag (Join-Path $runtime 'old-rollback');"
        "Test-FreshFlag (Join-Path $runtime 'nao-existe')"
    )
    assert done.stdout.split() == ["True", "False", "False"]


def test_the_real_supervisor_loop_goes_back_when_the_owner_asks_and_restarts_itself(
    tmp_path: Path,
) -> None:
    """O laço de verdade, com um `uv` falso: o pedido de volta atrás vira troca de pastas e saída 42."""
    base = tmp_path / "local" / "UniOver"
    pc = Pc(base)
    pc.version(pc.source, BAD)
    pc.version(pc.previous, OLD)
    fakes = tmp_path / "bin"
    fakes.mkdir()
    # `self-update` e `sync` terminam logo; `run` e `tray` ficam vivos até o supervisor matá-los.
    (fakes / "uv.cmd").write_text(
        "\n".join(
            [
                "@echo off",
                "echo %* | findstr /c:self-update > nul && exit /b 0",
                "echo %* | findstr /c:sync > nul && exit /b 0",
                "ping -n 300 127.0.0.1 > nul",
                "",
            ]
        ),
        encoding="ascii",
    )
    (pc.runtime / "rollback-now").touch()
    environment = os.environ | {
        "LOCALAPPDATA": str(tmp_path / "local"),
        "PATH": str(fakes) + os.pathsep + os.environ["PATH"],
    }
    process = subprocess.Popen(  # noqa: S603 - PowerShell do Windows e o script do repositório
        [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(RUNNER)],
        env=environment,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        code = process.wait(timeout=90)
    finally:
        if process.poll() is None:
            subprocess.run(  # noqa: S603 - taskkill do Windows
                [TASKKILL, "/PID", str(process.pid), "/T", "/F"],
                check=False,
                capture_output=True,
            )
    assert code == 42
    assert (pc.source / ".version").read_text(encoding="ascii").strip() == OLD
    assert not pc.previous.exists()
    assert (pc.runtime / ".blocked-versions").read_text(encoding="ascii").split() == [BAD]
    assert not (pc.runtime / "rollback-now").exists()
    assert pc.state()["outcome"] == "rolled_back"
