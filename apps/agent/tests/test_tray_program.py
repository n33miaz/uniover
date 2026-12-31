"""`tools/uniover.exe`: the program that the startup entry and the Start menu shortcut open.

Windows names a startup entry after its program, so this one says `uniover`. It opens the
`tray-open.vbs` beside it, with no window, and keeps the working folder, which tells a sign-in from
a click.
"""

import hashlib
import os
import subprocess
import time
from pathlib import Path

import pytest

TOOLS = Path(__file__).parents[1] / "tools"
PROGRAM = TOOLS / "uniover.exe"
WINDOWS_GUI = 2

windows_only = pytest.mark.skipif(os.name != "nt", reason="Windows program")


def test_the_package_carries_the_digest_of_the_program() -> None:
    digest = (TOOLS / "uniover.exe.sha256").read_text(encoding="ascii").strip()
    assert hashlib.sha256(PROGRAM.read_bytes()).hexdigest() == digest


def test_the_program_has_no_console_window() -> None:
    data = PROGRAM.read_bytes()
    header = int.from_bytes(data[0x3C:0x40], "little")
    assert data[header : header + 4] == b"PE\0\0"
    subsystem = header + 24 + 68
    assert int.from_bytes(data[subsystem : subsystem + 2], "little") == WINDOWS_GUI


def _install(tmp_path: Path) -> tuple[Path, Path]:
    """A staged version whose launcher only writes down who opened it, one line per start."""
    base, local = tmp_path / "Uni Over", tmp_path / "local"
    tools = base / "app.staging" / ("a" * 40) / "tools"
    tools.mkdir(parents=True)
    (base / "runtime").mkdir()
    (local / "UniOver").mkdir(parents=True)
    for name in ("uniover.exe", "tray-open.vbs"):
        (tools / name).write_bytes((TOOLS / name).read_bytes())
    (local / "UniOver" / "launcher.vbs").write_text(
        'Set s = CreateObject("WScript.Shell")\n'
        'Set f = CreateObject("Scripting.FileSystemObject")\n'
        "here = f.GetParentFolderName(WScript.ScriptFullName)\n"
        'Set o = f.OpenTextFile(here & "\\opened.txt", 8, True)\n'
        'o.WriteLine s.Environment("PROCESS")("UNIOVER_STARTED_BY")\n'
        "o.Close\n",
        encoding="ascii",
    )
    return base, tools / "uniover.exe"


def _run(program: Path, local: Path, folder: Path, *arguments: str) -> int:
    return subprocess.run(  # noqa: S603 - program of the repository in a scratch folder
        [str(program), *arguments],
        cwd=folder,
        env=os.environ | {"LOCALAPPDATA": str(local)},
        check=False,
        timeout=30,
    ).returncode


@windows_only
@pytest.mark.parametrize(("folder", "who"), [("runtime", "startup_entry"), (".", "click")])
def test_the_tray_argument_opens_the_script_beside_it_once(
    tmp_path: Path, folder: str, who: str
) -> None:
    base, program = _install(tmp_path)
    closed = base / "runtime" / "tray-closed"
    closed.write_text("", encoding="ascii")
    local = tmp_path / "local"

    assert _run(program, local, base / folder, "--tray") == 0

    opened = local / "UniOver" / "opened.txt"
    limit = time.monotonic() + 20
    while time.monotonic() < limit and not (opened.exists() and opened.stat().st_size):
        time.sleep(0.1)
    time.sleep(0.5)  # a second start would write one more line
    assert opened.read_text(encoding="ascii").split() == [who]
    assert (base / "runtime" / "tray-start-request").exists()
    assert not closed.exists()


@windows_only
@pytest.mark.parametrize(
    ("arguments", "code"), [(["--check-tray"], 42), ([], 1), (["--other"], 1), (["--tray", "x"], 1)]
)
def test_the_check_and_unknown_arguments_open_nothing(
    tmp_path: Path, arguments: list[str], code: int
) -> None:
    base, program = _install(tmp_path)

    assert _run(program, tmp_path / "local", base, *arguments) == code

    time.sleep(1)
    assert not (tmp_path / "local" / "UniOver" / "opened.txt").exists()
    assert not (base / "runtime" / "tray-start-request").exists()


@windows_only
def test_without_the_script_the_check_fails(tmp_path: Path) -> None:
    base, program = _install(tmp_path)
    (program.parent / "tray-open.vbs").unlink()

    assert _run(program, tmp_path / "local", base, "--check-tray") == 1


def _anchor(tmp_path: Path, code: int) -> Path:
    """The fixed folder: a copy of the program beside a launcher that ends with `code`."""
    anchor = tmp_path / "Jos\u00e9 Uni" / "UniOver"
    anchor.mkdir(parents=True)
    (anchor / "uniover.exe").write_bytes(PROGRAM.read_bytes())
    (anchor / "launcher.ps1").write_text(
        f"[IO.File]::AppendAllText((Join-Path $PSScriptRoot 'opened.txt'), 'x')\nexit {code}\n",
        encoding="ascii",
    )
    return anchor


@windows_only
def test_the_run_argument_stays_up_with_the_launcher_beside_it(tmp_path: Path) -> None:
    anchor = _anchor(tmp_path, 7)

    assert _run(anchor / "uniover.exe", tmp_path, tmp_path, "--run") == 7

    assert (anchor / "opened.txt").read_text(encoding="ascii") == "x"


@windows_only
def test_the_task_check_opens_nothing_and_needs_the_launcher(tmp_path: Path) -> None:
    anchor = _anchor(tmp_path, 0)
    program, report = anchor / "uniover.exe", str(tmp_path / "report.txt")

    assert _run(program, tmp_path, tmp_path, "--check", report) == 0
    assert not (anchor / "opened.txt").exists()

    (anchor / "launcher.ps1").unlink()
    assert _run(program, tmp_path, tmp_path, "--check", report) == 1
    assert _run(program, tmp_path, tmp_path, "--run") == 2
