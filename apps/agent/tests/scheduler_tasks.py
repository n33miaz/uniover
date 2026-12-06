"""Real Task Scheduler entries for tests: always removed, never visible, never fired by a logon.

Names carry the pytest process id, so a later run can tell the leftovers of a killed run from the
tasks of a run that is still alive.
"""

import contextlib
import ctypes
import json
import os
import re
import subprocess
import tempfile
import time
import uuid
from collections.abc import Collection, Iterator
from ctypes import wintypes
from pathlib import Path

PREFIX = "UniOver-teste-"
MAX_AGE_SECONDS = 3600
POWERSHELL = (
    Path(os.environ.get("SystemRoot", r"C:\Windows"))
    / "System32"
    / "WindowsPowerShell"
    / "v1.0"
    / "powershell.exe"
)


def powershell(command: str, task: str | None = None) -> subprocess.CompletedProcess[str]:
    """`task` reaches the command as `$env:UNIOVER_TEST_TASK`: a name is data, never source."""
    return subprocess.run(  # noqa: S603 - system PowerShell running the tests' own commands
        [str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command],
        check=False,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=120,
        creationflags=0x08000000,
        env=None if task is None else os.environ | {"UNIOVER_TEST_TASK": task},
    )


@contextlib.contextmanager
def exclusive_scheduler() -> Iterator[None]:
    """One test process at a time: while another one removes a task, a query by name can fail
    with 0x80070002. Windows frees the mutex of a killed process."""
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateMutexW.restype = wintypes.HANDLE
    kernel32.CreateMutexW.argtypes = (ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR)
    kernel32.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    kernel32.ReleaseMutex.argtypes = (wintypes.HANDLE,)
    kernel32.CloseHandle.argtypes = (wintypes.HANDLE,)
    handle = kernel32.CreateMutexW(None, False, r"Local\UniOverTestScheduler")
    try:
        waited = kernel32.WaitForSingleObject(handle, 600_000)
        assert waited in (0, 0x80), "another test run kept the Task Scheduler for too long"
        try:
            yield
        finally:
            kernel32.ReleaseMutex(handle)
    finally:
        kernel32.CloseHandle(handle)


def remove_task(name: str) -> bool:
    """Unregisters one task by its exact name; True only when the scheduler confirms it is gone."""
    command = (
        "Unregister-ScheduledTask -TaskName $env:UNIOVER_TEST_TASK -Confirm:$false "
        "-ErrorAction SilentlyContinue;"
        "try { "
        "$task=@(Get-ScheduledTask -ErrorAction Stop | "
        "Where-Object { $_.TaskName -eq $env:UNIOVER_TEST_TASK });"
        "if ($task.Count -eq 0) { 'absent' } else { 'present' } "
        "} catch { 'error' }"
    )
    status = ""
    for _ in range(2):
        try:
            result = powershell(command, task=name)
        except OSError, subprocess.TimeoutExpired:
            status = ""
            continue
        status = result.stdout.strip() if result.returncode == 0 else ""
        if status == "absent":
            return True
    if status == "error":
        raise RuntimeError(f"scheduler query failed for task {name!r}")
    return False


