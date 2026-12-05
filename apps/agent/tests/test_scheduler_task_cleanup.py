"""The tests that use the real Task Scheduler must not leave anything behind or open a window."""

import json
import os
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path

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

    def answer(_command: str) -> subprocess.CompletedProcess[str]:
        nonlocal calls
        calls += 1
        return next(answers)

    monkeypatch.setattr("tests.scheduler_tasks.powershell", answer)

    assert remove_task("UniOver-teste-error") is False
    assert calls == 2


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

    assert _is_stale(orphan, f'//B "{script}"', set(), max_age=3600) is True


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
        "test_update_path.py::test_the_real_launcher_swap_works_in_task_scheduler_and_rolls_back_on_failure",
        "test_update_path.py::test_task_rename_keeps_the_old_task_until_the_new_one_is_verified",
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

    removed = sweep_stale_tasks(only=[alive, orphan, homeless])
    assert sorted(removed) == sorted([orphan, homeless])
    assert sweep_stale_tasks(only=[aged]) == []
    assert sweep_stale_tasks(only=[aged], max_age=0) == [aged]
    left = powershell(f"(Get-ScheduledTask -TaskName '{alive}').TaskName")
    assert left.stdout.strip() == alive
