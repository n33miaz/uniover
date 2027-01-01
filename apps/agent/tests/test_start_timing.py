"""From the sign-in to "controllable": nothing slow before the connection, and the start line."""

import logging
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest
from websockets.asyncio.server import ServerConnection

from tests.support_light_start import loaded_modules
from uniover_agent import start_steps
from uniover_agent.adapters import installation, windows_scheduling
from uniover_agent.adapters.fakes import FakeSecretStore
from uniover_agent.composition.connection import run
from uniover_agent.composition.system import EXIT_CREDENTIAL_REJECTED
from uniover_agent.config import Settings

from .support import AGENT_ID, TOKEN, FakeApi
from .support_handover_run import wait_until

# The real `run` up to the moment it asks for the connection. Every process it opens and every sleep
# on its main thread is noted. The setup of Windows (task, power) opens one in place of PowerShell.
_BLOCKING_WORK = """
import json, os, subprocess, sys, threading
os.environ.update(
    UNIOVER_AGENT_ID="pc-teste",
    UNIOVER_ALLOW_INSECURE="1",
    UNIOVER_ANDROID_TOOLS_DOWNLOAD="0",
    UNIOVER_API_URL="http://127.0.0.1:9",
    UNIOVER_TV_HOST="192.0.2.9",
)

class Secrets:
    def get(self, key): return "token"
    def set(self, key, value): pass
    def delete(self, key): pass

from uniover_agent.adapters import installation
from uniover_agent.composition import connection
from uniover_agent.main import main

def setup(*args, **kwargs):
    subprocess.run([sys.executable, "-c", "pass"])

async def connect(_supervisor):
    print(json.dumps(blocking), flush=True)
    os._exit(0)

blocking = []
def watch(event, args):
    if event in {"subprocess.Popen", "os.system", "time.sleep"}:
        if threading.current_thread() is threading.main_thread():
            blocking.append(event)

installation._install_launcher = setup
connection.ConnectionSupervisor.run = connect
sys.addaudithook(watch)
sys.exit(main(["run"], secrets=Secrets()))
"""


def test_the_start_does_no_blocking_work_before_it_connects(tmp_path: Path) -> None:
    assert loaded_modules(_BLOCKING_WORK, tmp_path) == set()


