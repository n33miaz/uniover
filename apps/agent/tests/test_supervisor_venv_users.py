"""Supervisor `run-agent.ps1`: before a sync, `Stop-VenvUsers` ends only what uses the environment.

The function runs against processes started here, in a test folder. The inventory it sees is limited
to their ids, so no other process of the machine can be selected.
"""

import subprocess
import sys
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import pytest

from .support import kill_tree
from .test_supervisor_guardrails import POWERSHELL, RUNNER, SYSTEM32

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="Windows only")

CREATE_NO_WINDOW = 0x08000000


def quote(value: object) -> str:
    return "'" + str(value).replace("'", "''") + "'"


@contextmanager
def started(
    arguments: list[str], executable: Path | None = None
) -> Iterator[subprocess.Popen[bytes]]:
    """A harmless process that waits on its standard input and is always ended here."""
    process = subprocess.Popen(  # noqa: S603 - system cmd, its copies, or the test venv Python
        arguments,
        executable=executable,
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=CREATE_NO_WINDOW,
    )
    try:
        yield process
    finally:
        if process.poll() is None:
            kill_tree(process)
        process.wait(timeout=30)
        if process.stdin:
            process.stdin.close()


def copy_of_cmd(target: Path) -> Path:
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes((SYSTEM32 / "cmd.exe").read_bytes())
    return target


def stop_venv_users(tmp_path: Path, base: Path, pids: list[int]) -> None:
    source = RUNNER.read_text(encoding="ascii")
    start = source.index("function Get-Tail")
    routines = source[start : source.index("function Get-ProcessTreeItems")]
    wanted = " OR ".join(f"ProcessId = {pid}" for pid in pids)
    script = tmp_path / "stop.ps1"
    script.write_text(
        routines
        + f"""
$ErrorActionPreference = 'Stop'
$base = {quote(base)}
$source = {quote(base / "app")}
$runtime = {quote(base / "runtime")}
function Get-CimInstance {{
    CimCmdlets\\Get-CimInstance Win32_Process -Filter {quote(wanted)} -ErrorAction Stop
    # The supervisor itself, seen as running from the environment: it must never be stopped.
    [pscustomobject]@{{ ProcessId = $PID; ExecutablePath = "$runtime\\venv\\Scripts\\python.exe"
        CommandLine = '' }}
}}
Stop-VenvUsers
exit 0
""",
        encoding="utf-8-sig",
    )
    result = subprocess.run(  # noqa: S603 - system PowerShell running the repository function
        [str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
        capture_output=True,
        check=False,
        timeout=120,
        creationflags=CREATE_NO_WINDOW,
    )
    assert result.returncode == 0, (result.stdout, result.stderr)


def wait_exit(process: subprocess.Popen[bytes]) -> bool:
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        return False
    return True


def test_a_program_that_only_mentions_the_install_survives(tmp_path: Path) -> None:
    base = tmp_path / "UniOver"
    app, venv = base / "app", base / "runtime" / "venv"
    cmd = str(SYSTEM32 / "cmd.exe")
    uv = str(copy_of_cmd(tmp_path / "tools" / "uv.exe"))
    old_python = str(copy_of_cmd(tmp_path / "UniOver" / "runtime" / "venv-old" / "python.exe"))
    with (
        # An editor or a terminal with both texts in its command line.
        started([cmd, "/d", "/q", "uniover-agent", str(app)]) as editor,
        started([cmd, "/d", "/q", str(venv / "Scripts" / "uniover-agent.exe")]) as reader,
        started([uv, "/d", "/q", "--project", f"{app}-copy", "uniover-agent"]) as other_uv,
        started([old_python, "/d", "/q", "uniover-agent", str(app)]) as other_venv,
    ):
        others = [editor, reader, other_uv, other_venv]
        stop_venv_users(tmp_path, base, [process.pid for process in others])
        time.sleep(1)
        assert [process.poll() for process in others] == [None] * len(others)


# Brackets are wildcards for -like: the folder of a user may have them.
@pytest.mark.parametrize("folder", ["plain", "with space [1]"])
def test_every_user_of_the_environment_is_stopped(tmp_path: Path, folder: str) -> None:
    base = tmp_path / folder / "UniOver"
    app, venv = base / "app", base / "runtime" / "venv"
    subprocess.run(  # noqa: S603 - a real venv, whose python.exe redirects to the base Python
        [sys.executable, "-m", "venv", "--without-pip", str(venv)],
        check=True,
        capture_output=True,
        timeout=120,
        creationflags=CREATE_NO_WINDOW,
    )
    entry = str(copy_of_cmd(venv / "Scripts" / "uniover-agent.exe"))
    uv = str(copy_of_cmd(tmp_path / "tools" / "uv.exe"))
    python = str(venv / "Scripts" / "python.exe")
    wait_input = "import sys; sys.stdin.read()"
    with (
        started([entry, "/d", "/q"]) as entry_point,
        started([python, "-c", wait_input]) as venv_python,
        # What the base Python of a venv looks like: another image, the venv only in argv[0].
        started([python, "/d", "/q"], executable=SYSTEM32 / "cmd.exe") as redirected,
        started(
            [uv, "/d", "/q", "run", "--project", str(app), "--no-dev", "uniover-agent", "tray"]
        ) as supervisor_uv,
    ):
        users = [entry_point, venv_python, redirected, supervisor_uv]
        stop_venv_users(tmp_path, base, [process.pid for process in users])
        assert [wait_exit(process) for process in users] == [True] * len(users)
