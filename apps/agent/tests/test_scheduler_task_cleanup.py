"""The tests that use the real Task Scheduler must not leave anything behind or open a window."""

import json
import os
import subprocess
import sys
import uuid
from pathlib import Path

import pytest

from .scheduler_tasks import PREFIX, SchedulerTasks, powershell, sweep_stale_tasks

pytestmark = pytest.mark.skipif(os.name != "nt", reason="precisa do Windows")

AGENT = Path(__file__).parents[1]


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
