# ruff: noqa: E501 - PowerShell scripts as text
"""Installation made by the downloaded installer: local package, no browser, installed program in the task.

The functions come from `install-windows.ps1` itself and run in Windows PowerShell 5.1 on temporary
folders; the Task Scheduler is the fake one of `scheduler_tasks`. Nothing is installed.
"""

import asyncio
import hashlib
import os
import re
import subprocess
import time
from pathlib import Path

import pytest

from uniover_agent.adapters import installation, self_care_checks
from uniover_agent.adapters.self_care_checks import TaskState, query_task, startup_task_check

from .scheduler_tasks import SchedulerTasks, powershell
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

LAUNCHER = INSTALLER.with_name("launcher.ps1")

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
    passed = set(re.findall(r'" -([A-Z][A-Za-z0-9]+)', line)) - {"NoProfile"}
    script = INSTALLER.read_text(encoding="utf-8")
    declared = set(re.findall(r"\$(\w+)", script[: script.index("$ErrorActionPreference")]))
    assert passed >= {"Package", "Commit", "NoBrowser", "Ref", "SecureDesktop", "InstallDir"}
    assert "PackageSha256" in passed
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


def test_a_package_other_than_the_one_in_the_program_is_refused(tmp_path: Path) -> None:
    app = installed(tmp_path)
    good = package(GOOD)
    other = package({**GOOD, "apps/agent/src/uniover_agent/main.py": b"print('outro')\n"})
    expected = f"$PackageSha256 = '{hashlib.sha256(good).hexdigest()}'\n"
    done = run(tmp_path, expected + local_package(SHA), other)
    assert done.returncode != 0
    assert "mudaram durante a instalacao" in done.stderr
    untouched(app)


def test_the_package_is_read_once(tmp_path: Path) -> None:
    app = installed(tmp_path)
    good = package(GOOD)
    body = (
        f"$PackageSha256 = '{hashlib.sha256(good).hexdigest()}'\n{OFFLINE}$Commit = '{SHA}'\n"
        "Get-PackageBytes | Out-Null\n"
        "[System.IO.File]::WriteAllText($Package, 'outro')\n"
        "Get-AgentSource $source"
    )
    done = run(tmp_path, body, good)
    assert done.returncode == 0, done.stderr
    assert (app / "src/uniover_agent/main.py").read_bytes() == b"print('novo')\n"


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


def test_the_script_and_the_agent_agree_on_a_task_that_opens_the_program(
    tmp_path: Path, anchor: Path, scheduler_tasks: SchedulerTasks
) -> None:
    working_program(anchor)
    name = scheduler_tasks.name()
    state = register_from_script(tmp_path, name, anchor)
    assert (state.execute, state.arguments) == (str(anchor / "uniover.exe"), "--run")
    result = asyncio.run(startup_task_check(tmp_path / "dados", anchor, name=name).run())
    assert result.ok, result.detail
    assert not list(anchor.glob("*probe*"))


def test_the_script_keeps_the_script_host_when_the_program_does_not_run(
    tmp_path: Path, anchor: Path, scheduler_tasks: SchedulerTasks
) -> None:
    (anchor / "uniover.exe").write_bytes(b"not a program")
    state = register_from_script(tmp_path, scheduler_tasks.name(), anchor)
    assert state.execute.lower().endswith("wscript.exe")
    assert state.arguments == f'//B //Nologo "{anchor / "launcher.vbs"}"'


