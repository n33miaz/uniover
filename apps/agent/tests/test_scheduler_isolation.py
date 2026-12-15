"""No test may reach the real Task Scheduler: PowerShell sees a fake one, `schtasks` is refused."""

import os
import subprocess
from pathlib import Path

import pytest

from .scheduler_tasks import FAKE_DIR_VARIABLE, FAKE_MODULES, POWERSHELL, powershell

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


def test_powershell_resolves_the_scheduler_cmdlets_to_the_fake_module() -> None:
    shown = powershell(
        "(Get-Command Get-ScheduledTask).Module.Path;"
        "(Get-Command Register-ScheduledTask).Module.Path"
    )

    paths = shown.stdout.splitlines()
    assert len(paths) == 2, shown.stderr
    for path in paths:
        assert Path(path).is_relative_to(FAKE_MODULES)


def test_a_task_registered_in_one_process_is_seen_by_the_next_and_never_by_the_machine(
    fake_task_scheduler: Path,
) -> None:
    name = "UniOver-teste-isolation-check"
    registered = powershell(
        "$a=New-ScheduledTaskAction -Execute 'wscript.exe' -Argument 'x';"
        "$t=New-ScheduledTaskTrigger -Once -At '2099-01-01';"
        f"Register-ScheduledTask -TaskName '{name}' -Action $a -Trigger $t -Force | Out-Null"
    )
    assert registered.returncode == 0, registered.stderr

    seen = powershell(f"(Get-ScheduledTask -TaskName '{name}').TaskName")

    assert seen.stdout.strip() == name
    assert list(fake_task_scheduler.glob("*.xml")), "the task was not kept in the fake scheduler"


@pytest.mark.parametrize(
    "environment",
    [
        pytest.param({"SystemRoot": os.environ.get("SystemRoot", "")}, id="no-shadow-at-all"),
        pytest.param(
            {"SystemRoot": os.environ.get("SystemRoot", ""), "PSModulePath": str(FAKE_MODULES)},
            id="shadow-without-state-folder",
        ),
    ],
)
def test_a_powershell_that_would_see_the_real_scheduler_fails_the_test(
    environment: dict[str, str],
) -> None:
    with pytest.raises(AssertionError, match="real Task Scheduler"):
        subprocess.run(  # noqa: S603 - the guard must refuse it before anything starts
            [str(POWERSHELL), "-NoProfile", "-Command", "Get-ScheduledTask"],
            env=environment,
            check=False,
            capture_output=True,
        )


def test_schtasks_is_refused() -> None:
    with pytest.raises(AssertionError, match="real Task Scheduler"):
        subprocess.run(
            ["schtasks.exe", "/Query"],  # noqa: S607 - refused before anything starts
            check=False,
            capture_output=True,
        )


def test_the_state_folder_is_private_to_the_test(fake_task_scheduler: Path) -> None:
    assert os.environ[FAKE_DIR_VARIABLE] == str(fake_task_scheduler)
    assert not list(fake_task_scheduler.glob("*.xml"))
