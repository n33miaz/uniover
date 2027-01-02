"""The tests that use the real Task Scheduler must not leave anything behind or open a window."""

import json
import os
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path
from typing import Any

import pytest

from . import scheduler_tasks
from .conftest import sweep_leftovers
from .scheduler_tasks import (
    MAX_AGE_SECONDS,
    PREFIX,
    SchedulerTasks,
    _is_stale,
    powershell,
    remove_task,
    sweep_stale_tasks,
)

pytestmark = pytest.mark.skipif(os.name != "nt", reason="precisa do Windows")

AGENT = Path(__file__).parents[1]


def test_invalid_sweep_age_falls_back_to_the_scheduler_default(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("UNIOVER_TEST_TASK_SWEEP", "1")
    monkeypatch.setenv("UNIOVER_TEST_TASK_MAX_AGE_SECONDS", "not-a-number")
    seen: list[float] = []
    monkeypatch.setattr(
        scheduler_tasks,
        "sweep_stale_tasks",
        lambda *, max_age: seen.append(max_age),
    )

    sweep_leftovers()

    assert seen == [MAX_AGE_SECONDS]


def test_remove_task_retries_when_a_query_reports_an_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    answers = iter([subprocess.CompletedProcess([], 1, "absent", "Get-ScheduledTask failed")] * 2)
    calls = 0

    def answer(_command: str, task: str = "") -> subprocess.CompletedProcess[str]:
        nonlocal calls
        calls += 1
        return next(answers)

    monkeypatch.setattr("tests.scheduler_tasks.powershell", answer)

    assert remove_task("UniOver-teste-error") is False
    assert calls == 2


def test_remove_task_raises_on_unexpected_scheduler_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An unexpected scheduler error (not 'task not found') should be
    reported, not treated as absent."""
    # Simulate the PowerShell command returning 'error' status (unexpected failure)
    answers = iter(
        [
            subprocess.CompletedProcess([], 0, "error", ""),
            subprocess.CompletedProcess([], 0, "error", ""),
        ]
    )

    def answer(_command: str, task: str = "") -> subprocess.CompletedProcess[str]:
        return next(answers)

    monkeypatch.setattr("tests.scheduler_tasks.powershell", answer)

    with pytest.raises(RuntimeError, match="scheduler query failed"):
        remove_task("UniOver-teste-error")


def test_remove_task_recovers_when_a_later_query_succeeds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    answers = iter(
        [
            subprocess.CompletedProcess([], 0, "error", ""),
            subprocess.CompletedProcess([], 0, "absent", ""),
        ]
    )
    monkeypatch.setattr("tests.scheduler_tasks.powershell", lambda _command, task="": next(answers))

    assert remove_task("UniOver-teste-error") is True


def test_remove_all_tries_every_name_before_reporting_a_query_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tried: list[str] = []

    def fake_remove(name: str) -> bool:
        tried.append(name)
        if name == "bad":
            raise RuntimeError("scheduler query failed")
        return True

    monkeypatch.setattr(scheduler_tasks, "remove_task", fake_remove)
    tasks = SchedulerTasks()
    tasks.names = ["first", "bad", "last"]

    with pytest.raises(RuntimeError, match="bad"):
        tasks.remove_all()

    assert tried == ["first", "bad", "last"]


def test_sweep_tries_every_stale_task_before_reporting_a_query_error(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    listing = json.dumps(
        {
            "pids": [],
            "tasks": [
                {"name": name, "arguments": f'//B "{tmp_path / name / "x.vbs"}"'}
                for name in ("bad", "good")
            ],
        }
    )
    monkeypatch.setattr(
        scheduler_tasks,
        "powershell",
        lambda _command, task=None: subprocess.CompletedProcess([], 0, listing, ""),
    )
    monkeypatch.setattr(scheduler_tasks, "_is_stale", lambda *_args: True)
    tried: list[str] = []

    def fake_remove(name: str) -> bool:
        tried.append(name)
        if name == "bad":
            raise RuntimeError("scheduler query failed")
        return True

    monkeypatch.setattr(scheduler_tasks, "remove_task", fake_remove)

    with pytest.raises(RuntimeError, match="bad"):
        sweep_stale_tasks(roots=[tmp_path])

    assert tried == ["bad", "good"]


def test_a_task_name_reaches_powershell_as_data_and_never_as_code(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Functions take precedence over cmdlets, so the real Task Scheduler is never touched.
    stubs = (
        "function New-ScheduledTaskAction {};function New-ScheduledTaskTrigger {};"
        "function Register-ScheduledTask { param($TaskName,$Action,$Trigger,[switch]$Force)"
        ' [IO.File]::AppendAllText($env:UNIOVER_SEEN, "register=$TaskName`n") };'
        "function Disable-ScheduledTask { param($TaskName)"
        ' [IO.File]::AppendAllText($env:UNIOVER_SEEN, "disable=$TaskName`n") };'
        "function Unregister-ScheduledTask { [CmdletBinding()] param($TaskName,[switch]$Confirm)"
        ' [IO.File]::AppendAllText($env:UNIOVER_SEEN, "unregister=$TaskName`n") };'
        "function Get-ScheduledTask { [CmdletBinding()] param() };"
    )
    real_run = subprocess.run

    def run(args: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        return real_run([*args[:-1], stubs + args[-1]], **kwargs)

    seen = tmp_path / "seen.txt"
    marker = tmp_path / "injected.txt"
    monkeypatch.setenv("UNIOVER_SEEN", str(seen))
    monkeypatch.setenv("UNIOVER_MARKER", str(marker))
    monkeypatch.setattr(subprocess, "run", run)
    name = (
        f"{PREFIX}synthetic'; [IO.File]::AppendAllText($env:UNIOVER_MARKER, 'x'); "
        f'{chr(0x2019)}$(1+1)"; '
    )
    tasks = SchedulerTasks()
    tasks.names.append(name)

    tasks.register(name, tmp_path / "idle.vbs")
    tasks.disable(name)
    removed = remove_task(name)

    assert not marker.exists(), "part of the task name ran as PowerShell code"
    assert removed is True
    assert seen.read_text(encoding="utf-8").splitlines() == [
        f"register={name}",
        f"disable={name}",
        f"unregister={name}",
    ]


def test_is_stale_never_takes_a_task_whose_script_is_outside_the_test_temp_folders() -> None:
    orphan = f"{PREFIX}999999999-launcher"

    assert _is_stale(orphan, r'//B "C:\AgentScripts\launcher.vbs"', set(), max_age=0) is False


@pytest.mark.parametrize("base", ["system", "pytest"])
def test_is_stale_takes_an_orphan_whose_script_is_in_a_test_temp_folder(
    base: str, tmp_path: Path
) -> None:
    orphan = f"{PREFIX}999999999-temp"
    folder = Path(tempfile.gettempdir()) if base == "system" else tmp_path
    script = folder / f"gone-{uuid.uuid4().hex}" / "idle.vbs"
    # `--basetemp` may put `tmp_path` outside every default root.
    roots = [folder]

    assert _is_stale(orphan, f'//B "{script}"', set(), max_age=3600, roots=roots) is True


def test_is_stale_accepts_a_custom_basetemp_folder() -> None:
    name = f"{PREFIX}999999999-custom"

    assert (
        _is_stale(
            name,
            r'"C:\custom-basetemp\run\idle.vbs"',
            set(),
            max_age=3600,
            roots=[Path(r"C:\custom-basetemp")],
        )
        is True
    )


@pytest.mark.parametrize(
    "node",
    [
        "test_update_path_tasks.py::test_the_real_launcher_swap_works_in_task_scheduler_and_rolls_back_on_failure",
        "test_update_path_tasks.py::test_task_rename_keeps_the_old_task_until_the_new_one_is_verified",
        "test_scheduled_task.py::test_the_real_scheduler_task_is_seen_flagged_repaired_and_always_removed",
    ],
)
def test_an_interrupted_scheduler_test_leaves_no_task_and_registers_only_hidden_idle_ones(
    node: str, tmp_path: Path
) -> None:
    state = tmp_path / "scheduler.json"
    child = subprocess.run(  # noqa: S603 - this interpreter running this repository's tests
        [
            sys.executable,
            "-m",
            "pytest",
            "-p",
            "tests.fake_task_scheduler",
            "--no-cov",
            "-p",
            "no:cacheprovider",
            f"--basetemp={tmp_path / 'child'}",
            f"tests/{node}",
        ],
        cwd=AGENT,
        env=os.environ | {"UNIOVER_FAKE_SCHEDULER": str(state), "UNIOVER_TEST_TASK_SWEEP": "0"},
        check=False,
        capture_output=True,
        timeout=300,
        creationflags=0x08000000,
    )
    assert state.is_file(), child.stdout.decode(errors="replace")
    seen = json.loads(state.read_text(encoding="utf-8"))

    assert seen["registrations"]
    assert seen["left"] == [], "the interrupted test left these tasks registered"
    for command in seen["registrations"]:
        assert "-AtLogOn" not in command
        assert "-Execute 'wscript.exe'" in command


def test_the_next_run_removes_only_the_tasks_of_a_run_that_is_gone(
    scheduler_tasks: SchedulerTasks, tmp_path: Path
) -> None:
    alive = scheduler_tasks.name("alive")
    # Same shape as a name of this process, with a process id that Windows never hands out.
    orphan = alive.replace(f"-{os.getpid()}-", "-999999999-")
    # Names from before the process id was part of them.
    homeless, aged = (f"{PREFIX}{uuid.uuid4().hex[:12]}" for _ in range(2))
    scheduler_tasks.names += [orphan, homeless, aged]
    gone = tmp_path / "gone"
    gone.mkdir()
    for name, folder in ((alive, tmp_path), (orphan, tmp_path), (homeless, gone), (aged, tmp_path)):
        done = scheduler_tasks.register(name, folder / "idle.vbs")
        assert done.returncode == 0, done.stderr
    (gone / "idle.vbs").unlink()
    gone.rmdir()

    removed = sweep_stale_tasks(only=[alive, orphan, homeless], roots=[tmp_path])
    assert sorted(removed) == sorted([orphan, homeless])
    assert sweep_stale_tasks(only=[aged], roots=[tmp_path]) == []
    assert sweep_stale_tasks(only=[aged], max_age=0, roots=[tmp_path]) == [aged]
    left = powershell(f"(Get-ScheduledTask -TaskName '{alive}').TaskName")
    assert left.stdout.strip() == alive


@pytest.mark.parametrize("folder", ["custom-base", "custom'base"])
def test_the_sweep_test_works_with_a_base_temp_outside_the_system_temp(
    folder: str, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    registered: dict[str, str] = {}

    def fake(command: str, task: str = "") -> subprocess.CompletedProcess[str]:
        out = ""
        if "Register-ScheduledTask -TaskName" in command:
            quoted = command.split("-Argument '")[1].split("';", maxsplit=1)[0]
            registered[task] = quoted.replace("''", "'")
        elif "Unregister-ScheduledTask" in command:
            registered.pop(task, None)
            out = "absent"
        elif "ConvertTo-Json" in command:
            found = [{"name": name, "arguments": value} for name, value in registered.items()]
            out = json.dumps({"pids": [os.getpid()], "tasks": found})
        else:
            out = command.split("'")[1]
        return subprocess.CompletedProcess([], 0, out, "")

    monkeypatch.setattr(scheduler_tasks, "powershell", fake)
    monkeypatch.setattr(sys.modules[__name__], "powershell", fake)
    monkeypatch.delenv("PYTEST_DEBUG_TEMPROOT", raising=False)
    monkeypatch.setattr(tempfile, "gettempdir", lambda: str(tmp_path / "system-temp"))
    base = tmp_path / folder
    base.mkdir()

    test_the_next_run_removes_only_the_tasks_of_a_run_that_is_gone(SchedulerTasks(), base)
