"""The desktop service step prepared for the only administrator request of the automatic install."""

import base64
import ctypes
import json
import re
import runpy
import sys
from collections.abc import Awaitable, Callable
from pathlib import Path

import pytest

from uniover_agent.adapters import presence_elevation
from uniover_agent.adapters.unlock_candidates import UnlockCandidates, UnlockCandidatesError
from uniover_agent.composition import presence, secure_desktop
from uniover_agent.composition.system import EXIT_FAILURE, EXIT_OK
from uniover_agent.ports.presence import ElevationResult

INSTALLER = Path(__file__).resolve().parents[1] / "tools" / "install-windows.ps1"
MODULE = "uniover_agent.composition.secure_desktop"
SCRIPTS = ("install-desktop.ps1", "install-presence.ps1", "unlock-trust.ps1")
DEFAULT_ELEVATOR = secure_desktop._default_elevator
KEYS = tuple(base64.b64encode(bytes([value]) * 32).decode() for value in (7, 200))
FOLDER = "C:\\Users\\Jo\u00e3o d'\u00c1vila\\app"
Load = Callable[[], Awaitable[UnlockCandidates | None]]


def offers(answer: UnlockCandidates | Exception | None) -> Load:
    async def load() -> UnlockCandidates | None:
        if isinstance(answer, Exception):
            raise answer
        return answer

    return load


class Recorder:
    def __init__(self) -> None:
        self.runs: list[tuple[Path, list[str]]] = []

    def run(self, script: Path, arguments: list[str]) -> ElevationResult:
        self.runs.append((script, arguments))
        return ElevationResult("ok", 0)