@pytest.mark.parametrize("renamed", [False, True])
def test_a_failed_reinstall_puts_back_the_task_that_worked(
    tmp_path: Path, anchor: Path, scheduler_tasks: SchedulerTasks, renamed: bool
) -> None:
    # The working agent starts through PowerShell; the new action (the Script Host here) is
    # registered and then the start fails. The recovery must start the task as it was before.
    app = installed(tmp_path)
    (anchor / "uniover.exe").write_bytes(b"not a program")
    name = scheduler_tasks.name()
    previous = scheduler_tasks.name("previous") if renamed else name
    body = (
        f"$taskName = '{name}'; $previousTaskName = '{previous}'; $anchor = $env:UNIOVER_TEST_ANCHOR\n"
        "$program = Join-Path $anchor 'uniover.exe'\n"
        "$launcher = Join-Path $anchor 'launcher.ps1'; $launcherVbs = Join-Path $anchor 'launcher.vbs'\n"
        "$old = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -WindowStyle Hidden -File \"' + $launcher + '\"')\n"
        "Register-ScheduledTask -TaskName $previousTaskName -Action $old -Trigger (New-ScheduledTaskTrigger -AtLogOn) -Force | Out-Null\n"
        "$script:started = @()\n"
        "function Start-ScheduledTask { param($TaskName, $ErrorAction) $script:started += $TaskName }\n"
        "Register-AgentTask\n"
        "if ((Get-ScheduledTask -TaskName $taskName).Actions[0].Execute -notlike '*wscript.exe') { throw 'not replaced' }\n"
        "Restore-RunningAgent\n"
        "$script:started\n"
    )
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("UNIOVER_TEST_ANCHOR", str(anchor))
        done = run(
            tmp_path,
            body,
            b"",
            "Register-AgentTask",
            "Test-AgentProgram",
            "Restore-RunningAgent",
            app=app,
        )
    assert done.returncode == 0, done.stderr
    assert [line.strip() for line in done.stdout.splitlines() if line.strip()] == [previous]
    state = query_task(previous, anchor)
    assert state is not None
    assert (state.execute, state.arguments) == (
        "powershell.exe",
        f'-NoProfile -WindowStyle Hidden -File "{anchor / "launcher.ps1"}"',
    )
    if renamed:
        assert query_task(name, anchor) == TaskState(False)


def test_the_name_of_another_program_is_not_taken(
    tmp_path: Path, anchor: Path, scheduler_tasks: SchedulerTasks
) -> None:
    name = scheduler_tasks.name()
    body = (
        f"$taskName = '{name}'; $previousTaskName = $taskName; $anchor = $env:UNIOVER_TEST_ANCHOR\n"
        "$program = Join-Path $anchor 'uniover.exe'\n"
        "$launcher = Join-Path $anchor 'launcher.ps1'; $launcherVbs = Join-Path $anchor 'launcher.vbs'\n"
        "$other = New-ScheduledTaskAction -Execute 'other.exe' -Argument '/x'\n"
        "Register-ScheduledTask -TaskName $taskName -Action $other -Trigger (New-ScheduledTaskTrigger -AtLogOn) | Out-Null\n"
        "Register-AgentTask"
    )
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("UNIOVER_TEST_ANCHOR", str(anchor))
        done = run(tmp_path, body, b"", "Register-AgentTask", "Test-AgentProgram")
    assert done.returncode != 0
    assert "Outro programa ja usa o nome" in done.stderr.replace("\n", "")
    kept = powershell(
        "$a=(Get-ScheduledTask -TaskName $env:UNIOVER_TEST_TASK).Actions[0];"
        "$a.Execute+' '+$a.Arguments",
        task=name,
    )
    assert kept.stdout.strip() == "other.exe /x"
    assert query_task(name, anchor) == TaskState(False)


@pytest.mark.parametrize("works", [True, False])
def test_the_program_probe_never_removes_a_file_it_did_not_write(
    tmp_path: Path, anchor: Path, works: bool
) -> None:
    if works:
        working_program(anchor)
    else:
        (anchor / "uniover.exe").write_bytes(b"not a program")
    kept = anchor / "program-probe.txt"
    kept.write_text("already here", encoding="ascii")
    before = set(anchor.iterdir())
    body = "$anchor = $env:UNIOVER_TEST_ANCHOR; $program = Join-Path $anchor 'uniover.exe'\nTest-AgentProgram"
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("UNIOVER_TEST_ANCHOR", str(anchor))
        done = run(tmp_path, body, b"", "Test-AgentProgram")
    assert done.returncode == 0, done.stderr
    assert done.stdout.strip() == str(works)
    assert kept.read_text(encoding="ascii") == "already here"
    assert set(anchor.iterdir()) == before


def test_the_agent_probe_never_removes_a_file_it_did_not_write(
    tmp_path: Path, anchor: Path
) -> None:
    (anchor / "uniover.exe").write_bytes(b"not a program")
    kept = tmp_path / "runtime" / "program-probe.txt"
    kept.parent.mkdir()
    kept.write_text("already here", encoding="ascii")
    assert not installation._program_works(anchor, tmp_path)
    assert kept.read_text(encoding="ascii") == "already here"
    assert list(kept.parent.iterdir()) == [kept]


