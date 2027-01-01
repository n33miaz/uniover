# ruff: noqa: E501 - PowerShell scripts as text
"""The startup task that the agent registers: installed program or Script Host.

The functions come from `install-windows.ps1` itself and run in Windows PowerShell 5.1 on temporary
folders; the Task Scheduler is the fake one of `scheduler_tasks`. Nothing is installed.
"""

import os
import time
from pathlib import Path

import pytest

from uniover_agent.adapters import installation
from uniover_agent.adapters.self_care_checks import query_task

from .scheduler_tasks import SchedulerTasks
from .support_program_install import anchor as anchor  # noqa: PLC0414 - fixture
from .support_program_install import packaged_program, register_from_script
from .test_installer_swap import INSTALLER, POWERSHELL, run

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


@pytest.mark.parametrize("runs", [True, False])
def test_the_agent_points_the_task_at_the_program_only_when_it_runs(
    anchor: Path,
    scheduler_tasks: SchedulerTasks,
    monkeypatch: pytest.MonkeyPatch,
    runs: bool,
) -> None:
    (anchor / "uniover.exe").write_bytes(b"MZ")
    monkeypatch.setattr(installation, "_program_works", lambda _anchor, _root: runs)
    monkeypatch.setattr(installation, "_windows_script_host_works", lambda _root: not runs)
    name = scheduler_tasks.name()
    assert installation._register_launcher_task(anchor, name=name)
    state = query_task(name)
    assert state is not None and state.triggers == 2
    if runs:
        assert (state.execute, state.arguments) == (str(anchor / "uniover.exe"), "--run")
    else:
        assert state.execute.lower().endswith("wscript.exe")


@pytest.mark.parametrize("missing", ["host", "launcher"])
@pytest.mark.parametrize("runs", [True, False])
def test_a_missing_task_needs_the_script_host_only_without_the_program(
    anchor: Path,
    scheduler_tasks: SchedulerTasks,
    monkeypatch: pytest.MonkeyPatch,
    missing: str,
    runs: bool,
) -> None:
    monkeypatch.setattr(installation, "_program_works", lambda _anchor, _root: runs)
    if missing == "host":
        monkeypatch.setattr(installation, "_wscript", lambda: str(anchor / "wscript.exe"))
    else:
        monkeypatch.setattr(installation, "_write_launcher_vbs", lambda _root, _log: False)
    name = scheduler_tasks.name()
    assert installation._register_launcher_task(anchor, name=name) is runs
    state = query_task(name)
    assert state is not None and state.present is runs
    if runs:
        assert (state.execute, state.arguments) == (str(anchor / "uniover.exe"), "--run")


@pytest.mark.parametrize("damaged", [False, True])
def test_an_updated_old_install_stops_opening_the_script_host(
    tmp_path: Path, anchor: Path, scheduler_tasks: SchedulerTasks, damaged: bool
) -> None:
    # The task of an install made without the downloaded installer: the Script Host.
    name = scheduler_tasks.name()
    assert register_from_script(tmp_path, name, anchor).execute.lower().endswith("wscript.exe")
    data = packaged_program(anchor / "app", damaged=damaged)

    assert installation._register_launcher_task(anchor, name=name)

    state = query_task(name, anchor)
    assert state is not None
    if damaged:
        assert state.execute.lower().endswith("wscript.exe")
        assert not (anchor / "uniover.exe").exists()
        assert (anchor / "runtime" / "launcher-task.fallback").is_file()
    else:
        assert (state.execute, state.arguments) == (str(anchor / "uniover.exe"), "--run")
        assert (anchor / "uniover.exe").read_bytes() == data
        assert not (anchor / "runtime" / "launcher-task.fallback").exists()
    assert not (anchor / "uniover.exe.new").exists()


@pytest.mark.parametrize("damaged", [False, True])
def test_a_new_install_from_the_script_opens_the_packaged_program(
    tmp_path: Path, anchor: Path, scheduler_tasks: SchedulerTasks, damaged: bool
) -> None:
    app = tmp_path / "source"
    packaged_program(app, damaged=damaged)
    for script in ("run-agent.ps1", "launcher.ps1", "launcher.vbs"):
        (app / "tools" / script).write_bytes(INSTALLER.with_name(script).read_bytes())
    name = scheduler_tasks.name()
    body = (
        f"$taskName = '{name}'; $previousTaskName = $taskName; $anchor = $env:UNIOVER_TEST_ANCHOR\n"
        "$program = Join-Path $anchor 'uniover.exe'; $fallback = Join-Path $anchor 'fallback.ps1'\n"
        "$launcher = Join-Path $anchor 'launcher.ps1'; $launcherVbs = Join-Path $anchor 'launcher.vbs'\n"
        "$source = $env:UNIOVER_TEST_SOURCE\nWrite-AgentLauncher\nRegister-AgentTask"
    )
    names = ("Write-AgentLauncher", "Install-AgentProgram", "Register-AgentTask")
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("UNIOVER_TEST_ANCHOR", str(anchor))
        patch.setenv("UNIOVER_TEST_SOURCE", str(app))
        done = run(tmp_path, body, b"", *names, "Test-AgentProgram")
    assert done.returncode == 0, done.stderr
    state = query_task(name, anchor)
    assert state is not None
    if damaged:
        assert state.execute.lower().endswith("wscript.exe")
    else:
        assert (state.execute, state.arguments) == (str(anchor / "uniover.exe"), "--run")


def test_the_program_of_the_downloaded_installer_is_kept(tmp_path: Path, anchor: Path) -> None:
    packaged_program(anchor / "app")
    (anchor / "uniover.exe").write_bytes(b"installer")
    installation._place_program(anchor, anchor)
    assert (anchor / "uniover.exe").read_bytes() == b"installer"


def test_the_script_host_is_left_once_the_program_runs_again(
    anchor: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runtime = anchor / "runtime"
    runtime.mkdir()
    marker = f"{installation.LAUNCHER_TASK_VERSION}|{installation.TASK_NAME}"
    (runtime / "launcher-task").write_text(marker, encoding="utf-8")
    fallback = runtime / "launcher-task.fallback"
    fallback.write_text("", encoding="ascii")
    works, calls = [False], []
    monkeypatch.setattr(installation, "_program_works", lambda _anchor, _root: works[0])

    def register(folder: Path, **_names: str) -> bool:
        calls.append(folder)
        return True

    monkeypatch.setattr(installation, "_register_launcher_task", register)

    def start(*, day_later: bool) -> int:
        if day_later:
            old = time.time() - installation.RETRY_AFTER_SECONDS - 10
            os.utime(fallback, (old, old))
        installation._ensure_hidden_launcher_task(anchor)
        return len(calls)

    assert start(day_later=False) == 0
    assert start(day_later=True) == 0, "still blocked: the task that works stays"
    works[0] = True
    assert start(day_later=False) == 0, "the failed try waits for another day"
    assert start(day_later=True) == 1


def test_a_file_that_is_not_a_program_is_not_trusted(tmp_path: Path, anchor: Path) -> None:
    assert not installation._program_works(anchor, tmp_path)
    (anchor / "uniover.exe").write_bytes(b"not a program")
    assert not installation._program_works(anchor, tmp_path)
    assert not (tmp_path / "runtime" / "program-probe.txt").exists()
