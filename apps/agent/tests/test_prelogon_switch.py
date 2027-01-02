"""`secure-desktop prelogon-on` and `prelogon-off`: what happens before and after the request."""

import base64
import logging
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Literal

import pytest

from uniover_agent.adapters import (
    prelogon_state,
    presence_http,
    secure_desktop_windows,  # noqa: F401 - loaded before the platform is replaced
)
from uniover_agent.adapters.unlock_candidates import UnlockCandidates, UnlockCandidatesError
from uniover_agent.composition import prelogon_credential, secure_desktop, secure_desktop_prelogon
from uniover_agent.composition.secure_desktop import EXIT_DECLINED
from uniover_agent.composition.system import EXIT_FAILURE, EXIT_OK
from uniover_agent.config import ConfigError
from uniover_agent.core.presence_service import ElevatedStep
from uniover_agent.main import main
from uniover_agent.ports.presence import (
    ElevationResult,
    PrelogonCredentialInUseError,
    PresenceApiError,
)

KEYS = tuple(base64.b64encode(bytes([value]) * 32).decode() for value in (7, 200))
FOUND = UnlockCandidates("pc-casa", KEYS)
CREDENTIAL = "uo_pre_" + "c" * 43
PIPE = "handoff-1"
API = "https://api.example.test"
LOCK = ("-Device", "pc-casa", "-Keys", ",".join(KEYS))
HANDOFF = ("-PrelogonHandoff", PIPE, "-PrelogonApi", API, "-PrelogonAgent", "pc-casa")
SCRIPTS = (
    "unlock-trust.ps1",
    "install-desktop.ps1",
    "install-presence.ps1",
    "install-prelogon.ps1",
)


class Elevator:
    def __init__(self, result: ElevationResult | None = None) -> None:
        self.result = result or ElevationResult("ok", 0)
        self.runs: list[tuple[Path, list[str]]] = []

    def run(self, script: Path, arguments: list[str]) -> ElevationResult:
        self.runs.append((script, arguments))
        return self.result


class Guard:
    def __init__(self, missing: str = "", open_script: str = "") -> None:
        self.missing, self.open_script = missing, open_script

    def refusal(self, path: Path) -> str | None:
        if path.name == self.missing:
            raise FileNotFoundError(path)
        return "aberto a outra conta" if path.name == self.open_script else None


class Store:
    def __init__(self) -> None:
        self.blobs: list[bytes] = []
        self.open: set[Path] = set()

    def write(self, blob: bytes) -> Path:
        self.blobs.append(blob)
        self.open.add(Path(PIPE))
        return Path(PIPE)

    def discard(self, path: Path) -> None:
        self.open.discard(path)


class Pc:
    """A paired Windows PC whose protected copy knows the command."""

    def __init__(self, tools: Path) -> None:
        self.script = tools / SCRIPTS[0]
        self.store = Store()
        self.candidates: UnlockCandidates | Exception | None = FOUND
        self.credential: str | Exception = CREDENTIAL
        self.state = "off"

    async def load(self) -> UnlockCandidates | None:
        if isinstance(self.candidates, Exception):
            raise self.candidates
        return self.candidates

    async def turn(
        self, elevator: Elevator, *, on: bool = True, ranges: tuple[str, ...] = (), **guard: str
    ) -> int:
        return await secure_desktop_prelogon.switch(
            on,
            ranges,
            elevator=elevator,
            load=self.load,
            guard=Guard(**guard),
            store=self.store,
        )


