"""Turning the lock screen gate on and off: one elevation, the protected script, and no code."""

import base64
import inspect
import logging
import sys
from collections.abc import Awaitable, Callable
from pathlib import Path

import pytest

from uniover_agent.adapters import prelogon_state
from uniover_agent.adapters.unlock_candidates import (
    LOCK_CHANGE_FILE,
    LOCK_OFF,
    LOCK_UP_TO_DATE,
    UnlockCandidates,
    UnlockCandidatesError,
)
from uniover_agent.composition import presence, secure_desktop
from uniover_agent.composition.secure_desktop import EXIT_DECLINED
from uniover_agent.composition.system import EXIT_FAILURE, EXIT_OK
from uniover_agent.config import agent_source_dir
from uniover_agent.main import main
from uniover_agent.ports.presence import ElevationResult

KEYS = tuple(base64.b64encode(bytes([value]) * 32).decode() for value in (7, 200))
FOUND = UnlockCandidates("pc-casa", KEYS)
OK = ElevationResult("ok", 0)
TIMED_OUT = ElevationResult("failed", None)
Load = Callable[[], Awaitable[UnlockCandidates | None]]


class FakeElevator:
    def __init__(self, result: ElevationResult = OK, then: Callable[[], None] | None = None):
        self.result = result
        self.then = then
        self.runs: list[tuple[Path, list[str]]] = []

    def run(self, script: Path, arguments: list[str]) -> ElevationResult:
        self.runs.append((script, arguments))
        if self.then is not None:
            self.then()
        return self.result


class FakeGuard:
    def __init__(self, answer: str | OSError | None = None) -> None:
        self.answer = answer

    def refusal(self, path: Path) -> str | None:
        if isinstance(self.answer, OSError):
            raise self.answer
        return self.answer


def offers(answer: UnlockCandidates | Exception | None) -> Load:
    async def load() -> UnlockCandidates | None:
        if isinstance(answer, Exception):
            raise answer
        return answer

    return load


