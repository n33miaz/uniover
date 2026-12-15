# ruff: noqa: E501 - PowerShell scripts as text
"""Installation made by `UniOver-Instalador.exe`: local package, no browser and `uniover.exe` in the task.

The functions come from `install-windows.ps1` itself and run in Windows PowerShell 5.1 on temporary
folders; the Task Scheduler is the fake one of `scheduler_tasks`. Nothing is installed.
"""

import asyncio
import os
import re
import subprocess
from pathlib import Path

import pytest

from uniover_agent.adapters import installation
from uniover_agent.adapters.self_care_checks import TaskState, query_task, startup_task_check

from .scheduler_tasks import SchedulerTasks
from .test_installer_swap import (
    GOOD,
    INSTALLER,
    POWERSHELL,
    SHA,
    installed,
    package,
    run,
    untouched,
)
from .test_uninstall_windows import UNINSTALL, Pc

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")

SETUP = Path(__file__).parents[2] / "windows-installer" / "Setup.cs"
OFFLINE = (
    "function Invoke-RestMethod { throw 'network used' }\n"
    "function Invoke-WebRequest { throw 'network used' }\n"
    "$Package = $env:UNIOVER_TEST_ZIP\n"
)


def local_package(commit: str) -> str:
    return f"{OFFLINE}$Commit = '{commit}'\nGet-AgentSource $source"


# ---- install-windows.ps1: -Package, -Commit and -NoBrowser ---------------------------------------


def test_the_script_declares_every_option_the_program_passes() -> None:
    line = SETUP.read_text(encoding="utf-8")
    line = line[line.index("string InstallArguments(") : line.index("void PlaceExecutable(")]
    passed = set(re.findall(r'" -([A-Z][A-Za-z]+)', line)) - {"NoProfile"}
    script = INSTALLER.read_text(encoding="utf-8")
    declared = set(re.findall(r"\$(\w+)", script[: script.index("$ErrorActionPreference")]))
    assert passed >= {"Package", "Commit", "NoBrowser", "Ref", "SecureDesktop", "InstallDir"}
    assert passed <= declared


def test_a_local_package_is_installed_without_the_network(tmp_path: Path) -> None:
    app = installed(tmp_path)
    done = run(tmp_path, local_package(SHA), package(GOOD))
    assert done.returncode == 0, done.stderr
    assert (app / ".version").read_text(encoding="ascii").strip() == SHA
    assert (app.parent / "app.previous" / "marca.txt").is_file()
    assert (tmp_path / "pacote.zip").is_file()


@pytest.mark.parametrize("commit", ["d" * 40, "", "main"])
def test_a_local_package_of_another_commit_is_refused(tmp_path: Path, commit: str) -> None:
    app = installed(tmp_path)
    done = run(tmp_path, local_package(commit), package(GOOD))
    assert done.returncode != 0
    assert "network used" not in done.stderr
    untouched(app)


@pytest.mark.parametrize(("no_browser", "opened"), [("$true", ""), ("$false", "opened")])
def test_no_browser_keeps_the_page_closed(tmp_path: Path, no_browser: str, opened: str) -> None:
    body = (
        "function Start-Process { param($FilePath) Write-Output 'opened' }\n"
        f"$pageFile = 'page.html'\n$NoBrowser = {no_browser}\nOpen-Page"
    )
    done = run(tmp_path, body, b"", "Open-Page")
    assert done.returncode == 0, done.stderr
    assert done.stdout.strip() == opened


# ---- the startup task ----------------------------------------------------------------------------


def register_from_script(tmp_path: Path, name: str, anchor: Path) -> TaskState:
    """`Register-AgentTask` of the script, against the fake scheduler."""
    quoted = str(anchor).replace("'", "''")
    body = (
        f"$taskName = '{name}'; $previousTaskName = $taskName; $anchor = '{quoted}'\n"
        "$program = Join-Path $anchor 'uniover.exe'\n"
        "$launcher = Join-Path $anchor 'launcher.ps1'; $launcherVbs = Join-Path $anchor 'launcher.vbs'\n"
        "Register-AgentTask"
    )
    done = run(tmp_path, body, b"", "Register-AgentTask")
    assert done.returncode == 0, done.stderr
    state = query_task(name)
    assert state is not None
    return state


@pytest.fixture
def anchor(tmp_path: Path) -> Path:
    folder = tmp_path / "José" / "UniOver"
    folder.mkdir(parents=True)
    (folder / "launcher.ps1").write_text("# l\n", encoding="ascii")
    (folder / "launcher.vbs").write_text("' v\n", encoding="ascii")
    return folder


def test_the_script_and_the_agent_agree_on_a_task_that_opens_the_program(
    tmp_path: Path, anchor: Path, scheduler_tasks: SchedulerTasks
) -> None:
    # The rehearsal script is written in ASCII, so this folder has no accent.
    folder = anchor.rename(tmp_path / "UniOver-local")
    (folder / "uniover.exe").write_bytes(b"MZ")
    name = scheduler_tasks.name()
    state = register_from_script(tmp_path, name, folder)
    assert (state.execute, state.arguments) == (str(folder / "uniover.exe"), "--run")
    result = asyncio.run(startup_task_check(tmp_path / "dados", folder, name=name).run())
    assert result.ok, result.detail


def test_an_install_without_the_program_keeps_the_script_host_task(
    tmp_path: Path, scheduler_tasks: SchedulerTasks
) -> None:
    folder = tmp_path / "UniOver-local"
    folder.mkdir()
    (folder / "launcher.vbs").write_text("' v\n", encoding="ascii")
    state = register_from_script(tmp_path, scheduler_tasks.name(), folder)
    assert state.execute.lower().endswith("wscript.exe")
    assert state.arguments == f'//B //Nologo "{folder / "launcher.vbs"}"'