@pytest.fixture
def checked(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """A PC without the service where every script passes; returns the scripts that were checked."""
    names: list[str] = []

    def accept(script: Path) -> str | None:
        names.append(script.name)
        return None

    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(presence_elevation, "script_refusal", accept)
    monkeypatch.setattr(secure_desktop, "_service_state", lambda: "not_installed")
    monkeypatch.setattr(secure_desktop, "_requester_sid", lambda: "S-1-5-21-1")
    monkeypatch.setattr(secure_desktop, "_default_elevator", lambda: pytest.fail("elevated"))
    monkeypatch.setattr(secure_desktop, "agent_source_dir", lambda: Path(FOLDER))
    monkeypatch.setattr(presence, "find_uv", lambda: "uv.exe")
    monkeypatch.setattr(presence, "_final_path", str)
    return names


def _values(output: str) -> dict[str, str]:
    """Reads the line the way the installer does: its own pattern."""
    pattern = re.search(r"-match '\(\?m\)(\^UNIOVER-DESKTOP=.*?\$)'", INSTALLER.read_text("ascii"))
    assert pattern
    line = re.search(pattern[1], output, re.MULTILINE)
    assert line
    values: dict[str, str] = json.loads(base64.b64decode(line[1]))
    return values


async def test_the_plan_is_the_step_of_the_command_without_the_request(
    checked: list[str], capsys: pytest.CaptureFixture[str]
) -> None:
    load = offers(UnlockCandidates("pc-casa", KEYS))
    assert await secure_desktop.plan(load=load) == EXIT_OK
    values = _values(capsys.readouterr().out)
    assert sorted(checked) == sorted(SCRIPTS)
    assert values["Source"] == FOLDER
    assert values["UnlockDevice"] == "pc-casa"
    assert values["UnlockKeys"] == ",".join(KEYS)

    recorder = Recorder()
    assert await secure_desktop.install(elevator=recorder, load=load) == EXIT_OK
    ((script, arguments),) = recorder.runs
    assert values.pop("Script") == str(script)
    assert [part for name, value in values.items() for part in (f"-{name}", value)] == arguments


@pytest.mark.usefixtures("checked")
@pytest.mark.parametrize("answer", [None, UnlockCandidatesError("sem resposta")])
async def test_without_candidates_the_plan_has_only_the_service(
    answer: Exception | None, capsys: pytest.CaptureFixture[str]
) -> None:
    assert await secure_desktop.plan(load=offers(answer)) == EXIT_OK
    assert not any(name.startswith("Unlock") for name in _values(capsys.readouterr().out))


@pytest.mark.usefixtures("checked")
@pytest.mark.parametrize("open_script", SCRIPTS)
async def test_a_script_another_account_can_change_leaves_no_plan(
    open_script: str, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def refuse(script: Path) -> str | None:
        return "aberto a outra conta" if script.name == open_script else None

    monkeypatch.setattr(presence_elevation, "script_refusal", refuse)
    assert await secure_desktop.plan(load=offers(None)) == EXIT_FAILURE
    said = capsys.readouterr()
    assert said.out == ""
    assert "aberto a outra conta" in said.err


def shell_requests(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The real elevator over a shell that counts the requests and answers each one as declined."""
    asked: list[str] = []

    class Shell:
        def __getattr__(self, name: str) -> Callable[..., int]:
            def call(*_: object) -> int:
                asked.append(name)
                return 0

            setattr(self, name, call)
            return call

    monkeypatch.setattr(ctypes, "WinDLL", lambda *_a, **_k: Shell(), raising=False)
    monkeypatch.setattr(ctypes, "get_last_error", lambda: 1223, raising=False)
    monkeypatch.setattr(presence_elevation, "powershell_path", lambda: Path("powershell.exe"))
    monkeypatch.setattr(secure_desktop, "_default_elevator", DEFAULT_ELEVATOR)
    return asked


@pytest.mark.usefixtures("checked")
async def test_uninstall_does_not_ask_for_the_script_it_does_not_load(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def refuse(script: Path) -> str | None:
        return "ausente" if script.name == "unlock-trust.ps1" else None

    monkeypatch.setattr(presence_elevation, "script_refusal", refuse)
    asked = shell_requests(monkeypatch)
    assert await secure_desktop.uninstall() == secure_desktop.EXIT_DECLINED
    assert "ShellExecuteExW" in asked


@pytest.mark.usefixtures("checked")
@pytest.mark.parametrize(
    ("command", "open_script"),
    [("install", name) for name in SCRIPTS]
    + [("uninstall", name) for name in ("install-desktop.ps1", "install-presence.ps1")],
)
async def test_a_script_another_account_can_change_is_never_elevated(
    command: str,
    open_script: str,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    def refuse(script: Path) -> str | None:
        return "aberto a outra conta" if script.name == open_script else None

    monkeypatch.setattr(presence_elevation, "script_refusal", refuse)
    asked = shell_requests(monkeypatch)
    ended = (
        await secure_desktop.install(load=offers(None))
        if command == "install"
        else await secure_desktop.uninstall()
    )
    assert asked == []
    assert ended == EXIT_FAILURE
    assert "aberto a outra conta" in capsys.readouterr().err


@pytest.mark.usefixtures("checked")
@pytest.mark.parametrize("open_script", SCRIPTS)
async def test_the_lock_checks_every_script_of_the_protected_folder(open_script: str) -> None:
    class Guard:
        def refusal(self, path: Path) -> str | None:
            return "aberto a outra conta" if path.name == open_script else None

    recorder = Recorder()
    ended = await secure_desktop.lock("off", elevator=recorder, guard=Guard())
    assert ended == EXIT_FAILURE
    assert recorder.runs == []


@pytest.mark.usefixtures("checked")
async def test_without_uv_there_is_no_plan(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(presence, "find_uv", lambda: None)
    assert await secure_desktop.plan(load=offers(None)) == EXIT_FAILURE
    assert capsys.readouterr().out == ""


def test_the_module_the_installer_runs_is_the_plan(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    assert f"python -m {MODULE} }}" in INSTALLER.read_text("ascii")
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.delitem(sys.modules, MODULE)
    with pytest.raises(SystemExit) as ended:
        runpy.run_module(MODULE, run_name="__main__")
    assert ended.value.code == EXIT_FAILURE
    assert "Windows" in capsys.readouterr().err
