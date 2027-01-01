"""Start after the sign-in: task priority, agent before sync when ready, and the start line."""

import asyncio
import hashlib
import json
import os
import re
import shutil
import subprocess
import time
from datetime import UTC, datetime
from pathlib import Path

import pytest

from uniover_agent.adapters import installation, windows_scheduling
from uniover_agent.adapters.fakes import FakeTransport
from uniover_agent.core.connection import RECENT_CONNECTION_CAP_SECONDS
from uniover_agent.ports import TransportError

from .scheduler_tasks import POWERSHELL, SchedulerTasks, powershell
from .support_connection import Harness
from .test_supervisor_guardrails import CURRENT, SYSTEM32, Pc, heartbeat, wait_for

windows_only = pytest.mark.skipif(not POWERSHELL.is_file(), reason="needs Windows")
TOOLS = Path(__file__).parents[1] / "tools"
STAY = ["ping -n 300 127.0.0.1 > nul", "exit /b 0"]


def _priority(name: str) -> str:
    return powershell(
        "(Get-ScheduledTask -TaskName $env:UNIOVER_TEST_TASK).Settings.Priority", task=name
    ).stdout.strip()


@windows_only
@pytest.mark.parametrize(("lowest", "kept"), [("1", "1"), ("2", "2"), ("7", "7")])
def test_update_gives_an_old_task_the_highest_priority_accepted(
    scheduler_tasks: SchedulerTasks,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    lowest: str,
    kept: str,
) -> None:
    monkeypatch.setenv("UNIOVER_FAKE_LOWEST_PRIORITY", lowest)
    name = scheduler_tasks.name()
    assert scheduler_tasks.register(name, tmp_path / "old.vbs").returncode == 0
    assert _priority(name) in {"7", ""}
    assert powershell(installation.launcher_task_script(tmp_path, name)).returncode == 0
    assert _priority(name) == kept
    fresh = scheduler_tasks.name("fresh")
    assert powershell(installation.launcher_task_script(tmp_path, fresh)).returncode == 0
    assert _priority(fresh) == kept


@windows_only
@pytest.mark.parametrize(("lowest", "kept"), [("1", "1"), ("2", "2")])
def test_installer_registers_the_highest_priority_accepted(
    scheduler_tasks: SchedulerTasks,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    lowest: str,
    kept: str,
) -> None:
    monkeypatch.setenv("UNIOVER_FAKE_LOWEST_PRIORITY", lowest)
    name = scheduler_tasks.name()
    text = (TOOLS / "install-windows.ps1").read_text(encoding="utf-8")
    search = text[text.index("function Get-OwnTask") : text.index("function Get-InstalledTasks")]
    body = text[
        text.index("function Register-AgentTask") : text.index("function Move-LegacyLayout")
    ]
    script = (
        "$ErrorActionPreference='Stop'; function Test-AgentProgram { $false }\n"
        f"$source='{TOOLS.parent}'; $launcherVbs='{TOOLS / 'launcher.vbs'}'\n"
        f"$taskName='{name}'; $previousTaskName=$taskName; $startupAppName=$taskName\n"
        f"{search}\n{body}\nRegister-AgentTask"
    )
    done = powershell(script)
    assert done.returncode == 0, done.stderr
    assert _priority(name) == kept


def test_the_priority_is_part_of_what_makes_an_installed_task_current() -> None:
    shared = json.loads((TOOLS / "windows-startup.json").read_text(encoding="utf-8"))
    assert installation.TASK_PRIORITY == shared["scheduled_task_priority"] == 1
    assert installation.LAUNCHER_TASK_VERSION.endswith("-priority-1")


def _ready(pc: Pc) -> None:
    app = pc.base / "app"
    (app / "uv.lock").write_text("lock", encoding="ascii")
    venv = pc.runtime / "venv"
    (venv / "Scripts").mkdir(parents=True)
    for file in ("pyvenv.cfg", "Scripts/python.exe", "Scripts/uniover-agent.exe"):
        (venv / file).write_text("", encoding="ascii")
    digest = hashlib.sha256(b"lock").hexdigest().upper()
    (pc.runtime / "env-ready.txt").write_text(f"{CURRENT}|{venv}|{digest}", encoding="utf-8")


