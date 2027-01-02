# ruff: noqa: E501 - PowerShell scripts as text
"""Setup shared by the `test_program_install_*` files."""

import os
import subprocess
from pathlib import Path

import pytest

from uniover_agent.adapters.self_care_checks import TaskState, query_task

from .test_installer_swap import INSTALLER, run


def working_program(folder: Path) -> None:
    """A real `uniover.exe` that answers `--check` with success, from the compiler of Windows."""
    compiler = Path(os.environ["SystemRoot"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    source = folder / "program.cs"
    source.write_text("class P { static int Main() { return 0; } }", encoding="ascii")
    subprocess.run(  # noqa: S603 - compiler that ships with Windows, on the test's own source
        [str(compiler), "/nologo", f"/out:{folder / 'uniover.exe'}", str(source)],
        check=True,
        capture_output=True,
        timeout=120,
    )


def register_from_script(tmp_path: Path, name: str, anchor: Path) -> TaskState:
    """`Register-AgentTask` of the script, against the fake scheduler."""
    body = (
        f"$taskName = '{name}'; $previousTaskName = $taskName; $anchor = $env:UNIOVER_TEST_ANCHOR\n"
        "$program = Join-Path $anchor 'uniover.exe'\n"
        "$launcher = Join-Path $anchor 'launcher.ps1'; $launcherVbs = Join-Path $anchor 'launcher.vbs'\n"
        "Register-AgentTask"
    )
    with pytest.MonkeyPatch.context() as patch:
        # Through the environment: the rehearsal script is ASCII and the folder may have accents.
        patch.setenv("UNIOVER_TEST_ANCHOR", str(anchor))
        done = run(tmp_path, body, b"", "Register-AgentTask", "Test-AgentProgram")
    assert done.returncode == 0, done.stderr
    state = query_task(name, anchor)
    assert state is not None
    return state


@pytest.fixture
def anchor(tmp_path: Path) -> Path:
    folder = tmp_path / "José" / "UniOver"
    folder.mkdir(parents=True)
    (folder / "launcher.ps1").write_text("# l\n", encoding="ascii")
    (folder / "launcher.vbs").write_text("' v\n", encoding="ascii")
    return folder


def packaged_program(app: Path, *, damaged: bool = False) -> bytes:
    """The program that every version carries, in the `tools` folder of `app`."""
    tools = app / "tools"
    tools.mkdir(parents=True, exist_ok=True)
    data = INSTALLER.with_name("uniover.exe").read_bytes()
    (tools / "uniover.exe").write_bytes(data + (b"x" if damaged else b""))
    digest = INSTALLER.with_name("uniover.exe.sha256").read_bytes()
    (tools / "uniover.exe.sha256").write_bytes(digest)
    return data
