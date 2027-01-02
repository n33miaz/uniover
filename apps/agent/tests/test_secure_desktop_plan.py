"""The desktop service step prepared for the only administrator request of the automatic install."""

import base64
import ctypes
import hashlib
import json
import re
import runpy
import sys
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import (
    elevated_inputs,
    prelogon_state,
    presence_elevation,
    presence_files,
    presence_pipe,
    secret_store_keyring,
)
from uniover_agent.adapters.presence_http import HttpPrelogonCredentialApi
from uniover_agent.adapters.unlock_candidates import UnlockCandidates, UnlockCandidatesError
from uniover_agent.composition import prelogon_credential, presence, secure_desktop
from uniover_agent.composition.system import EXIT_FAILURE, EXIT_OK
from uniover_agent.ports.presence import ElevationResult

INSTALLER = Path(__file__).resolve().parents[1] / "tools" / "install-windows.ps1"
MODULE = "uniover_agent.composition.secure_desktop"
LOCK_SCRIPTS = ("install-desktop.ps1", "install-presence.ps1", "unlock-trust.ps1")
SCRIPTS = (
    "install-desktop.ps1",
    "install-prelogon.ps1",
    "install-presence.ps1",
    "unlock-trust.ps1",
)
GIVEN = ("-PrelogonHandoff", "handoff", "-PrelogonApi", "https://a.test", "-PrelogonAgent", "pc")
DEFAULT_ELEVATOR = secure_desktop._default_elevator
REQUEST = prelogon_credential.request
KEYS = tuple(base64.b64encode(bytes([value]) * 32).decode() for value in (7, 200))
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


class Guard:
    """The guard of `%ProgramFiles%` with the answer of the test."""

    def __init__(self, answer: Callable[[Path], str | None]) -> None:
        self.refusal = answer


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    """An agent folder with every file the step pins."""
    root = tmp_path / "Jo\u00e3o d'\u00c1vila" / "app"
    names = ("uv.exe", "pyproject.toml", "uv.lock", "src/uniover_agent/main.py")
    for name in (*names, *(f"tools/{script}" for script in SCRIPTS)):
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(name, encoding="ascii")
    return root


@pytest.fixture
def checked(monkeypatch: pytest.MonkeyPatch, folder: Path) -> list[str]:
    """A PC without the service where every script passes; returns the scripts that were checked."""
    names: list[str] = []

    def accept(script: Path) -> str | None:
        names.append(script.name)
        return None

    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(presence_elevation, "script_refusal", accept)

    def installed(script: Path) -> str | None:
        """The answer that the test gives, at the moment, for the scripts of the agent folder."""
        return presence_elevation.script_refusal(script)

    monkeypatch.setattr(secure_desktop, "ProgramFileGuard", lambda: Guard(installed))
    monkeypatch.setattr(secure_desktop, "_service_state", lambda: "not_installed")
    monkeypatch.setattr(prelogon_state, "prelogon_state", lambda: "off")
    monkeypatch.setattr(secure_desktop, "_requester_sid", lambda: "S-1-5-21-1")
    monkeypatch.setattr(secure_desktop, "_default_elevator", lambda: pytest.fail("elevated"))
    monkeypatch.setattr(secure_desktop, "agent_source_dir", lambda: folder)
    monkeypatch.setattr(presence, "find_uv", lambda: str(folder / "uv.exe"))
    monkeypatch.setattr(presence, "_final_path", str)

    async def none(_store: object) -> tuple[str, ...]:
        return ()

    monkeypatch.setattr(prelogon_credential, "request", none)
    return names


@pytest.fixture
def discarded(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, ...]]:
    """The API gives the credential of the sign-in access; returns what was discarded."""
    gone: list[tuple[str, ...]] = []

    async def give(_store: object) -> tuple[str, ...]:
        return GIVEN

    monkeypatch.setattr(prelogon_credential, "request", give)
    monkeypatch.setattr(prelogon_credential, "discard", lambda _, values: gone.append(values))
    return gone


def _values(output: str) -> dict[str, Any]:
    """Reads the line the way the installer does: its own pattern."""
    pattern = re.search(r"-match '\(\?m\)(\^UNIOVER-DESKTOP=.*?\$)'", INSTALLER.read_text("ascii"))
    assert pattern
    line = re.search(pattern[1], output, re.MULTILINE)
    assert line
    values: dict[str, Any] = json.loads(base64.b64decode(line[1]))
    return values