def _order(pc: Pc, tmp_path: Path, *, check: int = 0, agent: list[str] | None = None) -> Path:
    """The fake `uv` notes each step it is asked for, in order."""
    order = tmp_path / "order.txt"
    pc.uv(
        [f'echo agent>>"{order}"', *(agent or STAY)],
        sync_lines=[
            f'if "%~3"=="--check" (echo check>>"{order}" & exit /b {check})',
            f'echo sync>>"{order}"',
            "exit /b 0",
        ],
        update_lines=[f'echo update>>"{order}"', "exit /b 0"],
    )
    return order


def _steps(order: Path, count: int, seconds: float = 60) -> list[str]:
    end = time.monotonic() + seconds
    steps: list[str] = []
    while time.monotonic() < end and len(steps) < count:
        steps = order.read_text(encoding="ascii").split() if order.exists() else []
        time.sleep(0.2)
    return steps[:count]


def _agent_steps() -> dict[str, float]:
    return dict.fromkeys(("python", "code", "main", "imports", "ask"), round(time.time(), 3))


def _connect(pc: Pc) -> None:
    stamp = datetime.now(UTC).isoformat().replace("+00:00", "Z")
    (pc.runtime / "connected.json").write_text(
        json.dumps({"connectedAt": stamp, "steps": _agent_steps()}), encoding="utf-8"
    )


@windows_only
def test_agent_starts_before_sync_and_update_when_the_environment_is_ready(tmp_path: Path) -> None:
    pc = Pc(tmp_path)
    _ready(pc)
    order = _order(pc, tmp_path)
    # The fake agent never beats: a long hang window keeps the wait below from looking like a hang.
    with pc.running(UNIOVER_START_TRIGGER="task", UNIOVER_SUPERVISOR_HANG_LAPS="1000"):
        assert _steps(order, 1) == ["agent"]
        time.sleep(2)
        assert _steps(order, 2, 0.1) == ["agent"]  # nothing else before it connects
        _connect(pc)
        assert _steps(order, 3) == ["agent", "check", "update"], pc.supervisor_log()
        # The supervisor writes the line on its own lap, which may come after the update.
        written = re.compile(r"partida: (.+)\n")
        assert wait_for(lambda: bool(written.search(pc.supervisor_log())), 60), pc.supervisor_log()
        line = written.search(pc.supervisor_log())
    assert line is not None
    assert re.fullmatch(
        r"trigger=task_repeat mode=agent_first via=uv supervisor_s=[\d.]+ agent_s=[\d.]+"
        r" connected_s=[\d.]+ launcher_s=- python_s=[\d.]+ code_s=[\d.]+"
        r" main_s=[\d.]+ imports_s=[\d.]+ ask_s=[\d.]+",
        line[1].strip(),
    )


@windows_only
def test_a_ready_environment_opens_its_own_program_without_uv(tmp_path: Path) -> None:
    pc = Pc(tmp_path)
    _ready(pc)
    order = _order(pc, tmp_path)
    # A Windows program that stays alive when asked to "run" stands in for the agent.
    program = pc.runtime / "venv" / "Scripts" / "uniover-agent.exe"
    shutil.copyfile(SYSTEM32 / "waitfor.exe", program)
    with pc.running(UNIOVER_START_TRIGGER="task", UNIOVER_SUPERVISOR_HANG_LAPS="1000"):
        assert wait_for(lambda: "agente iniciado" in pc.supervisor_log(), 60), pc.supervisor_log()
        time.sleep(2)
        assert not order.exists()  # neither `uv run` nor a sync
        _connect(pc)
        assert _steps(order, 2) == ["check", "update"], pc.supervisor_log()
        assert wait_for(lambda: "partida: " in pc.supervisor_log(), 60), pc.supervisor_log()
        assert " mode=agent_first via=direct " in pc.supervisor_log()
        assert pc.starts() == 0


@windows_only
@pytest.mark.parametrize("broken", ["no mark", "other version", "no python", "trial", "restart"])
def test_sync_comes_first_when_the_environment_is_not_ready(tmp_path: Path, broken: str) -> None:
    pc = Pc(tmp_path)
    _ready(pc)
    if broken == "no mark":
        (pc.runtime / "env-ready.txt").unlink()
    elif broken == "other version":
        (pc.base / "app" / ".version").write_text("b" * 40, encoding="ascii")
    elif broken == "no python":
        (pc.runtime / "venv" / "Scripts" / "python.exe").unlink()
    elif broken == "trial":
        (pc.runtime / "update-trial.txt").write_text(f"{CURRENT}|0", encoding="ascii")
    order = _order(pc, tmp_path)
    with pc.running(**({} if broken == "restart" else {"UNIOVER_START_TRIGGER": "click"})):
        assert _steps(order, 1) == ["sync"]


