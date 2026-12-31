"""The name Task Manager shows for the agent's own program: `uniover`, as the shortcut and the task.

`uv` writes `Scripts/uniover-agent.exe` with no description. The real one of this environment is
copied to a scratch environment; its file name, which the supervisor looks for, never changes.
"""

import os
import subprocess
import sys
from pathlib import Path

import pytest

from uniover_agent.adapters import program_name

from .scheduler_tasks import powershell

AGENT = Path(__file__).parents[1]
REAL = Path(sys.prefix) / "Scripts" / "uniover-agent.exe"

pytestmark = pytest.mark.skipif(os.name != "nt" or not REAL.is_file(), reason="Windows program")


@pytest.fixture
def venv(tmp_path: Path) -> Path:
    scripts = tmp_path / "Jos\u00e9" / "venv" / "Scripts"
    scripts.mkdir(parents=True)
    (scripts / "uniover-agent.exe").write_bytes(REAL.read_bytes())
    return scripts.parent


def _description(program: Path) -> str:
    shown = powershell(
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8;"
        f"[Diagnostics.FileVersionInfo]::GetVersionInfo('{program}').FileDescription",
        task="",
    )
    return shown.stdout.strip()


def test_the_agent_program_shows_the_product_name_and_still_runs(venv: Path) -> None:
    program = venv / "Scripts" / "uniover-agent.exe"
    assert _description(program) == ""

    assert program_name.name_agent_program(venv, AGENT)

    assert _description(program) == "uniover"
    assert os.listdir(program.parent) == ["uniover-agent.exe"]
    done = subprocess.run(  # noqa: S603 - program of this environment in a scratch folder
        [str(program), "--help"], check=False, capture_output=True, timeout=60
    )
    assert done.returncode == 0
    named = program.read_bytes()
    assert program_name.name_agent_program(venv, AGENT)
    assert program.read_bytes() == named


@pytest.mark.parametrize("problem", ["does not run", "in use", "not a program", "no package"])
def test_a_program_that_cannot_be_named_stays_as_it_was(
    venv: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, problem: str
) -> None:
    program = venv / "Scripts" / "uniover-agent.exe"
    app = AGENT
    if problem == "does not run":
        monkeypatch.setattr(program_name, "_runs", lambda _program: False)
    elif problem == "in use":

        def refuse(_source: Path, _target: Path) -> None:
            raise PermissionError("in use")

        monkeypatch.setattr(program_name, "replace_file", refuse)
    elif problem == "not a program":
        program.write_bytes(b"not a program")
    else:
        app = tmp_path
    before = program.read_bytes()

    assert not program_name.name_agent_program(venv, app)

    assert program.read_bytes() == before
    assert os.listdir(program.parent) == ["uniover-agent.exe"]