async def test_the_windows_setup_runs_after_the_connection_and_does_not_hold_it(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    started, release = threading.Event(), threading.Event()
    calls: list[dict[str, object]] = []

    def slow_setup(root: Path, **kwargs: object) -> None:
        calls.append({"root": root, **kwargs})
        started.set()
        release.wait(20)

    monkeypatch.setattr(installation, "_install_launcher", slow_setup)
    monkeypatch.setattr(start_steps, "_STEPS", {"code": time.time()})
    monkeypatch.setattr(start_steps, "_state", {"first": False, "reported": False})
    before_hello: list[bool] = []

    async def script(connection: ServerConnection) -> None:
        await connection.recv()
        before_hello.append(started.is_set())
        try:
            await wait_until(started.is_set)
        finally:
            await connection.close(4403, "revoked")

    store = FakeSecretStore()
    store.set(AGENT_ID, TOKEN)
    try:
        async with FakeApi(script) as api:
            settings = Settings(
                api_url=api.http_url, agent_id=AGENT_ID, allow_insecure=True, pc_control=False
            )
            with caplog.at_level(logging.INFO, logger="uniover_agent"):
                # Ends while the setup is still at work: it never holds the exit either.
                assert await run(settings, lambda: store) == EXIT_CREDENTIAL_REJECTED
    finally:
        release.set()
    assert before_hello == [False]
    [call] = calls
    assert (call["start_now"], call["real"]) == (False, True)
    [line] = [r.getMessage() for r in caplog.records if r.getMessage().startswith("partida: ")]
    assert " ask_s=" in line
    assert " connected_s=" in line


def test_only_one_setup_runs_at_a_time(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    calls: list[Path] = []

    def setup(root: Path, **_: object) -> None:
        calls.append(root)
        installation.finish_windows_setup(root, root)  # another one asked for meanwhile

    monkeypatch.setattr(installation, "_install_launcher", setup)
    installation.finish_windows_setup(tmp_path, tmp_path)
    assert calls == [tmp_path]
    installation.finish_windows_setup(tmp_path, tmp_path)
    assert calls == [tmp_path] * 2


def test_an_old_wrapper_still_hands_the_install_over_at_once(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls: list[object] = []
    monkeypatch.setattr(
        installation, "_install_launcher", lambda *_, **kwargs: calls.append(kwargs["start_now"])
    )
    (tmp_path / "app").mkdir()
    installation.migrate_layout(tmp_path, windows_setup=False)
    assert calls == []
    (tmp_path / "app").rmdir()
    (tmp_path / "agent-src").mkdir()
    installation.migrate_layout(tmp_path, windows_setup=False)
    assert len(calls) == 1


@pytest.mark.parametrize(
    ("first", "line"),
    [
        (
            True,
            "partida: kind=sign_in task_s=0.0 launcher_s=0.5 supervisor_s=1.5 python_s=3.0"
            " code_s=3.2 imports_s=4.5 connected_s=5.1",
        ),
        # A restart hours later: the launcher is the one of the sign-in and would say nothing.
        (False, "partida: kind=restart python_s=0.0 code_s=0.2 imports_s=1.5 connected_s=2.1"),
    ],
)
def test_the_line_of_the_start_counts_from_the_first_known_step(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, first: bool, line: str
) -> None:
    steps = {"code": 103.2, "imports": 104.5, "python": 103.0}
    monkeypatch.setattr(start_steps, "_STEPS", steps)
    monkeypatch.setattr(start_steps, "_state", {"first": False, "reported": False})
    monkeypatch.setattr(
        windows_scheduling,
        "launch_times",
        lambda _environ: {"supervisor": 101.5, "launcher": 100.5, "task": 100.0},
    )
    if first:
        start_steps.note_sign_in()
    monkeypatch.setattr(time, "time", lambda: 105.1)
    start_steps.note("connected")
    with caplog.at_level(logging.INFO):
        start_steps.report()
        start_steps.report()  # a reconnection is not a start
    assert [r.getMessage() for r in caplog.records] == [line]


def _filetime(seconds: float) -> int:
    return int((seconds + windows_scheduling._FILETIME_TO_UNIX_SECONDS) * 1e7)


@pytest.mark.parametrize(
    ("image", "created", "task"),
    [("UniOver.exe", 90, True), ("explorer.exe", 90, False), ("uniover.exe", 200, False)],
)
def test_the_task_is_the_program_that_opened_the_declared_launcher(
    monkeypatch: pytest.MonkeyPatch, image: str, created: int, task: bool
) -> None:
    monkeypatch.setattr(
        windows_scheduling, "process_table", lambda: {7: (5, "powershell.exe"), 5: (1, image)}
    )
    monkeypatch.setattr(
        windows_scheduling, "_created_at", lambda pid: _filetime(created) if pid == 5 else None
    )
    environ = {
        "UNIOVER_LAUNCHER_PROCESS": f"7:{_filetime(100)}",
        "UNIOVER_SUPERVISOR_PROCESS": f"8:{_filetime(101)}",
    }
    wanted = {"launcher": 100.0, "supervisor": 101.0} | ({"task": 90.0} if task else {})
    assert windows_scheduling.launch_times(environ) == pytest.approx(wanted)
    assert windows_scheduling.launch_times({}) == {}


@pytest.mark.skipif(sys.platform != "win32", reason="needs Windows")
def test_the_creation_time_of_another_process_is_read() -> None:
    before = time.time()
    with subprocess.Popen([sys.executable, "-c", "input()"], stdin=subprocess.PIPE) as child:
        created = windows_scheduling._created_at(child.pid)
        assert child.stdin is not None
        child.stdin.close()
    assert created is not None
    at = created / 1e7 - windows_scheduling._FILETIME_TO_UNIX_SECONDS
    assert before - 1 <= at <= time.time() + 1