async def test_the_plan_is_the_step_of_the_command_without_the_request(
    checked: list[str], folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    load = offers(UnlockCandidates("pc-casa", KEYS))
    assert await secure_desktop.plan(load=load) == EXIT_OK
    values = _values(capsys.readouterr().out)
    assert sorted(checked) == sorted(SCRIPTS)
    assert values["Source"] == str(folder)
    assert values["UnlockDevice"] == "pc-casa"
    assert values["UnlockKeys"] == ",".join(KEYS)

    recorder = Recorder()
    assert await secure_desktop.install(elevator=recorder, load=load) == EXIT_OK
    ((script, arguments),) = recorder.runs
    assert values.pop("Script") == str(script)
    assert values.pop("Hashes") == {
        name: hashlib.sha256((folder / "tools" / name).read_bytes()).hexdigest() for name in SCRIPTS
    }
    uv = folder / "uv.exe"
    assert values["InputsDigest"] == elevated_inputs.inputs_digest(folder, uv)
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
async def test_uninstall_runs_the_installed_script(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("ProgramW6432", str(tmp_path / "Programs"))
    recorder = Recorder()
    assert await secure_desktop.uninstall(elevator=recorder) == EXIT_OK
    script = tmp_path / "Programs/UniOver/desktop/app/tools/install-desktop.ps1"
    assert recorder.runs == [(script, ["-Action", "uninstall"])]


@pytest.mark.usefixtures("checked")
async def test_uninstall_opens_the_script_itself(monkeypatch: pytest.MonkeyPatch) -> None:
    opened: list[Path] = []

    def parameters(script: Path, _arguments: list[str]) -> str:
        opened.append(script)
        return ""

    shell_requests(monkeypatch)
    monkeypatch.setattr(presence_elevation, "build_parameters", parameters)
    await secure_desktop.uninstall()
    assert [script.name for script in opened] == ["install-desktop.ps1"]


@pytest.mark.usefixtures("checked")
async def test_uninstall_without_an_installed_copy_elevates_nothing_and_says_what_to_do(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def absent(_: Path) -> str | None:
        raise FileNotFoundError

    monkeypatch.setattr(secure_desktop, "ProgramFileGuard", lambda: Guard(absent))
    recorder = Recorder()
    ended = await secure_desktop.uninstall(elevator=recorder)
    assert (ended, recorder.runs) == (EXIT_FAILURE, [])
    said = capsys.readouterr()
    assert said.out == ""
    assert "`uniover-agent secure-desktop install`" in said.err
    assert "desinstalador" in said.err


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
async def test_the_sign_in_access_goes_in_the_same_request(
    discarded: list[tuple[str, ...]], capsys: pytest.CaptureFixture[str]
) -> None:
    assert await secure_desktop.plan(load=offers(None), prelogon=True) == EXIT_OK
    values = _values(capsys.readouterr().out)
    pairs = dict(zip(GIVEN[::2], GIVEN[1::2], strict=True))
    assert {f"-{key}": value for key, value in values.items()}.items() >= pairs.items()
    assert discarded == []  # the installer reads it and deletes it


@pytest.fixture
def issued(monkeypatch: pytest.MonkeyPatch, checked: list[str], tmp_path: Path) -> list[str]:
    """A paired PC with the real request; returns the calls to the API. The handoff goes to
    `tmp_path / "handoff"`."""
    assert checked == []
    calls: list[str] = []

    class Api(HttpPrelogonCredentialApi):
        async def issue(self, device_token: str) -> str:
            calls.append(device_token)
            return "credential"

    class Vault:
        def get(self, _agent: str) -> str:
            return "device"

    class Sealer:
        def seal(self, token: str) -> bytes:
            return token[::-1].encode()

    class Store:
        def write(self, blob: bytes) -> Path:
            path = tmp_path / "handoff"
            path.write_bytes(blob)
            return path

        def discard(self, path: Path) -> None:
            path.unlink()

    monkeypatch.setattr(prelogon_credential, "request", REQUEST)
    monkeypatch.setattr(prelogon_credential, "HttpPrelogonCredentialApi", Api)
    monkeypatch.setattr(prelogon_credential, "DpapiSealer", Sealer)
    monkeypatch.setattr(secret_store_keyring, "KeyringSecretStore", Vault)
    monkeypatch.setattr(presence_files, "TempHandoffStore", Store)
    monkeypatch.setenv("UNIOVER_API_URL", "https://api.example.test")
    monkeypatch.setenv("UNIOVER_AGENT_ID", "sala-pc")
    return calls


@pytest.mark.parametrize("chosen", [None, False, True])
async def test_the_plan_asks_for_the_credential_only_when_it_was_chosen(
    chosen: bool | None, issued: list[str], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    choice = {} if chosen is None else {"prelogon": chosen}
    assert await secure_desktop.plan(load=offers(None), **choice) == EXIT_OK
    said = capsys.readouterr()
    assert issued == (["device"] if chosen else [])
    assert (tmp_path / "handoff").exists() is bool(chosen)
    assert ("PrelogonHandoff" in _values(said.out)) is bool(chosen)
    assert said.err == ""


async def test_an_ordinary_installation_asks_for_no_credential_and_opens_no_pipe(
    issued: list[str], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    opened: list[bytes] = []

    class Pipes:
        def write(self, blob: bytes) -> Path:
            opened.append(blob)
            return Path("pipe")

        def discard(self, _path: Path) -> None: ...

    monkeypatch.setattr(presence_pipe, "PipeHandoffStore", Pipes)
    recorder = Recorder()
    assert await secure_desktop.install(elevator=recorder, load=offers(None)) == EXIT_OK
    assert (issued, opened) == ([], [])
    ((_, arguments),) = recorder.runs
    assert not any(argument.startswith("-Prelogon") for argument in arguments)
    assert capsys.readouterr().err == ""


async def test_an_invalid_address_leaves_the_plan_without_the_credential(
    issued: list[str], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("UNIOVER_API_URL", "https://[invalid")
    assert await secure_desktop.plan(load=offers(None), prelogon=True) == EXIT_OK
    said = capsys.readouterr()
    assert not any(name.startswith("Prelogon") for name in _values(said.out))
    assert "endereço" in said.err
    assert "invalid" not in said.err
    assert issued == []


def test_the_command_of_the_installer_says_whether_it_was_chosen(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: list[bool] = []

    async def plan(*, prelogon: bool) -> int:
        seen.append(prelogon)
        return EXIT_OK

    monkeypatch.setattr(secure_desktop, "plan", plan)
    assert secure_desktop.main([]) == EXIT_OK
    assert secure_desktop.main([secure_desktop.PRELOGON_SWITCH]) == EXIT_OK
    assert seen == [False, True]
    assert f"'{secure_desktop.PRELOGON_SWITCH}'" in INSTALLER.read_text("ascii")


@pytest.mark.usefixtures("checked")
async def test_the_credential_never_outlives_a_step_that_did_not_run(
    discarded: list[tuple[str, ...]], monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(*_: object) -> str:
        raise elevated_inputs.InputsError("changed")

    monkeypatch.setattr(elevated_inputs, "step_data", refuse)
    assert await secure_desktop.plan(load=offers(None), prelogon=True) == EXIT_FAILURE
    assert discarded == [GIVEN]


@pytest.mark.usefixtures("checked")
async def test_the_lock_works_on_a_copy_from_before_the_sign_in_access(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def old_copy(script: Path) -> str | None:
        return "ausente" if script.name == "install-prelogon.ps1" else None

    monkeypatch.setattr(presence_elevation, "script_refusal", old_copy)
    asked = shell_requests(monkeypatch)
    assert await secure_desktop.lock("off") == secure_desktop.EXIT_DECLINED
    assert "ShellExecuteExW" in asked


@pytest.mark.usefixtures("checked")
@pytest.mark.parametrize("open_script", LOCK_SCRIPTS)
async def test_the_lock_checks_every_script_of_the_protected_folder(open_script: str) -> None:
    def refuse(script: Path) -> str | None:
        return "aberto a outra conta" if script.name == open_script else None

    recorder = Recorder()
    ended = await secure_desktop.lock("off", elevator=recorder, guard=Guard(refuse))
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
    assert f"python -m {MODULE} @choice }}" in INSTALLER.read_text("ascii")
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.delitem(sys.modules, MODULE)
    with pytest.raises(SystemExit) as ended:
        runpy.run_module(MODULE, run_name="__main__")
    assert ended.value.code == EXIT_FAILURE
    assert "Windows" in capsys.readouterr().err


@pytest.mark.usefixtures("checked")
@pytest.mark.parametrize(
    ("code", "ended", "words"),
    [
        (elevated_inputs.EXIT_CHANGED, EXIT_FAILURE, "mudaram durante o pedido"),
        (elevated_inputs.EXIT_HELPER_LATE, EXIT_OK, "reinicie o PC"),
        (elevated_inputs.EXIT_PRELOGON_FAILED, EXIT_OK, "antes de entrar no Windows"),
        (1, EXIT_FAILURE, "A instala\u00e7\u00e3o n\u00e3o terminou"),
    ],
)
async def test_each_end_of_the_installation_has_its_own_sentence(
    code: int, ended: int, words: str, capsys: pytest.CaptureFixture[str]
) -> None:
    class Ends:
        def run(self, script: Path, arguments: list[str]) -> ElevationResult:
            return ElevationResult("failed", code)

    assert await secure_desktop.install(elevator=Ends(), load=offers(None)) == ended
    said = capsys.readouterr()
    assert words in said.out + said.err


@pytest.mark.usefixtures("checked")
async def test_without_a_digest_nothing_is_requested(
    folder: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    (folder / "uv.lock").unlink()
    recorder = Recorder()
    assert await secure_desktop.install(elevator=recorder, load=offers(None)) == EXIT_FAILURE
    assert await secure_desktop.plan(load=offers(None)) == EXIT_FAILURE
    assert recorder.runs == []
    assert "UNIOVER-DESKTOP" not in capsys.readouterr().out