@pytest.mark.parametrize("runs", [True, False])
def test_the_agent_points_the_task_at_the_program_only_when_it_runs(
    anchor: Path,
    scheduler_tasks: SchedulerTasks,
    monkeypatch: pytest.MonkeyPatch,
    runs: bool,
) -> None:
    (anchor / "uniover.exe").write_bytes(b"MZ")
    monkeypatch.setattr(installation, "_program_works", lambda _anchor, _root: runs)
    monkeypatch.setattr(installation, "_windows_script_host_works", lambda _root: not runs)
    name = scheduler_tasks.name()
    assert installation._register_launcher_task(anchor, name=name)
    state = query_task(name)
    assert state is not None and state.triggers == 2
    if runs:
        assert (state.execute, state.arguments) == (str(anchor / "uniover.exe"), "--run")
    else:
        assert state.execute.lower().endswith("wscript.exe")


def test_a_file_that_is_not_a_program_is_not_trusted(tmp_path: Path, anchor: Path) -> None:
    assert not installation._program_works(anchor, tmp_path)
    (anchor / "uniover.exe").write_bytes(b"not a program")
    assert not installation._program_works(anchor, tmp_path)
    assert not (tmp_path / "runtime" / "program-probe.txt").exists()


async def test_the_task_of_a_program_that_is_gone_or_elsewhere_is_repaired(
    tmp_path: Path, anchor: Path
) -> None:
    async def detail(execute: str, arguments: str = "--run") -> tuple[bool, str]:
        state = TaskState(True, True, execute, arguments, 2)
        check = startup_task_check(tmp_path, anchor, name="teste", query=lambda _name: state)
        result = await check.run()
        return result.ok, result.detail

    program = anchor / "uniover.exe"
    ok, text = await detail(str(program))
    assert not ok and "não aponta" in text
    program.write_bytes(b"MZ")
    assert (await detail(str(program).upper()))[0]
    assert not (await detail(str(program), ""))[0]
    assert not (await detail(str(tmp_path / "uniover.exe")))[0]


# ---- uninstall -----------------------------------------------------------------------------------

PROGRAM_FILES = ("uniover.exe", "uniover.exe.old", "uniover.exe.new")


@pytest.mark.parametrize("force", [False, True])
def test_the_uninstaller_removes_the_program_and_follows_the_rule_for_the_data(
    tmp_path: Path, force: bool
) -> None:
    pc = Pc(tmp_path)
    for name in PROGRAM_FILES:
        (pc.base / name).write_bytes(b"MZ")
    done = pc.run(force=force)
    assert done.returncode == 0, done.stdout + done.stderr
    assert not any((pc.base / name).exists() for name in PROGRAM_FILES)
    assert (pc.base / "config" / "agent.toml").exists() is not force


def stopped(tmp_path: Path, script: Path, body: str, function: str) -> set[str]:
    """The processes `function` would stop, out of a made-up list."""
    wrapper = tmp_path / "stop.ps1"
    wrapper.write_text(
        r"""
$ErrorActionPreference = 'Stop'
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:UNIOVER_TEST_SCRIPT, [ref]$null, [ref]$null)
$found = $ast.Find({ param($node) ($node -is [System.Management.Automation.Language.FunctionDefinitionAst]) -and ($node.Name -eq $env:UNIOVER_TEST_FUNCTION) }, $true)
Invoke-Expression $found.Extent.Text
function Get-CimInstance {
    [pscustomobject]@{ ProcessId = 900001; CommandLine = '"C:\a\UniOver\uniover.exe" --run' }
    [pscustomobject]@{ ProcessId = 900002; CommandLine = '"C:\a\UniOver\uniover.exe"' }
    [pscustomobject]@{ ProcessId = 900003; CommandLine = 'powershell.exe -File "C:\a\UniOver\launcher.ps1"' }
    [pscustomobject]@{ ProcessId = 900004; CommandLine = '"C:\other\uniover.exe" --run' }
}
function Stop-ScheduledTask { }
function Start-Sleep { }
function Wait-Process { }
function Stop-Process { param($Id, [switch]$Force) Write-Output ([string]$Id) }
"""
        + body,
        encoding="ascii",
    )
    done = subprocess.run(  # noqa: S603 - system PowerShell running the test's own script
        [str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(wrapper)],
        check=False,
        capture_output=True,
        text=True,
        timeout=120,
        env=os.environ | {"UNIOVER_TEST_SCRIPT": str(script), "UNIOVER_TEST_FUNCTION": function},
    )
    assert done.returncode == 0, done.stderr
    return set(done.stdout.split())


def test_the_uninstaller_stops_the_program_of_this_install_only(tmp_path: Path) -> None:
    call = r"Stop-InstalledProcesses 'C:\a\UniOver'"
    assert stopped(tmp_path, UNINSTALL, call, "Stop-InstalledProcesses") == {
        "900001",
        "900002",
        "900003",
    }


@pytest.mark.parametrize(
    ("options", "expected"),
    [
        # An install by the program, data in another folder: the window (no --run) stays open.
        ("$Package = 'agent.zip'", {"900001", "900003"}),
        ("$Uninstall = $true", {"900001", "900003"}),
        ("", set()),
    ],
)
def test_the_install_script_stops_the_program_and_never_its_window(
    tmp_path: Path, options: str, expected: set[str]
) -> None:
    body = rf"""
$base = 'D:\data'; $anchor = 'C:\a\UniOver'; $program = 'C:\a\UniOver\uniover.exe'
$taskName = 'x'; $previousTaskName = 'x'
{options}
Stop-Agent
"""
    assert stopped(tmp_path, INSTALLER, body, "Stop-Agent") == expected
