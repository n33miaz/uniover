"""Elevação do serviço de presença: o script só sobe com UAC se nenhum outro usuário pode trocá-lo.

Os casos de lógica rodam em qualquer sistema: a leitura da ACL e a chamada ao Windows são falsas e
só anotam o que aconteceu. Os de ACL de verdade rodam só no Windows, numa pasta temporária do teste.
"""

import base64
import ctypes
import json
import os
import re
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path, PureWindowsPath
from typing import Any, NamedTuple

import pytest

from uniover_agent import main as main_module
from uniover_agent.adapters import elevated_inputs, presence_elevation
from uniover_agent.adapters.fakes import FakeSecretStore
from uniover_agent.adapters.presence_elevation import ShellElevator
from uniover_agent.composition import presence
from uniover_agent.composition.system import EXIT_FAILURE, EXIT_NOT_PAIRED, EXIT_OK
from uniover_agent.config import Settings
from uniover_agent.ports.presence import ElevationResult, PresenceApiError

USER = "S-1-5-21-1-2-3-1001"
OTHER = "S-1-5-21-1-2-3-1002"
ADMINS = "S-1-5-32-544"
SYSTEM = "S-1-5-18"
TRUSTED_INSTALLER = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"
USERS = "S-1-5-32-545"
AUTHENTICATED = "S-1-5-11"
OWNER_RIGHTS = "S-1-3-4"
FULL = 0x1F01FF
MODIFY = 0x1301BF
READ_EXECUTE = 0x1200A9
ADD_SUBDIRECTORY = 0x4


class Security(NamedTuple):
    reparse: bool
    owner: str
    grants: tuple[tuple[str, int], ...]


SAFE = Security(False, ADMINS, ((USER, FULL), (ADMINS, FULL), (SYSTEM, FULL)))


class FakeFunction:
    def __init__(self, name: str, calls: list[str], result: int) -> None:
        self.name, self.calls, self.result = name, calls, result

    def __call__(self, *_args: Any) -> int:
        self.calls.append(self.name)
        return self.result


class FakeDll:
    """`shell32` e `kernel32`: o `ShellExecuteExW` só anota a chamada e responde "UAC recusado"."""

    def __init__(self, calls: list[str]) -> None:
        for name in ("ShellExecuteExW", "WaitForSingleObject", "GetExitCodeProcess", "CloseHandle"):
            setattr(self, name, FakeFunction(name, calls, 0))
        self.GetSystemDirectoryW = system_directory(WINDOWS_SYSTEM)


WINDOWS_SYSTEM = r"C:\Windows\system32"


def system_directory(answer: str, length: int | None = None) -> Any:
    """O `GetSystemDirectoryW` de mentira: grava `answer` e devolve o tamanho."""

    def get(buffer: Any, _size: int) -> int:
        buffer.value = answer
        return len(answer) if length is None else length

    return get


def elevate(
    monkeypatch: pytest.MonkeyPatch, script: Path, read: Callable[[Path], Security]
) -> tuple[str, list[str]]:
    calls: list[str] = []
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(ctypes, "WinDLL", lambda *_a, **_k: FakeDll(calls), raising=False)
    monkeypatch.setattr(ctypes, "get_last_error", lambda: 1223, raising=False)
    monkeypatch.setattr(presence_elevation, "_read_security", read, raising=False)
    monkeypatch.setattr(presence_elevation, "_current_user_sid", lambda: USER, raising=False)
    return ShellElevator().run(script, ["-Action", "install"]).outcome, calls


def reader(changes: dict[Path, Security]) -> Callable[[Path], Security]:
    known = {Path(os.path.abspath(path)): value for path, value in changes.items()}
    return lambda path: known.get(Path(os.path.abspath(path)), SAFE)


def script_in(tmp_path: Path) -> Path:
    script = tmp_path / "UniOver" / "app" / "tools" / "install-presence.ps1"
    script.parent.mkdir(parents=True, exist_ok=True)
    script.write_text("exit 0\n", encoding="ascii")
    return script


