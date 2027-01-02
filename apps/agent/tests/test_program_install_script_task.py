# ruff: noqa: E501 - PowerShell scripts as text
"""The startup task that the install script registers, and the probe of the program.

The functions come from `install-windows.ps1` itself and run in Windows PowerShell 5.1 on temporary
folders; the Task Scheduler is the fake one of `scheduler_tasks`. Nothing is installed.
"""

import asyncio
from pathlib import Path

import pytest

from uniover_agent.adapters import installation
from uniover_agent.adapters.self_care_checks import TaskState, query_task, startup_task_check

from .scheduler_tasks import SchedulerTasks, powershell
from .support_program_install import anchor as anchor  # noqa: PLC0414 - fixture
from .support_program_install import register_from_script, working_program
from .test_installer_swap import POWERSHELL, installed, run

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


def test_the_script_and_the_agent_agree_on_a_task_that_opens_the_program(
    tmp_path: Path, anchor: Path, scheduler_tasks: SchedulerTasks
) -> None:
    working_program(anchor)
    name = scheduler_tasks.name()
    state = register_from_script(tmp_path, name, anchor)
    assert (state.execute, state.arguments) == (str(anchor / "uniover.exe"), "--run")
    result = asyncio.run(startup_task_check(tmp_path / "dados", anchor, name=name).run())
    assert result.ok, result.detail
    assert not list(anchor.glob("*probe*"))


def test_the_script_keeps_the_script_host_when_the_program_does_not_run(
    tmp_path: Path, anchor: Path, scheduler_tasks: SchedulerTasks
) -> None:
    (anchor / "uniover.exe").write_bytes(b"not a program")
    state = register_from_script(tmp_path, scheduler_tasks.name(), anchor)
    assert state.execute.lower().endswith("wscript.exe")
    assert state.arguments == f'//B //Nologo "{anchor / "launcher.vbs"}"'


@pytest.mark.parametrize("renamed", [False, True])
def test_a_failed_reinstall_puts_back_the_task_that_worked(
    tmp_path: Path, anchor: Path, scheduler_tasks: SchedulerTasks, renamed: bool
) -> None:
    # The working agent starts through PowerShell; the new action (the Script Host here) is
    # registered and then the start fails. The recovery must start the task as it was before.
    app = installed(tmp_path)
    (anchor / "uniover.exe").write_bytes(b"not a program")
    name = scheduler_tasks.name()
    previous = scheduler_tasks.name("previous") if renamed else name
    body = (
        f"$taskName = '{name}'; $previousTaskName = '{previous}'; $anchor = $env:UNIOVER_TEST_ANCHOR\n"
        "$program = Join-Path $anchor 'uniover.exe'\n"
        "$launcher = Join-Path $anchor 'launcher.ps1'; $launcherVbs = Join-Path $anchor 'launcher.vbs'\n"
        "$old = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -WindowStyle Hidden -File \"' + $launcher + '\"')\n"
        "Register-ScheduledTask -TaskName $previousTaskName -Action $old -Trigger (New-ScheduledTaskTrigger -AtLogOn) -Force | Out-Null\n"
        "$script:started = @()\n"
        "function Start-ScheduledTask { param($TaskName, $ErrorAction) $script:started += $TaskName }\n"
        "Register-AgentTask\n"
        "if ((Get-ScheduledTask -TaskName $taskName).Actions[0].Execute -notlike '*wscript.exe') { throw 'not replaced' }\n"
        "Restore-RunningAgent\n"
        "$script:started\n"
    )
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("UNIOVER_TEST_ANCHOR", str(anchor))
        done = run(
            tmp_path,
            body,
            b"",
            "Register-AgentTask",
            "Test-AgentProgram",
            "Restore-RunningAgent",
            app=app,
        )
    assert done.returncode == 0, done.stderr
    assert [line.strip() for line in done.stdout.splitlines() if line.strip()] == [previous]
    state = query_task(previous, anchor)
    assert state is not None
    assert (state.execute, state.arguments) == (
        "powershell.exe",
        f'-NoProfile -WindowStyle Hidden -File "{anchor / "launcher.ps1"}"',
    )
    if renamed:
        assert query_task(name, anchor) == TaskState(False)


def test_the_name_of_another_program_is_not_taken(
    tmp_path: Path, anchor: Path, scheduler_tasks: SchedulerTasks
) -> None:
    name = scheduler_tasks.name()
    body = (
        f"$taskName = '{name}'; $previousTaskName = $taskName; $anchor = $env:UNIOVER_TEST_ANCHOR\n"
        "$program = Join-Path $anchor 'uniover.exe'\n"
        "$launcher = Join-Path $anchor 'launcher.ps1'; $launcherVbs = Join-Path $anchor 'launcher.vbs'\n"
        "$other = New-ScheduledTaskAction -Execute 'other.exe' -Argument '/x'\n"
        "Register-ScheduledTask -TaskName $taskName -Action $other -Trigger (New-ScheduledTaskTrigger -AtLogOn) | Out-Null\n"
        "Register-AgentTask"
    )
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("UNIOVER_TEST_ANCHOR", str(anchor))
        done = run(tmp_path, body, b"", "Register-AgentTask", "Test-AgentProgram")
    assert done.returncode != 0
    assert "Outro programa ja usa o nome" in done.stderr.replace("\n", "")
    kept = powershell(
        "$a=(Get-ScheduledTask -TaskName $env:UNIOVER_TEST_TASK).Actions[0];"
        "$a.Execute+' '+$a.Arguments",
        task=name,
    )
    assert kept.stdout.strip() == "other.exe /x"
    assert query_task(name, anchor) == TaskState(False)


@pytest.mark.parametrize("works", [True, False])
def test_the_program_probe_never_removes_a_file_it_did_not_write(
    tmp_path: Path, anchor: Path, works: bool
) -> None:
    if works:
        working_program(anchor)
    else:
        (anchor / "uniover.exe").write_bytes(b"not a program")
    kept = anchor / "program-probe.txt"
    kept.write_text("already here", encoding="ascii")
    before = set(anchor.iterdir())
    body = "$anchor = $env:UNIOVER_TEST_ANCHOR; $program = Join-Path $anchor 'uniover.exe'\nTest-AgentProgram"
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("UNIOVER_TEST_ANCHOR", str(anchor))
        done = run(tmp_path, body, b"", "Test-AgentProgram")
    assert done.returncode == 0, done.stderr
    assert done.stdout.strip() == str(works)
    assert kept.read_text(encoding="ascii") == "already here"
    assert set(anchor.iterdir()) == before


def test_the_agent_probe_never_removes_a_file_it_did_not_write(
    tmp_path: Path, anchor: Path
) -> None:
    (anchor / "uniover.exe").write_bytes(b"not a program")
    kept = tmp_path / "runtime" / "program-probe.txt"
    kept.parent.mkdir()
    kept.write_text("already here", encoding="ascii")
    assert not installation._program_works(anchor, tmp_path)
    assert kept.read_text(encoding="ascii") == "already here"
    assert list(kept.parent.iterdir()) == [kept]


def test_an_install_without_the_program_keeps_the_script_host_task(
    tmp_path: Path, scheduler_tasks: SchedulerTasks
) -> None:
    folder = tmp_path / "Jo\u00e3o" / "UniOver-local"
    folder.mkdir(parents=True)
    (folder / "launcher.vbs").write_text("' v\n", encoding="ascii")
    state = register_from_script(tmp_path, scheduler_tasks.name(), folder)
    assert state.execute.lower().endswith("wscript.exe")
    assert state.arguments == f'//B //Nologo "{folder / "launcher.vbs"}"'