START_FUNCTIONS = ("Start-AgentTask", "Assert-AgentStarted")


def start_task(tmp_path: Path, reads: list[tuple[str, int, int]]) -> tuple[bool, str]:
    """Starts the task; each read is (state, last result, last run). The first is before it."""
    listed = ", ".join(f"@('{state}', {result}, {ran})" for state, result, ran in reads)
    body = f"""
$script:reads = @({listed}); $script:at = 0; $script:started = $false
function Start-ScheduledTask {{ param($TaskName) $script:started = $true; $script:at = 1 }}
function Get-ScheduledTask {{ param($TaskName, $ErrorAction)
    [pscustomobject]@{{ State = $script:reads[$script:at][0] }} }}
function Get-ScheduledTaskInfo {{ param($TaskName, $ErrorAction)
    $read = $script:reads[$script:at]
    $ran = if ($read[2]) {{ (Get-Date '2026-01-01').AddMinutes($read[2]) }} else {{ $null }}
    [pscustomobject]@{{ LastTaskResult = [uint32]$read[1]; LastRunTime = $ran }} }}
function Start-Sleep {{ $script:at = [Math]::Min($script:at + 1, $script:reads.Count - 1) }}
$taskName = 'x'
Start-AgentTask
if (-not $script:started) {{ throw 'not started' }}
"""
    done = run(tmp_path, body, b"", *START_FUNCTIONS)
    return done.returncode == 0, done.stderr


@pytest.mark.parametrize(
    ("reads", "starts"),
    [
        ([("Ready", 267011, 0), ("Running", 267009, 1)], True),
        (
            [("Ready", 267011, 0), ("Ready", 267011, 0), ("Queued", 267045, 0), ("Running", 0, 1)],
            True,
        ),
        ([("Ready", 267011, 0), ("Ready", 0, 1)], True),
        ([("Ready", 267011, 0), ("Ready", 2147942593, 1)], False),
        ([("Ready", 267011, 0), ("Ready", 267011, 0)], False),
    ],
)
def test_ready_is_only_said_when_the_task_really_started(
    tmp_path: Path, reads: list[tuple[str, int, int]], starts: bool
) -> None:
    started, error = start_task(tmp_path, reads)
    assert started is starts, error


@pytest.mark.parametrize(
    ("reads", "starts"),
    [
        # The run before this one ended well, but the new action does not open.
        ([("Ready", 0, 1), ("Ready", 0, 1), ("Ready", 2147942593, 2)], False),
        ([("Ready", 0, 1), ("Ready", 0, 1)], False),
        # The run before this one failed (or was stopped), and this one opens.
        ([("Ready", 267014, 1), ("Ready", 267014, 1), ("Running", 267009, 2)], True),
        ([("Ready", 2147942593, 1), ("Ready", 2147942593, 1), ("Ready", 0, 2)], True),
        # The clock went back between the two runs.
        ([("Ready", 2147942593, 5), ("Ready", 0, 2)], True),
    ],
)
def test_the_result_of_an_earlier_run_does_not_decide_the_start(
    tmp_path: Path, reads: list[tuple[str, int, int]], starts: bool
) -> None:
    started, error = start_task(tmp_path, reads)
    assert started is starts, error


def test_both_install_modes_check_the_start_before_saying_ready() -> None:
    script = INSTALLER.read_text(encoding="utf-8")
    registered = script.count("    Register-AgentTask\n")
    assert len(re.findall(r"^    Start-AgentTask$", script, re.MULTILINE)) == registered == 2


def test_an_install_without_the_program_keeps_the_script_host_task(
    tmp_path: Path, scheduler_tasks: SchedulerTasks
) -> None:
    folder = tmp_path / "Jo\u00e3o" / "UniOver-local"
    folder.mkdir(parents=True)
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