@windows_only
def test_the_agent_program_is_named_after_a_full_sync_and_before_it_opens(tmp_path: Path) -> None:
    pc = Pc(tmp_path)
    _ready(pc)
    (pc.runtime / "env-ready.txt").unlink()
    order = _order(pc, tmp_path)
    source = tmp_path / "python.cs"
    source.write_text(
        "class P { static void Main(string[] a) { System.IO.File.AppendAllText("
        f'@"{order}", (string.Join(" ", a).Contains("uniover_agent.adapters.program_name")'
        ' ? "name" : "other") + "\\r\\n"); } }',
        encoding="utf-8",
    )
    compiler = Path(os.environ["SystemRoot"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    python = pc.runtime / "venv" / "Scripts" / "python.exe"
    subprocess.run(  # noqa: S603 - compiler that ships with Windows, on the test's own source
        [str(compiler), "/nologo", "/target:winexe", f"/out:{python}", str(source)],
        check=True,
        capture_output=True,
        timeout=120,
    )
    with pc.running(UNIOVER_START_TRIGGER="click"):
        assert _steps(order, 2) == ["sync", "name"]


@windows_only
def test_an_environment_that_drifted_or_fails_goes_back_to_the_full_sync(tmp_path: Path) -> None:
    (tmp_path / "a").mkdir()
    drifted = Pc(tmp_path / "a")
    _ready(drifted)
    order = _order(drifted, tmp_path / "a", check=1)
    with drifted.running(UNIOVER_START_TRIGGER="task"):
        assert _steps(order, 1) == ["agent"]
        _connect(drifted)
        assert _steps(order, 3) == ["agent", "check", "sync"]
    (tmp_path / "b").mkdir()
    failing = Pc(tmp_path / "b")
    _ready(failing)
    order = _order(failing, tmp_path / "b", agent=["exit /b 1"])
    with failing.running(UNIOVER_START_TRIGGER="task"):
        assert _steps(order, 2) == ["agent", "sync"]


def _priority_class(pid: int) -> int:
    kernel32 = windows_scheduling._api()[2]
    handle = kernel32.OpenProcess(0x1000, False, pid)
    try:
        return int(kernel32.GetPriorityClass(handle))
    finally:
        kernel32.CloseHandle(handle)


@windows_only
@pytest.mark.parametrize("code", [1, 5], ids=["crash", "owned_elsewhere"])
def test_an_agent_that_keeps_exiting_does_not_hold_the_session_or_the_boost(
    tmp_path: Path, code: int
) -> None:
    # Each attempt and, with code 5, each wait is far shorter than the deadline: only a deadline
    # counted from the first launch ever ends. With code 1 it ends in a wait between attempts.
    pc = Pc(tmp_path)
    _ready(pc)
    _order(pc, tmp_path, agent=[f"exit /b {code}"])
    fresh = pc.base / "app" / "tools" / "launcher.ps1"
    fresh.parent.mkdir()
    fresh.write_text("new", encoding="ascii")
    launcher = pc.base / "launcher.ps1"
    launcher.write_text("old", encoding="ascii")
    limits = {
        "UNIOVER_SUPERVISOR_SESSION_WAIT_SECONDS": "8",
        "UNIOVER_SUPERVISOR_START_LIMIT_SECONDS": "8",
        "UNIOVER_SUPERVISOR_OWNED_WAIT_SECONDS": "1",
    }
    with heartbeat(pc.alive), pc.running(UNIOVER_START_TRIGGER="task", **limits) as supervisor:
        assert wait_for(lambda: _priority_class(supervisor.pid) == 0x80, 30)
        assert wait_for(lambda: pc.starts() >= 1, 60), pc.supervisor_log()
        assert pc.tray_starts() == 0
        assert launcher.read_text(encoding="ascii") == "old"
        assert wait_for(lambda: pc.tray_starts() >= 1, 45), pc.supervisor_log()
        if code == 1:
            assert pc.starts() <= 2  # during the second wait (10 s), not on the third attempt
        assert _priority_class(supervisor.pid) == 0x20
        assert launcher.read_text(encoding="ascii") == "new"
        # The session is prepared once: later attempts leave the launcher alone.
        launcher.write_text("old", encoding="ascii")
        later = max(3, pc.starts() + 1)
        assert wait_for(lambda: pc.starts() >= later, 90), pc.supervisor_log()
        assert launcher.read_text(encoding="ascii") == "old"
        assert pc.supervisor_log().count("partida: ") == 1
        assert "mode=agent_first" in pc.supervisor_log()


@windows_only
@pytest.mark.parametrize("sync", [["exit /b 1"], STAY], ids=["fails", "hangs"])
def test_a_first_sync_that_never_passes_does_not_hold_the_boost(
    tmp_path: Path, sync: list[str]
) -> None:
    pc = Pc(tmp_path)
    pc.uv(STAY, sync_lines=sync)
    limits = {"UNIOVER_SUPERVISOR_START_LIMIT_SECONDS": "8"}
    with pc.running(UNIOVER_START_TRIGGER="task", **limits) as supervisor:
        assert wait_for(lambda: _priority_class(supervisor.pid) == 0x80, 30)
        assert wait_for(lambda: "partida: " in pc.supervisor_log(), 60), pc.supervisor_log()
        assert _priority_class(supervisor.pid) == 0x20
        time.sleep(3)
        assert pc.supervisor_log().count("partida: ") == 1
        assert "mode=sync_first" in pc.supervisor_log()
        assert " agent_s=- connected_s=- " in pc.supervisor_log()
        assert (pc.starts(), pc.tray_starts()) == (0, 0)


@windows_only
def test_a_missing_uv_does_not_hold_the_session_or_the_boost(tmp_path: Path) -> None:
    pc = Pc(tmp_path)
    _ready(pc)
    fresh = pc.base / "app" / "tools" / "launcher.ps1"
    fresh.parent.mkdir()
    fresh.write_text("new", encoding="ascii")
    launcher = pc.base / "launcher.ps1"
    launcher.write_text("old", encoding="ascii")
    # Without this folder PowerShell keeps its module cache in the current one.
    profile = tmp_path / "profile"
    (profile / "AppData" / "Local").mkdir(parents=True)
    settings = {
        "UNIOVER_SUPERVISOR_SESSION_WAIT_SECONDS": "4",
        "UNIOVER_SUPERVISOR_START_LIMIT_SECONDS": "12",
        # Neither the PATH nor the profile leads to the uv of this machine.
        "PATH": str(SYSTEM32),
        "USERPROFILE": str(profile),
    }
    with pc.running(UNIOVER_START_TRIGGER="task", **settings) as supervisor:
        assert wait_for(lambda: _priority_class(supervisor.pid) == 0x80, 30)
        assert wait_for(lambda: "sem uv" in pc.supervisor_log(), 30), pc.supervisor_log()
        assert wait_for(lambda: launcher.read_text(encoding="ascii") == "new", 30)
        assert wait_for(lambda: "partida: " in pc.supervisor_log(), 30), pc.supervisor_log()
        assert _priority_class(supervisor.pid) == 0x20
        time.sleep(3)
        assert pc.supervisor_log().count("partida: ") == 1
        assert "mode=agent_first" in pc.supervisor_log()
        assert (pc.starts(), pc.tray_starts()) == (0, 0)


@windows_only
def test_the_start_boost_is_raised_and_undone() -> None:
    before = windows_scheduling.read_priorities()
    assert before is not None
    try:
        assert windows_scheduling.set_start_priority(high=True)
        raised = windows_scheduling.read_priorities()
        assert raised is not None and raised[0] == 0x80
    finally:
        windows_scheduling.set_start_priority(high=False)
    after = windows_scheduling.read_priorities()
    assert after is not None and after[0] == 0x20
    assert not windows_scheduling.set_start_priority(high=False)


async def test_retries_stay_short_while_the_network_comes_up_at_sign_in() -> None:
    # 14/12: DNS failed for ~2 min after sign-in; the usual wait (up to 30 s) added delay.
    transport = FakeTransport()
    transport.connect_error = TransportError("getaddrinfo failed")
    harness = Harness(transport)
    await asyncio.wait_for(harness.run_until(lambda: len(harness.clock.sleeps) >= 9), 10)
    assert max(harness.clock.sleeps[:9]) <= RECENT_CONNECTION_CAP_SECONDS