@pytest.fixture(autouse=True)
def windows(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    """A Windows PC with a Program Files and an agent folder of its own."""
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setenv("ProgramW6432", str(tmp_path / "Programs"))
    monkeypatch.setenv("ProgramFiles", str(tmp_path / "Programs"))
    monkeypatch.setenv("UNIOVER_APP_DIR", str(tmp_path / "agent"))
    monkeypatch.setenv("UNIOVER_HOME", str(tmp_path / "home"))
    return tmp_path / "Programs/UniOver/desktop/app/tools/unlock-trust.ps1"


async def test_on_elevates_the_protected_copy_once_with_the_candidates(windows: Path) -> None:
    elevator = FakeElevator()
    code = await secure_desktop.lock("on", elevator=elevator, load=offers(FOUND), guard=FakeGuard())
    assert code == EXIT_OK
    arguments = ["-Lock", "on", "-Device", "pc-casa", "-Keys", ",".join(KEYS)]
    assert elevator.runs == [(windows, arguments)]


async def test_off_elevates_the_protected_copy_without_values_or_the_api(windows: Path) -> None:
    elevator = FakeElevator()
    load = offers(AssertionError("asked the API"))
    code = await secure_desktop.lock("off", elevator=elevator, load=load, guard=FakeGuard())
    assert code == EXIT_OK
    assert elevator.runs == [(windows, ["-Lock", "off"])]


@pytest.mark.parametrize("answer", [None, UnlockCandidatesError("a API não respondeu")])
async def test_without_candidates_there_is_no_elevation(
    answer: UnlockCandidatesError | None,
) -> None:
    elevator = FakeElevator()
    code = await secure_desktop.lock(
        "on", elevator=elevator, load=offers(answer), guard=FakeGuard()
    )
    assert code == EXIT_FAILURE
    assert elevator.runs == []


@pytest.mark.parametrize("answer", ["outra conta pode alterar", FileNotFoundError(), OSError()])
@pytest.mark.parametrize("state", ["on", "off"])
async def test_a_missing_or_exposed_script_is_never_elevated(
    state: str, answer: str | OSError
) -> None:
    elevator = FakeElevator()
    assert state in {"on", "off"}
    code = await secure_desktop.lock(
        "on" if state == "on" else "off",
        elevator=elevator,
        load=offers(FOUND),
        guard=FakeGuard(answer),
    )
    assert code == EXIT_FAILURE
    assert elevator.runs == []


@pytest.mark.parametrize(
    ("result", "code", "text"),
    [
        (ElevationResult("cancelled"), EXIT_DECLINED, "Nada mudou"),
        (ElevationResult("failed", 2), EXIT_DECLINED, "Nada mudou"),
        (ElevationResult("failed", 1), EXIT_FAILURE, "desktop-unlock.log"),
        (TIMED_OUT, EXIT_FAILURE, "pode seguir aberta"),
    ],
)
async def test_each_end_of_the_window_says_what_happened(
    result: ElevationResult, code: int, text: str, capsys: pytest.CaptureFixture[str]
) -> None:
    ended = await secure_desktop.lock(
        "on", elevator=FakeElevator(result), load=offers(FOUND), guard=FakeGuard()
    )
    output = capsys.readouterr()
    assert ended == code
    assert text in output.out + output.err


@pytest.mark.parametrize(
    ("state", "result", "left"),
    [
        ("on", OK, LOCK_UP_TO_DATE),
        ("off", OK, LOCK_OFF),
        ("on", ElevationResult("cancelled"), "a" * 64),
        ("off", TIMED_OUT, "a" * 64),
    ],
)
async def test_only_a_changed_lock_updates_what_the_tray_reads(
    state: str, result: ElevationResult, left: str, tmp_path: Path
) -> None:
    path = tmp_path / "home/runtime" / LOCK_CHANGE_FILE

    async def switch() -> None:
        await secure_desktop.lock(
            "on" if state == "on" else "off",
            elevator=FakeElevator(result),
            load=offers(FOUND),
            guard=FakeGuard(),
        )

    await switch()
    assert not path.exists()  # no check yet: nobody knows whether the server offers it
    path.parent.mkdir(parents=True)
    path.write_text("a" * 64, encoding="ascii")
    await switch()
    assert path.read_text(encoding="ascii") == left


async def test_no_code_is_a_parameter_an_argument_or_logged(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    capsys: pytest.CaptureFixture[str],
) -> None:
    caplog.set_level(logging.DEBUG)
    assert set(inspect.signature(secure_desktop.lock).parameters) == {
        "state", "elevator", "load", "guard"
    }  # fmt: skip
    with pytest.raises(SystemExit):
        main(["secure-desktop", "lock-on", "F1RR-8H6R-KZVK-EY10"])
    capsys.readouterr()
    elevator = FakeElevator()
    await secure_desktop.lock("on", elevator=elevator, load=offers(FOUND), guard=FakeGuard())
    ((_, arguments),) = elevator.runs
    assert [name for name in arguments if name.startswith("-")] == ["-Lock", "-Device", "-Keys"]
    output = capsys.readouterr()
    for value in (FOUND.device, *KEYS):
        assert value not in caplog.text + output.out + output.err


@pytest.mark.parametrize("state", ["on", "off"])
def test_the_command_takes_only_the_state(state: str, monkeypatch: pytest.MonkeyPatch) -> None:
    asked: list[str] = []

    async def lock(chosen: str) -> int:
        asked.append(chosen)
        return EXIT_DECLINED

    monkeypatch.setattr(secure_desktop, "lock", lock)
    assert main(["secure-desktop", f"lock-{state}"]) == EXIT_DECLINED
    assert asked == [state]


class Service:
    """The first installation of the service, with the state Windows reports before and after."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, state: str = "not_installed") -> None:
        self.state = state
        monkeypatch.setattr(secure_desktop, "_service_state", lambda: self.state)
        monkeypatch.setattr(prelogon_state, "prelogon_state", lambda: "off")
        monkeypatch.setattr(secure_desktop, "_requester_sid", lambda: "S-1-5-21-1")
        app = agent_source_dir()
        for name in ("uv.exe", "pyproject.toml", "uv.lock", "src/uniover_agent/main.py"):
            (app / name).parent.mkdir(parents=True, exist_ok=True)
            (app / name).write_text(name, encoding="ascii")
        monkeypatch.setattr(presence, "find_uv", lambda: str(app / "uv.exe"))
        monkeypatch.setattr(presence, "_final_path", str)

    async def install(self, result: ElevationResult, after: str, load: Load) -> tuple[int, str]:
        elevator = FakeElevator(result, lambda: setattr(self, "state", after))
        code = await secure_desktop.install(elevator=elevator, load=load)
        ((script, arguments),) = elevator.runs
        assert script.name == "install-desktop.ps1"
        return code, " ".join(arguments)


async def test_the_first_installation_offers_the_window(monkeypatch: pytest.MonkeyPatch) -> None:
    code, line = await Service(monkeypatch).install(OK, "running", offers(FOUND))
    assert code == EXIT_OK
    assert f"-UnlockDevice pc-casa -UnlockKeys {','.join(KEYS)} -InputsDigest " in line


@pytest.mark.parametrize("answer", [None, UnlockCandidatesError("a API não respondeu")])
async def test_without_candidates_only_the_service_is_installed(
    answer: UnlockCandidatesError | None, monkeypatch: pytest.MonkeyPatch
) -> None:
    code, line = await Service(monkeypatch).install(OK, "running", offers(answer))
    assert code == EXIT_OK
    assert "-Unlock" not in line


async def test_a_new_installation_over_the_service_never_asks_for_candidates(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    load = offers(AssertionError("asked the API"))
    code, line = await Service(monkeypatch, "running").install(OK, "running", load)
    assert code == EXIT_OK
    assert "-Unlock" not in line


@pytest.mark.parametrize(
    ("before", "result", "after", "code"),
    [
        ("not_installed", TIMED_OUT, "running", EXIT_OK),
        ("not_installed", TIMED_OUT, "not_installed", EXIT_FAILURE),
        ("not_installed", ElevationResult("failed", 1), "running", EXIT_FAILURE),
        # The service was there before: running now proves nothing about this step.
        ("running", TIMED_OUT, "running", EXIT_FAILURE),
    ],
)
async def test_a_window_left_open_is_not_a_failed_installation(
    before: str,
    result: ElevationResult,
    after: str,
    code: int,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ended, _ = await Service(monkeypatch, before).install(result, after, offers(FOUND))
    assert ended == code


@pytest.mark.skipif(sys.platform != "win32", reason="Windows access lists only")
def test_a_script_the_user_can_change_is_refused(tmp_path: Path) -> None:
    script = tmp_path / "unlock-trust.ps1"
    script.write_text("exit 0", encoding="ascii")
    assert secure_desktop.ProgramFileGuard().refusal(script) is not None
    with pytest.raises(FileNotFoundError):
        secure_desktop.ProgramFileGuard().refusal(tmp_path / "missing.ps1")