@pytest.mark.parametrize("missing", ["host", "launcher"])
@pytest.mark.parametrize("runs", [True, False])
def test_a_missing_task_needs_the_script_host_only_without_the_program(
    anchor: Path,
    scheduler_tasks: SchedulerTasks,
    monkeypatch: pytest.MonkeyPatch,
    missing: str,
    runs: bool,
) -> None:
    monkeypatch.setattr(installation, "_program_works", lambda _anchor, _root: runs)
    if missing == "host":
        monkeypatch.setattr(installation, "_wscript", lambda: str(anchor / "wscript.exe"))
    else:
        monkeypatch.setattr(installation, "_write_launcher_vbs", lambda _root, _log: False)
    name = scheduler_tasks.name()
    assert installation._register_launcher_task(anchor, name=name) is runs
    state = query_task(name)
    assert state is not None and state.present is runs
    if runs:
        assert (state.execute, state.arguments) == (str(anchor / "uniover.exe"), "--run")


def packaged_program(app: Path, *, damaged: bool = False) -> bytes:
    """The program that every version carries, in the `tools` folder of `app`."""
    tools = app / "tools"
    tools.mkdir(parents=True, exist_ok=True)
    data = INSTALLER.with_name("uniover.exe").read_bytes()
    (tools / "uniover.exe").write_bytes(data + (b"x" if damaged else b""))
    digest = INSTALLER.with_name("uniover.exe.sha256").read_bytes()
    (tools / "uniover.exe.sha256").write_bytes(digest)
    return data


@pytest.mark.parametrize("damaged", [False, True])
def test_an_updated_old_install_stops_opening_the_script_host(
    tmp_path: Path, anchor: Path, scheduler_tasks: SchedulerTasks, damaged: bool
) -> None:
    # The task of an install made without the downloaded installer: the Script Host.
    name = scheduler_tasks.name()
    assert register_from_script(tmp_path, name, anchor).execute.lower().endswith("wscript.exe")
    data = packaged_program(anchor / "app", damaged=damaged)

    assert installation._register_launcher_task(anchor, name=name)

    state = query_task(name, anchor)
    assert state is not None
    if damaged:
        assert state.execute.lower().endswith("wscript.exe")
        assert not (anchor / "uniover.exe").exists()
        assert (anchor / "runtime" / "launcher-task.fallback").is_file()
    else:
        assert (state.execute, state.arguments) == (str(anchor / "uniover.exe"), "--run")
        assert (anchor / "uniover.exe").read_bytes() == data
        assert not (anchor / "runtime" / "launcher-task.fallback").exists()
    assert not (anchor / "uniover.exe.new").exists()


@pytest.mark.parametrize("damaged", [False, True])
def test_a_new_install_from_the_script_opens_the_packaged_program(
    tmp_path: Path, anchor: Path, scheduler_tasks: SchedulerTasks, damaged: bool
) -> None:
    app = tmp_path / "source"
    packaged_program(app, damaged=damaged)
    for script in ("run-agent.ps1", "launcher.ps1", "launcher.vbs"):
        (app / "tools" / script).write_bytes(INSTALLER.with_name(script).read_bytes())
    name = scheduler_tasks.name()
    body = (
        f"$taskName = '{name}'; $previousTaskName = $taskName; $anchor = $env:UNIOVER_TEST_ANCHOR\n"
        "$program = Join-Path $anchor 'uniover.exe'; $fallback = Join-Path $anchor 'fallback.ps1'\n"
        "$launcher = Join-Path $anchor 'launcher.ps1'; $launcherVbs = Join-Path $anchor 'launcher.vbs'\n"
        "$source = $env:UNIOVER_TEST_SOURCE\nWrite-AgentLauncher\nRegister-AgentTask"
    )
    names = ("Write-AgentLauncher", "Install-AgentProgram", "Register-AgentTask")
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("UNIOVER_TEST_ANCHOR", str(anchor))
        patch.setenv("UNIOVER_TEST_SOURCE", str(app))
        done = run(tmp_path, body, b"", *names, "Test-AgentProgram")
    assert done.returncode == 0, done.stderr
    state = query_task(name, anchor)
    assert state is not None
    if damaged:
        assert state.execute.lower().endswith("wscript.exe")
    else:
        assert (state.execute, state.arguments) == (str(anchor / "uniover.exe"), "--run")


def test_the_program_of_the_downloaded_installer_is_kept(tmp_path: Path, anchor: Path) -> None:
    packaged_program(anchor / "app")
    (anchor / "uniover.exe").write_bytes(b"installer")
    installation._place_program(anchor, anchor)
    assert (anchor / "uniover.exe").read_bytes() == b"installer"