class SchedulerTasks:
    """The tasks of one test. A name is recorded before anything can register it."""

    def __init__(self) -> None:
        self.names: list[str] = []

    def name(self, kind: str = "task") -> str:
        name = f"{PREFIX}{os.getpid()}-{kind}-{uuid.uuid4().hex[:12]}"
        self.names.append(name)
        return name

    def register(self, name: str, script: Path) -> subprocess.CompletedProcess[str]:
        """Writes an idle script and registers a task that runs it hidden, only in 2099."""
        assert name in self.names
        script.write_text("' idle\n", encoding="ascii")
        quoted = str(script).replace("'", "''")
        return powershell(
            "$a=New-ScheduledTaskAction -Execute 'wscript.exe' "
            f"-Argument '//B //Nologo \"{quoted}\"';"
            "$t=New-ScheduledTaskTrigger -Once -At '2099-01-01';"
            "Register-ScheduledTask -TaskName $env:UNIOVER_TEST_TASK "
            "-Action $a -Trigger $t -Force | Out-Null",
            task=name,
        )

    def disable(self, name: str) -> None:
        """The product script installs live triggers: switch them off once it has run."""
        powershell("Disable-ScheduledTask -TaskName $env:UNIOVER_TEST_TASK | Out-Null", task=name)

    def remove_all(self) -> list[str]:
        """Tries every name, whatever happens to the others; returns the ones still registered.

        A name whose query kept failing is reported only after all the others were tried."""
        left: list[str] = []
        failed: list[str] = []
        for name in self.names:
            try:
                if not remove_task(name):
                    left.append(name)
            except RuntimeError:
                failed.append(name)
        if failed:
            raise RuntimeError(f"scheduler query failed for tasks {failed!r}")
        return left


def temp_roots() -> list[Path]:
    """Where test scripts live: the system temp folder and the one pytest may be pointed at."""
    roots = [Path(tempfile.gettempdir())]
    if override := os.environ.get("PYTEST_DEBUG_TEMPROOT"):
        roots.append(Path(override))
    return roots


def _inside(script: Path, roots: Collection[Path]) -> bool:
    target = Path(os.path.normpath(script))
    if not target.is_absolute():
        return False
    for root in roots:
        for form in {Path(os.path.normpath(root)), Path(root).resolve()}:
            if target.is_relative_to(form):
                return True
    return False


def _is_stale(
    name: str,
    arguments: str,
    pids: set[int],
    max_age: float,
    roots: Collection[Path] | None = None,
) -> bool:
    """Only a task whose script sits in a test temp folder can ever be taken as a leftover."""
    quoted = re.search(r'"([^"]*)"', arguments)
    if quoted is None or not _inside(Path(quoted[1]), temp_roots() if roots is None else roots):
        return False
    folder = Path(quoted[1]).parent
    if not folder.is_dir():
        return True
    owner = re.match(rf"{PREFIX}(\d+)-", name)
    if owner and int(owner[1]) not in pids:
        return True
    return time.time() - folder.stat().st_mtime > max_age


def sweep_stale_tasks(
    only: Collection[str] | None = None,
    max_age: float = MAX_AGE_SECONDS,
    roots: Collection[Path] | None = None,
) -> list[str]:
    """Removes test tasks that an earlier, interrupted run left behind."""
    with exclusive_scheduler():
        listing = powershell(
            "[Console]::OutputEncoding=[Text.Encoding]::UTF8;"
            "try { "
            f"$t=@(Get-ScheduledTask -TaskName '{PREFIX}*' -ErrorAction Stop | "
            "ForEach-Object { @{name=$_.TaskName; arguments=[string]@($_.Actions)[0].Arguments} });"
            "@{pids=@((Get-Process).Id); tasks=$t} | ConvertTo-Json -Compress -Depth 3 "
            "} catch { @{error=[string]$_.Exception.Message} | ConvertTo-Json -Compress }"
        )
        if listing.returncode != 0:
            raise RuntimeError(f"could not query test scheduled tasks: {listing.stderr.strip()}")
        found = json.loads(listing.stdout)
        if isinstance(found, dict) and found.get("error"):
            raise RuntimeError(f"could not query test scheduled tasks: {found['error']}")
        pids = set(found.get("pids") or [])
        tasks = found.get("tasks") or []
        if isinstance(tasks, dict):
            tasks = [tasks]
        removed: list[str] = []
        failed: list[str] = []
        for task in tasks:
            name = task["name"]
            if (only is None or name in only) and _is_stale(
                name, task["arguments"], pids, max_age, roots
            ):
                try:
                    if remove_task(name):
                        removed.append(name)
                except RuntimeError:
                    failed.append(name)
        if failed:
            raise RuntimeError(f"scheduler query failed for tasks {failed!r}")
        return removed