@pytest.fixture
def pc(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Pc:
    monkeypatch.setattr(sys, "platform", "win32")
    for name in ("ProgramW6432", "ProgramFiles"):
        monkeypatch.setenv(name, str(tmp_path / "Programs"))
    monkeypatch.setenv("UNIOVER_HOME", str(tmp_path / "home"))
    tools = tmp_path / "Programs/UniOver/desktop/app/tools"
    tools.mkdir(parents=True)
    for name in SCRIPTS:
        (tools / name).write_text("'prelogon-on', 'prelogon-off'", encoding="ascii")
    made = Pc(tools)

    async def issue(_self: object, _token: str) -> str:
        if isinstance(made.credential, Exception):
            raise made.credential
        return made.credential

    sealer = SimpleNamespace(seal=lambda text: b"sealed:" + text[::-1].encode())
    monkeypatch.setattr(prelogon_credential, "_pc", lambda: (API, "pc-casa", "device-token"))
    monkeypatch.setattr(presence_http.HttpPrelogonCredentialApi, "issue", issue)
    monkeypatch.setattr(prelogon_credential, "DpapiSealer", lambda: sealer)
    monkeypatch.setattr(prelogon_state, "prelogon_state", lambda: made.state)
    return made


async def test_on_goes_on_with_the_stored_credential_while_it_is_in_use(pc: Pc) -> None:
    pc.credential = PrelogonCredentialInUseError("em uso")
    elevator = Elevator()
    assert await pc.turn(elevator) == EXIT_OK
    assert elevator.runs == [(pc.script, ["-Lock", "prelogon-on", *LOCK])]
    assert pc.store.blobs == []


async def test_on_asks_once_with_the_candidates_and_the_handoff(pc: Pc) -> None:
    elevator = Elevator()
    assert await pc.turn(elevator) == EXIT_OK
    assert elevator.runs == [(pc.script, ["-Lock", "prelogon-on", *LOCK, *HANDOFF])]
    assert len(pc.store.blobs) == 1
    assert pc.store.open == set()


@pytest.mark.parametrize("first", ["cancelled", "ok"])
async def test_on_always_asks_for_a_new_credential(
    pc: Pc, monkeypatch: pytest.MonkeyPatch, first: Literal["cancelled", "ok"]
) -> None:
    issued: list[str] = []

    async def issue(_self: object, _token: str) -> str:
        issued.append(f"{CREDENTIAL[:-1]}{len(issued)}")
        return issued[-1]

    monkeypatch.setattr(presence_http.HttpPrelogonCredentialApi, "issue", issue)
    await pc.turn(Elevator(ElevationResult(first)))
    elevator = Elevator()
    assert await pc.turn(elevator) == EXIT_OK
    # The API replaces one that was never used, so what is turned on is the last one issued.
    assert len(issued) == 2
    assert pc.store.blobs == [b"sealed:" + text[::-1].encode() for text in issued]
    assert elevator.runs == [(pc.script, ["-Lock", "prelogon-on", *LOCK, *HANDOFF])]


async def test_off_asks_once_and_needs_nothing_from_the_api(pc: Pc) -> None:
    pc.candidates = pc.credential = AssertionError("asked the API")
    elevator = Elevator()
    assert await pc.turn(elevator, on=False) == EXIT_OK
    assert await pc.turn(elevator, on=False) == EXIT_OK
    assert elevator.runs == [(pc.script, ["-Lock", "prelogon-off"])] * 2
    assert pc.store.blobs == []


@pytest.mark.parametrize("on", [True, False])
@pytest.mark.parametrize("script", SCRIPTS)
async def test_every_protected_script_is_checked(
    pc: Pc, script: str, on: bool, capsys: pytest.CaptureFixture[str]
) -> None:
    elevator = Elevator()
    assert await pc.turn(elevator, on=on, open_script=script) == EXIT_FAILURE
    assert await pc.turn(elevator, on=on, missing=script) == EXIT_FAILURE
    assert elevator.runs == []
    assert pc.store.blobs == []
    said = capsys.readouterr().err
    assert "aberto a outra conta" in said
    assert said.count("instale ou atualize antes") == 2


@pytest.mark.parametrize("on", [True, False])
async def test_a_copy_that_does_not_know_the_command_is_updated_first(
    pc: Pc, on: bool, capsys: pytest.CaptureFixture[str]
) -> None:
    pc.script.write_text("[ValidateSet('on', 'off')]", encoding="ascii")
    elevator = Elevator()
    assert await pc.turn(elevator, on=on) == EXIT_FAILURE
    assert elevator.runs == []
    assert "instale ou atualize antes" in capsys.readouterr().err


@pytest.mark.parametrize(
    ("candidates", "credential", "words"),
    [
        (None, CREDENTIAL, "não oferece"),
        (UnlockCandidatesError("a API não respondeu"), CREDENTIAL, "a API não respondeu"),
        (FOUND, PresenceApiError("sem resposta (HTTP 404)"), "HTTP 404"),
        (FOUND, OSError(5, "no pipe"), "passagem"),
        (FOUND, ConfigError("ele exige um endereço https da API"), "https"),
    ],
)
async def test_without_what_the_api_gives_nothing_is_requested(
    pc: Pc,
    candidates: UnlockCandidates | Exception | None,
    credential: str | Exception,
    words: str,
    capsys: pytest.CaptureFixture[str],
) -> None:
    pc.candidates, pc.credential = candidates, credential
    elevator = Elevator()
    assert await pc.turn(elevator) == EXIT_FAILURE
    assert elevator.runs == []
    said = capsys.readouterr().err
    assert words in said
    assert "Nada mudou neste PC" in said


@pytest.mark.parametrize(
    ("given", "passed"),
    [
        (("100.64.0.0/10",), "100.64.0.0/10"),
        (("10.8.0.0/24, 10.9.0.0/24", "10.8.0.0/24"), "10.8.0.0/24,10.9.0.0/24"),
        (("fd00:1::/64",), "fd00:1::/64"),
    ],
)
async def test_the_extra_ranges_go_as_one_value(
    pc: Pc, given: tuple[str, ...], passed: str
) -> None:
    elevator = Elevator()
    assert await pc.turn(elevator, ranges=given) == EXIT_OK
    assert elevator.runs[0][1][6:8] == ["-PrelogonRanges", passed]


@pytest.mark.parametrize(
    "given",
    [
        ("0.0.0.0/0",),
        ("8.8.8.0/24",),
        ("10.8.0.0/24,",),
        ("",),
        ("10.8.0.1/24",),
        ("casa",),
        tuple(f"10.8.{n}.0/24" for n in range(9)),
    ],
)
async def test_a_refused_range_stops_before_everything(
    pc: Pc, given: tuple[str, ...], capsys: pytest.CaptureFixture[str]
) -> None:
    elevator = Elevator()
    assert await pc.turn(elevator, ranges=given) == EXIT_FAILURE
    assert elevator.runs == []
    assert pc.store.blobs == []
    assert "Nada mudou neste PC" in capsys.readouterr().err


@pytest.mark.parametrize("on", [True, False])
@pytest.mark.parametrize(
    ("result", "code", "words"),
    [
        (ElevationResult("cancelled"), EXIT_DECLINED, "Nada mudou"),
        (ElevationResult("failed", 1), EXIT_FAILURE, "desktop-unlock.log"),
        (ElevationResult("failed", 6), EXIT_FAILURE, "prelogon-off"),
        (ElevationResult("failed", None), EXIT_FAILURE, "Não vi o fim"),
    ],
)
async def test_each_end_has_its_own_sentence(  # noqa: PLR0913, PLR0917
    pc: Pc,
    on: bool,
    result: ElevationResult,
    code: int,
    words: str,
    capsys: pytest.CaptureFixture[str],
) -> None:
    assert await pc.turn(Elevator(result), on=on) == code
    said = capsys.readouterr()
    assert words in said.out + said.err
    assert "Pronto" not in said.out
    assert pc.store.open == set()


@pytest.mark.parametrize(("state", "shown"), [("on", "ligado"), ("off", "desligado")])
async def test_giving_up_says_that_nothing_changed(
    pc: Pc, state: str, shown: str, capsys: pytest.CaptureFixture[str]
) -> None:
    pc.state = state
    assert await pc.turn(Elevator(ElevationResult("failed", 2))) == EXIT_DECLINED
    said = capsys.readouterr()
    assert said.out.splitlines()[-2:] == [
        "Sem confirmação na janela. Nada mudou neste PC.",
        f"Acesso antes de entrar no Windows: {shown}.",
    ]
    assert said.err == ""


async def test_the_credential_appears_nowhere(
    pc: Pc, caplog: pytest.LogCaptureFixture, capsys: pytest.CaptureFixture[str]
) -> None:
    caplog.set_level(logging.DEBUG)
    elevator = Elevator()
    await pc.turn(elevator)
    await pc.turn(elevator, on=False)
    said = capsys.readouterr()
    everything = said.out + said.err + caplog.text + repr(elevator.runs)
    assert CREDENTIAL not in everything
    assert "device-token" not in everything


async def test_the_handoff_ends_with_a_step_that_broke(pc: Pc) -> None:
    class Breaks(Elevator):
        def run(self, script: Path, arguments: list[str]) -> ElevationResult:
            raise RuntimeError("stopped")

    with pytest.raises(RuntimeError, match="stopped"):
        await pc.turn(Breaks())
    assert pc.store.open == set()


async def test_outside_windows_there_is_nothing_to_turn_on(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    elevator = Elevator()
    assert await pc.turn(elevator) == EXIT_FAILURE
    assert elevator.runs == []


def test_the_command_line_takes_the_state_and_the_ranges(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    asked: list[tuple[bool, list[str]]] = []

    async def switch(on: bool, ranges: list[str]) -> int:
        asked.append((on, ranges))
        return EXIT_DECLINED

    monkeypatch.setattr(secure_desktop_prelogon, "switch", switch)
    option = "--extra-range"
    for words in (
        ["prelogon-on"],
        ["prelogon-on", option, "10.8.0.0/24", option, "10.9.0.0/24"],
        ["prelogon-off"],
    ):
        assert main(["secure-desktop", *words]) == EXIT_DECLINED
    assert asked == [(True, []), (True, ["10.8.0.0/24", "10.9.0.0/24"]), (False, [])]
    for action in ("prelogon-off", "lock-on", "install"):
        with pytest.raises(SystemExit):
            main(["secure-desktop", action, option, "10.8.0.0/24"])
    assert option in capsys.readouterr().err
    assert len(asked) == 3


@pytest.mark.parametrize(
    ("state", "words"),
    [
        ("on", "ligado."),
        ("stopped", "ligado, mas o serviço está parado."),
        ("off", "desligado."),
        ("not_installed", "não instalado."),
        ("unknown", "estado desconhecido."),
    ],
)
def test_the_status_says_how_the_access_is(
    pc: Pc,
    state: str,
    words: str,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    pc.state = state
    monkeypatch.setattr(secure_desktop, "_service_state", lambda: "running")
    monkeypatch.setattr(secure_desktop, "_helper_change", lambda: None)
    assert secure_desktop.status() == EXIT_OK
    assert f"Acesso antes de entrar no Windows: {words}\n" in capsys.readouterr().out


class Registry:
    """`winreg` with one service key, or a failure to open it."""

    HKEY_LOCAL_MACHINE = 1

    def __init__(self, start: int | OSError) -> None:
        self.start = start
        self.asked: list[str] = []

    def OpenKey(self, root: int, path: str) -> Registry:  # noqa: N802
        assert root == self.HKEY_LOCAL_MACHINE
        self.asked.append(path)
        if isinstance(self.start, OSError):
            raise self.start
        return self

    def __enter__(self) -> Registry:
        return self

    def __exit__(self, *_: object) -> None:
        return None

    def QueryValueEx(self, _key: object, name: str) -> tuple[object, int]:  # noqa: N802
        assert name == "Start"
        return self.start, 4


@pytest.mark.parametrize(
    ("start", "service", "state"),
    [
        (2, "running", "on"),
        (2, "starting", "on"),
        (2, "stopped", "stopped"),
        (4, "stopped", "off"),
        (4, "running", "unknown"),
        (4, "unknown", "unknown"),
        (2, "unknown", "unknown"),
        (FileNotFoundError(), "not_installed", "not_installed"),
        (PermissionError(), "stopped", "unknown"),
    ],
)
def test_the_state_comes_from_the_start_type_and_the_service(
    start: int | OSError, service: str, state: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    registry = Registry(start)
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setitem(sys.modules, "winreg", registry)
    monkeypatch.setattr(prelogon_state, "query_state", lambda _name: service)
    assert prelogon_state.prelogon_state() == state
    assert registry.asked == [r"SYSTEM\CurrentControlSet\Services\UniOverPrelogon"]


def _install(monkeypatch: pytest.MonkeyPatch, states: list[str]) -> None:
    """`install` up to its request, with the access in each of `states`, one per reading."""
    step = ElevatedStep(Path("install-desktop.ps1"), ())

    async def prepared(_load: object) -> tuple[object, bool]:
        return step, False

    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(secure_desktop, "_install_step", prepared)
    monkeypatch.setattr(secure_desktop, "_with_digest", lambda given: given)
    monkeypatch.setattr(prelogon_state, "prelogon_state", lambda: states.pop(0))


@pytest.mark.parametrize(
    ("before", "after", "result", "told"),
    [
        ("on", "off", ElevationResult("ok", 0), True),
        ("stopped", "off", ElevationResult("ok", 0), True),
        ("on", "off", ElevationResult("failed", 5), True),
        ("on", "on", ElevationResult("cancelled"), False),
        ("on", "on", ElevationResult("failed", 1), False),
        ("off", "off", ElevationResult("ok", 0), False),
        ("not_installed", "off", ElevationResult("ok", 0), False),
    ],
)
async def test_an_installation_says_that_it_turned_the_access_off(  # noqa: PLR0913, PLR0917
    before: str,
    after: str,
    result: ElevationResult,
    told: bool,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _install(monkeypatch, [before, after])
    await secure_desktop.install(elevator=Elevator(result))
    said = capsys.readouterr().out
    assert ("uniover-agent secure-desktop prelogon-on" in said) is told