def test_the_script_host_is_left_once_the_program_runs_again(
    anchor: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runtime = anchor / "runtime"
    runtime.mkdir()
    marker = f"{installation.LAUNCHER_TASK_VERSION}|{installation.TASK_NAME}"
    (runtime / "launcher-task").write_text(marker, encoding="utf-8")
    fallback = runtime / "launcher-task.fallback"
    fallback.write_text("", encoding="ascii")
    works, calls = [False], []
    monkeypatch.setattr(installation, "_program_works", lambda _anchor, _root: works[0])

    def register(folder: Path, **_names: str) -> bool:
        calls.append(folder)
        return True

    monkeypatch.setattr(installation, "_register_launcher_task", register)

    def start(*, day_later: bool) -> int:
        if day_later:
            old = time.time() - installation.RETRY_AFTER_SECONDS - 10
            os.utime(fallback, (old, old))
        installation._ensure_hidden_launcher_task(anchor)
        return len(calls)

    assert start(day_later=False) == 0
    assert start(day_later=True) == 0, "still blocked: the task that works stays"
    works[0] = True
    assert start(day_later=False) == 0, "the failed try waits for another day"
    assert start(day_later=True) == 1


def test_a_file_that_is_not_a_program_is_not_trusted(tmp_path: Path, anchor: Path) -> None:
    assert not installation._program_works(anchor, tmp_path)
    (anchor / "uniover.exe").write_bytes(b"not a program")
    assert not installation._program_works(anchor, tmp_path)
    assert not (tmp_path / "runtime" / "program-probe.txt").exists()


async def test_the_task_of_a_program_that_is_gone_or_elsewhere_is_repaired(
    tmp_path: Path, anchor: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        self_care_checks,
        "_program_works",
        lambda folder, _root: (folder / "uniover.exe").is_file(),
        raising=False,
    )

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


async def test_the_task_of_a_program_that_does_not_run_is_not_healthy(
    tmp_path: Path, anchor: Path
) -> None:
    program = anchor / "uniover.exe"
    program.write_bytes(b"not a program")
    state = TaskState(True, True, str(program), "--run", 2)
    check = startup_task_check(tmp_path, anchor, name="teste", query=lambda _name: state)
    result = await check.run()
    assert not result.ok and result.fixable


async def test_the_program_is_probed_again_only_after_a_change_a_repair_or_a_while(
    tmp_path: Path, anchor: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    probes: list[Path] = []
    now = [1000.0]

    def probe(folder: Path, _root: Path) -> bool:
        probes.append(folder)
        return True

    monkeypatch.setattr(self_care_checks, "_program_works", probe, raising=False)
    monkeypatch.setattr(self_care_checks, "_powershell_run", lambda *_args: None)
    program = anchor / "uniover.exe"
    program.write_bytes(b"MZ")
    os.utime(program, ns=(10**18, 10**18))
    state = TaskState(True, True, str(program), "--run", 2)
    check = startup_task_check(
        tmp_path,
        anchor,
        name="teste",
        query=lambda _name: state,
        register=lambda *_args: True,
        clock=lambda: now[0],
    )

    async def probed() -> int:
        assert (await check.run()).ok
        return len(probes)

    assert await probed() == 1
    assert await probed() == 1
    os.utime(program, ns=(2 * 10**18, 2 * 10**18))
    assert await probed() == 2
    program.write_bytes(b"MZ, longer")
    os.utime(program, ns=(2 * 10**18, 2 * 10**18))
    assert await probed() == 3
    assert check.repair is not None
    await check.repair()
    assert await probed() == 4
    now[0] += self_care_checks.PROGRAM_PROBE_SECONDS
    assert await probed() == 5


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


def stopped(tmp_path: Path, script: Path, body: str) -> set[str]:
    """The processes the functions of `script` would stop, out of a made-up list."""
    wrapper = tmp_path / "stop.ps1"
    wrapper.write_text(
        r"""
$ErrorActionPreference = 'Stop'
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:UNIOVER_TEST_SCRIPT, [ref]$null, [ref]$null)
$found = $ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)
foreach ($function in $found) { Invoke-Expression $function.Extent.Text }
function Get-CimInstance {
    [pscustomobject]@{ ProcessId = 900001; CommandLine = '"C:\a\UniOver\uniover.exe" --run' }
    [pscustomobject]@{ ProcessId = 900002; CommandLine = '"C:\a\UniOver\uniover.exe"' }
    [pscustomobject]@{ ProcessId = 900003; CommandLine = 'powershell.exe -File "C:\a\UniOver\launcher.ps1"' }
    [pscustomobject]@{ ProcessId = 900004; CommandLine = '"C:\other\uniover.exe" --run' }
    [pscustomobject]@{ ProcessId = 900005; CommandLine = '"C:\b\Downloads\uniover.exe"' }
    [pscustomobject]@{ ProcessId = 900006; CommandLine = '"C:\b\Downloads\uniover (1).exe"' }
}
function Stop-ScheduledTask { }
function Start-Sleep { }
function Wait-Process { }
function Stop-Process { param($Id, [switch]$Force) Write-Output ([string]$Id) }
$script:killed = @()
function taskkill.exe { $script:killed += [string]$args[1] }
"""
        + body
        + "\n$script:killed\n",
        encoding="ascii",
    )
    done = subprocess.run(  # noqa: S603 - system PowerShell running the test's own script
        [str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(wrapper)],
        check=False,
        capture_output=True,
        text=True,
        timeout=120,
        env=os.environ | {"UNIOVER_TEST_SCRIPT": str(script)},
    )
    assert done.returncode == 0, done.stderr
    return set(done.stdout.split())


def test_the_uninstaller_stops_the_program_of_this_install_only(tmp_path: Path) -> None:
    call = r"Stop-InstalledProcesses 'C:\a\UniOver'"
    assert stopped(tmp_path, UNINSTALL, call) == {
        "900001",
        "900002",
        "900003",
    }


def process(image: str, line: str) -> str:
    name = image.rpartition("\\")[2]
    return (
        "function Get-CimInstance { [pscustomobject]@{ ProcessId = 900001; "
        f"Name = '{name}'; ExecutablePath = '{image}'; CommandLine = '{line}' }} }}\n"
    )


SHELL = r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"
SCRIPT_HOST = r"C:\Windows\System32\wscript.exe"


ONLY_MENTIONS = [
    (r"C:\Windows\notepad.exe", r'notepad.exe "{base}\app\README.md"'),
    (r"C:\Code\Code.exe", r'"C:\Code\Code.exe" "{base}\runtime"'),
    (r"C:\Tools\backup.exe", r'backup.exe --from "{base}\uniover.exe" --to D:\copy'),
    (SHELL, r'powershell.exe -File "C:\my\copy.ps1" -From "{base}\app\tools"'),
    (SHELL, r'powershell.exe -Command "Get-Content -Wait {base}\runtime\state.json"'),
    (SCRIPT_HOST, r'wscript.exe //B "C:\my\copy.vbs" "{base}\launcher.vbs"'),
    (r"C:\uv\uv.exe", r'uv.exe run --project "C:\my\tool" tool "{base}\app\x"'),
    (r"C:\a\UniOver2\uniover.exe", r'"C:\a\UniOver2\uniover.exe" --run'),
    (r"{base}\runtime-tools\other.exe", r'"{base}\runtime-tools\other.exe"'),
    # Once the host has something else to run, a later -File or -f belongs to that, not to the host.
    (SHELL, r'powershell.exe C:/my/copy.ps1 -File "{base}\launcher.ps1"'),
    (SHELL, r'powershell.exe -NoProfile Copy-Item -f "{base}\launcher.ps1" D:/copy'),
    (SHELL, r'powershell.exe -com Copy-Item -f "{base}\launcher.ps1" D:/copy'),
    (SHELL, r'powershell.exe C:/my/lint.ps1 -File "{base}\app\tools\run-agent.ps1"'),
]

RUNS_FROM_INSTALL = [
    (r"{base}\uniover.exe", r'"{base}\uniover.exe" --run'),
    (r"{base}\runtime\platform-tools\adb.exe", "adb -L tcp:5037 fork-server server"),
    # The Python of a venv is started by its redirector: another image, the venv path first.
    (r"C:\Python\python.exe", r'"{base}\runtime\venv-abc\Scripts\python.exe" -m x'),
    (r"C:\Python\python.exe", r'"{base}\venv\Scripts\python.exe" -m x'),
    (SHELL, r'powershell.exe -NoProfile -WindowStyle Hidden -File "{base}\launcher.ps1"'),
    (SHELL, r'"' + SHELL + r'" -File "{base}\app.staging\abc\tools\run-agent.ps1"'),
    (SHELL, r'powershell.exe -Sta -File "{base}\app\tools\tray-host.ps1" -StatePath x'),
    (SCRIPT_HOST, r'"' + SCRIPT_HOST + r'" //B //Nologo "{base}\launcher.vbs"'),
    (r"C:\uv\uv.exe", r'"C:\uv\uv.exe" run --project "{base}\app" uniover-agent run'),
    (r"C:\uv\uv.exe", r'uv.exe run --project "{base}\agent-src" uniover-agent run'),
    # Host options that take a value come before -File.
    (SHELL, r'powershell.exe -ep Bypass -w Hidden -v 5.1 -File "{base}\app\a.ps1"'),
    (SHELL, r'pwsh.exe -of Text -wd C:/x -ExecutionPolicy Bypass -f "{base}\app\a.ps1"'),
]
BASES = [r"C:\a\UniOver", r"C:\a b\Uni [Over]"]


def stop_call(script: Path, base: str) -> str:
    """How each script is asked to stop the processes of the install in `base`."""
    if script == UNINSTALL:
        return f"Stop-InstalledProcesses '{base}'"
    if script == LAUNCHER:
        return f"$base = '{base}'\nStop-Leftovers"
    return (
        f"$base = '{base}'; $anchor = 'C:\\z\\UniOver'; $program = \"$anchor\\uniover.exe\"\n"
        "$taskName = 'x'; $previousTaskName = 'x'\nStop-Agent"
    )


def stopped_one(tmp_path: Path, script: Path, base: str, image: str, line: str) -> set[str]:
    body = process(image.replace("{base}", base), line.replace("{base}", base))
    return stopped(tmp_path, script, body + stop_call(script, base))


@pytest.mark.parametrize("script", [UNINSTALL, INSTALLER, LAUNCHER], ids=lambda path: path.stem)
@pytest.mark.parametrize("base", BASES)
@pytest.mark.parametrize(("image", "line"), ONLY_MENTIONS)
def test_a_program_that_only_mentions_the_folder_is_spared(
    tmp_path: Path, script: Path, base: str, image: str, line: str
) -> None:
    assert stopped_one(tmp_path, script, base, image, line) == set()


@pytest.mark.parametrize(
    ("running", "session", "swept"),
    [
        ("notepad", 1, False),
        ("python", 2, False),
        ("uvicorn", 1, False),
        *((name, 1, True) for name in ("python", "pythonw", "uniover-agent", "uniover", "uv")),
        *((name, 1, True) for name in ("powershell", "pwsh", "wscript", "cscript", "adb")),
    ],
)
def test_the_launcher_reads_every_command_line_only_when_one_can_be_ours(
    tmp_path: Path, running: str, session: int, swept: bool
) -> None:
    body = process(r"C:\Python\python.exe", r'"C:\a\UniOver\runtime\venv\Scripts\python.exe" -m x')
    body += (
        "function Get-Process { param($Id)\n"
        "    $own = [pscustomobject]@{ Id = $PID; SessionId = 1; ProcessName = 'powershell' }\n"
        "    if ($Id) { return $own }\n"
        f"    $own; [pscustomobject]@{{ Id = 900001; SessionId = {session}; ProcessName = '{running}' }} }}\n"
    )
    assert stopped(tmp_path, LAUNCHER, body + stop_call(LAUNCHER, r"C:\a\UniOver")) == (
        {"900001"} if swept else set()
    )


@pytest.mark.parametrize(
    ("folder", "swept"), [(r"C:\a\UniOver", False), (r"C:\a\UniOver\app\tools", True)]
)
def test_the_program_that_opened_the_launcher_does_not_cost_a_sweep(
    tmp_path: Path, folder: str, swept: bool
) -> None:
    body = process(r"C:\Python\python.exe", r'"C:\a\UniOver\runtime\venv\Scripts\python.exe" -m x')
    body += (
        "$anchor = 'C:\\a\\UniOver'\n"
        "function Get-Process { param($Id)\n"
        "    $own = [pscustomobject]@{ Id = $PID; SessionId = 1; ProcessName = 'powershell' }\n"
        "    if ($Id) { return $own }\n"
        "    $own; [pscustomobject]@{ Id = 900001; SessionId = 1; ProcessName = 'uniover';"
        f" Path = '{folder}\\uniover.exe' }} }}\n"
    )
    assert stopped(tmp_path, LAUNCHER, body + stop_call(LAUNCHER, r"C:\a\UniOver")) == (
        {"900001"} if swept else set()
    )


def test_the_launcher_sweeps_when_the_processes_cannot_be_listed(tmp_path: Path) -> None:
    body = process(r"C:\Python\python.exe", r'"C:\a\UniOver\runtime\venv\Scripts\python.exe" -m x')
    body += "function Get-Process { throw 'denied' }\n" + stop_call(LAUNCHER, r"C:\a\UniOver")
    assert stopped(tmp_path, LAUNCHER, body) == {"900001"}


def test_a_reinstall_that_changes_folder_stops_what_runs_in_the_old_one(tmp_path: Path) -> None:
    old = r"D:\data\UniOver"
    body = process(r"C:\Python\python.exe", rf'"{old}\runtime\venv\Scripts\python.exe" -m x')
    body += f"$existingBase = '{old}'\n" + stop_call(INSTALLER, r"C:\z\UniOver")
    assert stopped(tmp_path, INSTALLER, body) == {"900001"}


@pytest.mark.parametrize("script", [UNINSTALL, INSTALLER], ids=lambda path: path.stem)
@pytest.mark.parametrize("base", BASES)
@pytest.mark.parametrize(("image", "line"), RUNS_FROM_INSTALL)
def test_everything_this_install_runs_is_stopped(
    tmp_path: Path, script: Path, base: str, image: str, line: str
) -> None:
    assert stopped_one(tmp_path, script, base, image, line) == {"900001"}


# What opens the launcher, or is the launcher: stopping one of these would take the new one down.
STARTS_THE_LAUNCHER = [
    (r"{base}\uniover.exe", r'"{base}\uniover.exe" --run'),
    (SHELL, r'powershell.exe -File "{base}\launcher.ps1"'),
    (SCRIPT_HOST, r'wscript.exe //B "{base}\launcher.vbs"'),
]


@pytest.mark.parametrize("base", BASES)
@pytest.mark.parametrize(
    ("image", "line"),
    [case for case in RUNS_FROM_INSTALL if not re.search(r"(uniover\.exe|launcher\.)", case[1])],
)
def test_the_launcher_stops_every_leftover_agent(
    tmp_path: Path, base: str, image: str, line: str
) -> None:
    assert stopped_one(tmp_path, LAUNCHER, base, image, line) == {"900001"}


@pytest.mark.parametrize("base", BASES)
@pytest.mark.parametrize(("image", "line"), STARTS_THE_LAUNCHER)
def test_the_launcher_spares_what_starts_it(
    tmp_path: Path, base: str, image: str, line: str
) -> None:
    assert stopped_one(tmp_path, LAUNCHER, base, image, line) == set()


@pytest.mark.parametrize(
    ("options", "expected"),
    [("$Package = 'agent.zip'", {"900001"}), ("$Uninstall = $true", {"900001"}), ("", set())],
)
def test_the_install_script_spares_the_window_in_the_default_folder(
    tmp_path: Path, options: str, expected: set[str]
) -> None:
    """Data and program in the same folder: the program is under `$base` too."""
    base = r"C:\a\UniOver"
    body = f"""
$base = '{base}'; $anchor = '{base}'; $program = '{base}\\uniover.exe'
$taskName = 'x'; $previousTaskName = 'x'
{options}
Stop-Agent
"""
    window = process(rf"{base}\uniover.exe", rf'"{base}\uniover.exe"')
    assert stopped(tmp_path, INSTALLER, window + body) == set()
    agent = process(rf"{base}\uniover.exe", rf'"{base}\uniover.exe" --run')
    assert stopped(tmp_path, INSTALLER, agent + body) == expected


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
    assert stopped(tmp_path, INSTALLER, body) == expected