def test_a_script_only_this_account_and_the_system_can_change_is_elevated(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    script = script_in(tmp_path)
    # Como a raiz do disco: dono TrustedInstaller, Usuários leem e Usuários autenticados só criam
    # pastas novas.
    root = Security(
        False,
        TRUSTED_INSTALLER,
        ((ADMINS, FULL), (USERS, READ_EXECUTE), (AUTHENTICATED, ADD_SUBDIRECTORY)),
    )
    read = reader({script.parents[3]: root, script: Security(False, USER, SAFE.grants)})
    outcome, calls = elevate(monkeypatch, script, read)
    assert calls[0] == "ShellExecuteExW"
    assert outcome == "cancelled"


def test_elevated_powershell_does_not_start_in_the_script_folder(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    script = script_in(tmp_path)
    seen: list[str] = []
    lines: list[str] = []

    def capture(request: Any) -> int:
        seen.append(request._obj.lpDirectory)
        lines.append(request._obj.lpParameters)
        return 0

    calls: list[str] = []
    dll = FakeDll(calls)
    setattr(dll, "ShellExecuteExW", capture)  # noqa: B010
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(ctypes, "WinDLL", lambda *_a, **_k: dll, raising=False)
    monkeypatch.setattr(ctypes, "get_last_error", lambda: 1223, raising=False)
    monkeypatch.setattr(presence_elevation, "_read_security", lambda _p: SAFE, raising=False)
    monkeypatch.setattr(presence_elevation, "_current_user_sid", lambda: USER, raising=False)
    ShellElevator().run(script, ["-Action", "install"])
    assert seen == [str(presence_elevation.powershell_path().parent)]
    assert seen != [str(script.parent)]
    # Só cópias conferidas rodam elevadas: a pasta do usuário nunca é o script do PowerShell.
    assert "-File" not in lines[0]
    assert str(script) not in lines[0]
    # A trava é a exceção: o script dela já está numa pasta em que só administradores escrevem.
    ShellElevator(in_place=True).run(script, ["-Lock", "off"])
    assert "-File" in lines[1]
    assert str(script) in lines[1]


@pytest.mark.parametrize(
    ("where", "security"),
    [
        ("script", Security(True, USER, SAFE.grants)),
        ("ancestor", Security(True, USER, SAFE.grants)),
        ("script", Security(False, USER, (*SAFE.grants, (USERS, 0x2)))),
        ("script", Security(False, USER, (*SAFE.grants, (OTHER, 0x40000000)))),
        ("script", Security(False, OTHER, SAFE.grants)),
        ("ancestor", Security(False, ADMINS, (*SAFE.grants, (AUTHENTICATED, MODIFY)))),
        ("ancestor", Security(False, ADMINS, (*SAFE.grants, (OTHER, 0x40000)))),
        ("ancestor", Security(False, OTHER, SAFE.grants)),
    ],
    ids=[
        "script-link",
        "ancestor-link",
        "users-write-script",
        "other-generic-write-script",
        "other-owns-script",
        "authenticated-modify-ancestor",
        "other-write-dac-ancestor",
        "other-owns-ancestor",
    ],
)
def test_elevation_refuses_a_script_other_users_can_change(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, where: str, security: Security
) -> None:
    script = script_in(tmp_path)
    target = script if where == "script" else script.parents[2]
    outcome, calls = elevate(monkeypatch, script, reader({target: security}))
    assert "ShellExecuteExW" not in calls  # nenhum pedido de UAC
    assert outcome == "failed"


CAPABILITY = "S-1-15-3-1024-1065365936-1281604716-3511738428-1654721687-432734479"
APP_PACKAGE = "S-1-15-2-1"


@pytest.mark.parametrize("sid", [CAPABILITY, APP_PACKAGE], ids=["capability", "app-package"])
@pytest.mark.parametrize("where", ["script", "ancestor"])
def test_a_capability_sid_with_full_control_does_not_block_the_elevation(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, sid: str, where: str
) -> None:
    # O AppData\Local concede controle total a um SID de capacidade (S-1-15-*): ele só existe em
    # processos de pacote e não dá acesso a outra conta.
    script = script_in(tmp_path)
    target = script if where == "script" else script.parents[2]
    security = Security(False, USER, (*SAFE.grants, (sid, FULL)))
    outcome, calls = elevate(monkeypatch, script, reader({target: security}))
    assert calls[0] == "ShellExecuteExW"
    assert outcome == "cancelled"


@pytest.mark.parametrize(
    "sid",
    [
        OTHER,
        USERS,
        AUTHENTICATED,
        "S-1-5-15-1-2-3",  # lembra S-1-15, mas é outra autoridade
        "S-1-150-3-1",
        "S-1-1-0",
    ],
)
def test_sids_that_only_look_like_a_capability_are_still_refused(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, sid: str
) -> None:
    script = script_in(tmp_path)
    security = Security(False, USER, (*SAFE.grants, (sid, FULL)))
    outcome, calls = elevate(monkeypatch, script, reader({script.parents[2]: security}))
    assert "ShellExecuteExW" not in calls
    assert outcome == "failed"


def test_a_capability_sid_that_owns_the_path_is_still_refused(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # O dono troca a ACL: capacidade como dono não é confiável.
    script = script_in(tmp_path)
    security = Security(False, CAPABILITY, SAFE.grants)
    outcome, calls = elevate(monkeypatch, script, reader({script.parents[2]: security}))
    assert "ShellExecuteExW" not in calls
    assert outcome == "failed"


@pytest.mark.parametrize("owner", [USER, ADMINS], ids=["this-account", "admins"])
@pytest.mark.parametrize("where", ["script", "ancestor"])
def test_owner_rights_is_trusted_when_the_owner_is(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, owner: str, where: str
) -> None:
    # S-1-3-4 (OWNER RIGHTS) só vale para o dono do objeto: com dono confiável, não abre nada.
    script = script_in(tmp_path)
    target = script if where == "script" else script.parents[2]
    security = Security(False, owner, (*SAFE.grants, (OWNER_RIGHTS, FULL)))
    outcome, calls = elevate(monkeypatch, script, reader({target: security}))
    assert calls[0] == "ShellExecuteExW"
    assert outcome == "cancelled"


@pytest.mark.parametrize("where", ["script", "ancestor"])
def test_owner_rights_is_refused_when_another_account_owns_the_path(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, where: str
) -> None:
    script = script_in(tmp_path)
    target = script if where == "script" else script.parents[2]
    security = Security(False, OTHER, (*SAFE.grants, (OWNER_RIGHTS, FULL)))
    outcome, calls = elevate(monkeypatch, script, reader({target: security}))
    assert "ShellExecuteExW" not in calls
    assert outcome == "failed"
    refusal = presence_elevation.script_refusal(script)
    assert refusal is not None
    assert OTHER in refusal


def test_elevation_refuses_when_an_acl_cannot_be_read(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    def broken(_path: Path) -> Security:
        raise OSError(5, "acesso negado")

    outcome, calls = elevate(monkeypatch, script_in(tmp_path), broken)
    assert "ShellExecuteExW" not in calls
    assert outcome == "failed"


# ---------------------------------------------------------------------------------------------
# O passo entregue ao instalador, que o leva no pedido dele
# ---------------------------------------------------------------------------------------------

INSTALLER = Path(__file__).resolve().parents[1] / "tools" / "install-windows.ps1"
TOKEN = "uo_prs_" + "c" * 43
DEVICE = "device-token-de-teste"


class Api:
    def __init__(self, failure: Exception | None = None) -> None:
        self.failure = failure

    async def issue(self, device_token: str) -> str:
        if self.failure:
            raise self.failure
        return TOKEN

    async def revoke(self, device_token: str) -> None:
        raise NotImplementedError


class Sealer:
    def seal(self, token: str) -> bytes:
        return b"sealed"


class Handoff:
    def __init__(self, path: Path) -> None:
        self.path = path

    def write(self, blob: bytes) -> Path:
        self.path.write_bytes(blob)
        return self.path

    def discard(self, path: Path) -> None:
        path.unlink()


class Recorder:
    def __init__(self) -> None:
        self.runs: list[tuple[Path, list[str]]] = []

    def run(self, script: Path, arguments: list[str]) -> ElevationResult:
        self.runs.append((script, arguments))
        return ElevationResult("ok", 0)


@pytest.fixture
def agent(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    folder = tmp_path / "agent folder"
    names = ("uv.exe", "pyproject.toml", "uv.lock", "src/uniover_agent/main.py")
    for name in (*names, "tools/install-presence.ps1"):
        (folder / name).parent.mkdir(parents=True, exist_ok=True)
        (folder / name).write_text(name, encoding="ascii")
    monkeypatch.setattr(presence, "is_windows", lambda: True)
    monkeypatch.setattr(presence, "agent_source_dir", lambda: folder)
    monkeypatch.setattr(presence, "find_uv", lambda: str(folder / "uv.exe"))
    monkeypatch.setattr(presence, "_default_elevator", lambda **_: pytest.fail("elevated"))
    monkeypatch.setattr(presence, "_default_api", lambda *_: Api())
    monkeypatch.setattr(presence, "DpapiSealer", Sealer)
    for store in ("TempHandoffStore", "PipeHandoffStore"):
        monkeypatch.setattr(presence, store, lambda: Handoff(tmp_path / "handoff.bin"))
    monkeypatch.setattr(presence_elevation, "script_refusal", lambda _script: None)
    return folder


def paired(
    api_url: str = "https://api.example.test", *, allow_insecure: bool = False
) -> tuple[Settings, FakeSecretStore]:
    store = FakeSecretStore()
    store.set("sala-pc", DEVICE)
    return Settings(api_url=api_url, agent_id="sala-pc", allow_insecure=allow_insecure), store


def planned(output: str) -> dict[str, Any]:
    """Reads the line the way the installer does: its own pattern."""
    text = INSTALLER.read_text("ascii")
    pattern = re.search(r"-match '\(\?m\)(\^UNIOVER-PRESENCE=.*?\$)'", text)
    assert pattern
    line = re.search(pattern[1], output, re.MULTILINE)
    assert line
    values: dict[str, Any] = json.loads(base64.b64decode(line[1]))
    return values


async def test_the_plan_is_the_step_of_the_command_without_the_request(
    agent: Path, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    handoff = Handoff(tmp_path / "handoff.bin")
    assert await presence.plan(*paired()) == EXIT_OK
    said = capsys.readouterr()
    values = planned(said.out)
    # The installer discards it once the request ends; only the path goes in the line.
    assert handoff.path.read_bytes() == b"sealed"
    assert not any(secret in said.out + said.err for secret in (TOKEN, DEVICE, "sealed"))
    assert not any(secret in json.dumps(values) for secret in (TOKEN, DEVICE, "sealed"))

    recorder = Recorder()
    assert await presence.install(*paired(), elevator=recorder) == EXIT_OK
    assert not handoff.path.exists()
    ((script, arguments),) = recorder.runs
    assert values.pop("Script") == str(script)
    assert list(values.pop("Hashes")) == ["install-presence.ps1"]
    assert values["InputsDigest"] == elevated_inputs.inputs_digest(agent)
    assert [part for name, value in values.items() for part in (f"-{name}", value)] == arguments


@pytest.mark.usefixtures("agent")
async def test_a_local_api_keeps_its_switch_in_the_plan(
    capsys: pytest.CaptureFixture[str],
) -> None:
    settings, store = paired("http://localhost:8080", allow_insecure=True)
    assert await presence.plan(settings, store) == EXIT_OK
    assert planned(capsys.readouterr().out)["AllowInsecure"] is True


@pytest.mark.parametrize("problem", ["script", "digest", "hash", "api", "unpaired"])
async def test_without_a_plan_no_handoff_stays(
    agent: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    problem: str,
) -> None:
    settings, store = paired()
    if problem == "script":
        monkeypatch.setattr(presence_elevation, "script_refusal", lambda _script: "aberto a outro")
    elif problem == "digest":
        (agent / "uv.lock").unlink()
    elif problem == "hash":
        (agent / "tools" / "install-presence.ps1").unlink()
    elif problem == "unpaired":
        store = FakeSecretStore()
    elif problem == "api":
        api = Api(PresenceApiError("fora do ar"))
        monkeypatch.setattr(presence, "_default_api", lambda *_: api)
    code = await presence.plan(settings, store)
    assert code == (EXIT_NOT_PAIRED if problem == "unpaired" else EXIT_FAILURE)
    said = capsys.readouterr()
    assert said.out == ""
    assert said.err
    assert not (tmp_path / "handoff.bin").exists()


def test_the_command_the_installer_runs_is_the_plan(monkeypatch: pytest.MonkeyPatch) -> None:
    assert "uniover-agent presence plan }" in INSTALLER.read_text("ascii")
    seen: list[Settings] = []

    async def plan(settings: Settings, _store: object) -> int:
        seen.append(settings)
        return 7

    monkeypatch.setattr(presence, "plan", plan)
    assert main_module.main(["presence", "plan"], secrets=FakeSecretStore()) == 7
    assert len(seen) == 1


# ---------------------------------------------------------------------------------------------
# ACL de verdade (Windows)
# ---------------------------------------------------------------------------------------------

POWERSHELL = PureWindowsPath(WINDOWS_SYSTEM, "WindowsPowerShell", "v1.0", "powershell.exe")


def test_the_shell_path_comes_from_windows_and_not_from_the_environment(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("SystemRoot", str(tmp_path))
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(ctypes, "WinDLL", lambda *_a, **_k: FakeDll([]), raising=False)
    assert PureWindowsPath(str(presence_elevation.powershell_path())) == POWERSHELL


def test_other_platforms_get_a_fixed_shell_path(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("SystemRoot", str(tmp_path))
    monkeypatch.setattr(sys, "platform", "linux")
    assert PureWindowsPath(str(presence_elevation.powershell_path())) == POWERSHELL


@pytest.mark.parametrize("length", [0, 260, 400])
def test_nothing_is_elevated_when_windows_does_not_give_the_system_folder(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    length: int,
) -> None:
    calls: list[str] = []
    dll = FakeDll(calls)
    setattr(dll, "GetSystemDirectoryW", system_directory("", length))  # noqa: B010
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(ctypes, "WinDLL", lambda *_a, **_k: dll, raising=False)
    monkeypatch.setattr(ctypes, "get_last_error", lambda: 0, raising=False)
    monkeypatch.setattr(presence_elevation, "_read_security", lambda _p: SAFE, raising=False)
    monkeypatch.setattr(presence_elevation, "_current_user_sid", lambda: USER, raising=False)
    result = ShellElevator().run(script_in(tmp_path), ["-Action", "install"])
    assert result.outcome == "failed"
    assert "ShellExecuteExW" not in calls
    assert "pasta do sistema" in capsys.readouterr().err


windows_only = pytest.mark.skipif(sys.platform != "win32", reason="ACL e junção só no Windows")


def icacls(*arguments: str) -> None:
    subprocess.run(["icacls", *arguments], check=True, capture_output=True)  # noqa: S603, S607


def protected_folder(tmp_path: Path) -> Path:
    """Pasta só desta conta, dos Administradores e do SYSTEM (nada herdado da pasta temporária)."""
    folder = tmp_path / "protegida"
    folder.mkdir()
    user = presence_elevation._current_user_sid()
    grants = [f"*{sid}:(OI)(CI)F" for sid in (user, ADMINS, SYSTEM)]
    icacls(str(folder), "/inheritance:r", "/grant:r", *grants)
    return folder


@windows_only
def test_the_real_windows_answers_with_its_own_shell(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("SystemRoot", str(tmp_path))
    path = presence_elevation.powershell_path()
    assert path.is_file()
    assert not path.is_relative_to(tmp_path)


@windows_only
def test_a_script_everyone_can_modify_is_refused_by_its_real_acl(tmp_path: Path) -> None:
    script = protected_folder(tmp_path) / "install-presence.ps1"
    script.write_text("exit 0", encoding="ascii")
    before = presence_elevation.script_refusal(script)
    # Só uma pasta acima (o TEMP) poderia recusar: o script em si está fechado.
    assert before is None or str(script) not in before
    icacls(str(script), "/grant", "*S-1-1-0:(M)")
    after = presence_elevation.script_refusal(script)
    assert after is not None
    assert str(script) in after


@windows_only
def test_owner_rights_on_a_script_this_account_owns_is_accepted(tmp_path: Path) -> None:
    script = protected_folder(tmp_path) / "install-presence.ps1"
    script.write_text("exit 0", encoding="ascii")
    icacls(str(script), "/grant", f"*{OWNER_RIGHTS}:(F)")
    refusal = presence_elevation.script_refusal(script)
    assert refusal is None or str(script) not in refusal


@windows_only
def test_a_script_reached_through_a_junction_is_refused(tmp_path: Path) -> None:
    import _winapi  # noqa: PLC0415 - só existe no Windows

    real = protected_folder(tmp_path) / "real"
    real.mkdir()
    (real / "install-presence.ps1").write_text("exit 0", encoding="ascii")
    link = tmp_path / "atalho"
    _winapi.CreateJunction(str(real), str(link))
    refusal = presence_elevation.script_refusal(link / "install-presence.ps1")
    assert refusal is not None
    assert str(link) in refusal


@windows_only
@pytest.mark.parametrize("dangling", [True, False], ids=["sem-destino", "com-destino"])
def test_nothing_behind_a_junction_is_touched(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, dangling: bool
) -> None:
    import _winapi  # noqa: PLC0415 - só existe no Windows

    real = tmp_path / "real"
    (real / "tools").mkdir(parents=True)
    script = tmp_path / "atalho" / "tools" / "install-presence.ps1"
    _winapi.CreateJunction(str(real), str(tmp_path / "atalho"))
    if dangling:
        (real / "tools").rmdir()
        real.rmdir()
    else:
        script.write_text("exit 0", encoding="ascii")
    touched: list[Path] = []
    real_lstat, real_read = os.lstat, presence_elevation._read_security

    def lstat(path: Any, **options: Any) -> os.stat_result:
        touched.append(Path(path))
        return real_lstat(path, **options)

    def read(path: Path) -> presence_elevation.PathSecurity:
        touched.append(path)
        return real_read(path)

    monkeypatch.setattr(os, "lstat", lstat)
    monkeypatch.setattr(presence_elevation, "_read_security", read)
    refusal = presence_elevation.script_refusal(script)
    monkeypatch.undo()
    assert refusal == f"'{tmp_path / 'atalho'}' é um link"
    assert script not in touched
    assert script.parent not in touched


@windows_only
def test_the_permissions_of_a_junction_are_never_asked(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    import _winapi  # noqa: PLC0415 - só existe no Windows

    # O GetNamedSecurityInfoW seguiria a junção.
    real = tmp_path / "real"
    real.mkdir()
    _winapi.CreateJunction(str(real), str(tmp_path / "atalho"))
    calls: list[str] = []
    monkeypatch.setattr(ctypes, "WinDLL", lambda name, **_k: calls.append(name))
    security = presence_elevation._read_security(tmp_path / "atalho")
    assert security.reparse
    assert calls == []


@windows_only
def test_a_missing_folder_without_links_still_names_the_script(tmp_path: Path) -> None:
    script = tmp_path / "sumiu" / "tools" / "install-presence.ps1"
    refusal = presence_elevation.script_refusal(script)
    assert refusal is not None
    assert refusal.startswith(f"não consegui ler as permissões de '{script}' (")
    assert refusal.count("install-presence.ps1") == 2  # o erro também é o do script
