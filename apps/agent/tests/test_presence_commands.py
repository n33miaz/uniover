"""Comandos `presence install | uninstall | status` e a entrada do serviço."""

import importlib.metadata
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from uniover_agent import main as main_module
from uniover_agent.adapters import elevated_inputs, presence_elevation
from uniover_agent.adapters.fakes import FakeSecretStore
from uniover_agent.composition import presence as presence_module
from uniover_agent.composition import secure_desktop
from uniover_agent.composition.system import EXIT_FAILURE, EXIT_NOT_PAIRED, EXIT_OK
from uniover_agent.config import Settings
from uniover_agent.main import main
from uniover_agent.ports.presence import ElevationResult

AGENT_ID = "sala-pc"
DEVICE = "device-token-de-teste"
TOKEN = "uo_prs_" + "c" * 43


class FakeApi:
    def __init__(self) -> None:
        self.calls: list[str] = []

    async def issue(self, device_token: str) -> str:
        self.calls.append("issue")
        return TOKEN

    async def revoke(self, device_token: str) -> None:
        self.calls.append("revoke")


class FakeElevator:
    def __init__(self, outcome: str) -> None:
        self.outcome = outcome
        self.arguments: list[str] = []
        self.script: Path | None = None

    def run(self, script: Path, arguments: list[str]) -> ElevationResult:
        self.script, self.arguments = script, arguments
        return ElevationResult(self.outcome, 0 if self.outcome == "ok" else None)  # type: ignore[arg-type]


class InstalledCopies:
    """The guard of `%ProgramFiles%`: `answers` by the folder of a service; the others are fine."""

    def __init__(self, **answers: str | OSError) -> None:
        self.answers = answers

    def refusal(self, path: Path) -> str | None:
        answer = self.answers.get(path.parents[2].name)
        if isinstance(answer, OSError):
            raise answer
        return answer


class FakeSealer:
    def seal(self, token: str) -> bytes:
        return b"sealed"


class FakeHandoff:
    def __init__(self) -> None:
        self.discarded = 0

    def write(self, blob: bytes) -> Path:
        return Path("handoff.bin")

    def discard(self, path: Path) -> None:
        self.discarded += 1


def agent_folder(root: Path) -> Path:
    """A folder with the files whose digest goes with the installation."""
    for name in ("uv.exe", "pyproject.toml", "uv.lock", "src/uniover_agent/main.py"):
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(name, encoding="ascii")
    return root


@pytest.fixture
def on_windows(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    folder = agent_folder(tmp_path / "agent folder")
    monkeypatch.setattr(presence_module, "is_windows", lambda: True)
    monkeypatch.setattr(presence_module, "agent_source_dir", lambda: folder)
    monkeypatch.setattr(presence_module, "find_uv", lambda: str(folder / "uv.exe"))
    monkeypatch.setenv("ProgramW6432", str(tmp_path / "Programs"))
    monkeypatch.setattr(secure_desktop, "ProgramFileGuard", InstalledCopies)
    return folder


def paired() -> tuple[Settings, FakeSecretStore]:
    store = FakeSecretStore()
    store.set(AGENT_ID, DEVICE)
    return Settings(api_url="https://api.exemplo.com", agent_id=AGENT_ID), store


async def test_install_passes_paths_and_ids_but_never_a_token(
    on_windows: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    settings, store = paired()
    elevator, api, handoff = FakeElevator("ok"), FakeApi(), FakeHandoff()
    code = await presence_module.install(
        settings, store, api=api, elevator=elevator, sealer=FakeSealer(), handoff=handoff
    )
    assert code == EXIT_OK
    arguments = elevator.arguments
    assert arguments[:2] == ["-Action", "install"]
    assert arguments[arguments.index("-AgentId") + 1] == AGENT_ID
    assert arguments[arguments.index("-ApiUrl") + 1] == "https://api.exemplo.com"
    uv = on_windows / "uv.exe"
    assert arguments[arguments.index("-Uv") + 1] == str(uv.resolve())
    digest = elevated_inputs.inputs_digest(on_windows, uv)
    assert arguments[arguments.index("-InputsDigest") + 1] == digest
    assert "-AllowInsecure" not in arguments
    assert arguments[-2:] == ["-Handoff", "handoff.bin"]
    assert not any(DEVICE in a or TOKEN in a for a in arguments)
    assert handoff.discarded == 1
    out = capsys.readouterr()
    assert TOKEN not in out.out + out.err
    assert DEVICE not in out.out + out.err


@pytest.mark.usefixtures("on_windows")
async def test_install_refused_uac_says_nothing_changed(capsys: pytest.CaptureFixture[str]) -> None:
    settings, store = paired()
    code = await presence_module.install(
        settings,
        store,
        api=FakeApi(),
        elevator=FakeElevator("cancelled"),
        sealer=FakeSealer(),
        handoff=FakeHandoff(),
    )
    assert code == presence_module.EXIT_DECLINED
    assert "Nada mudou" in capsys.readouterr().out


@pytest.mark.usefixtures("on_windows")
async def test_install_needs_pairing() -> None:
    elevator = FakeElevator("ok")
    code = await presence_module.install(
        Settings(api_url="https://api.exemplo.com", agent_id=AGENT_ID),
        FakeSecretStore(),
        api=FakeApi(),
        elevator=elevator,
    )
    assert code == EXIT_NOT_PAIRED
    assert elevator.arguments == []


@pytest.mark.usefixtures("on_windows")
async def test_install_without_uv_does_not_ask_for_elevation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(presence_module, "find_uv", lambda: None)
    settings, store = paired()
    api, elevator = FakeApi(), FakeElevator("ok")
    assert (
        await presence_module.install(settings, store, api=api, elevator=elevator) == EXIT_FAILURE
    )
    assert api.calls == []
    assert elevator.arguments == []


async def test_install_outside_windows_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(presence_module, "is_windows", lambda: False)
    settings, store = paired()
    api = FakeApi()
    assert await presence_module.install(settings, store, api=api) == EXIT_FAILURE
    assert await presence_module.uninstall(settings, lambda: store, api=api) == EXIT_FAILURE
    assert api.calls == []


@pytest.mark.usefixtures("on_windows")
async def test_uninstall_removes_then_revokes() -> None:
    settings, store = paired()
    api, elevator = FakeApi(), FakeElevator("ok")
    assert (
        await presence_module.uninstall(settings, lambda: store, api=api, elevator=elevator)
        == EXIT_OK
    )
    assert elevator.arguments[:2] == ["-Action", "uninstall"]
    assert api.calls == ["revoke"]


MISSING = FileNotFoundError()


@pytest.mark.usefixtures("on_windows")
@pytest.mark.parametrize(
    ("answers", "service"),
    [
        ({}, "presence"),
        # A service installed before it kept its own script leaves through the other copy.
        ({"presence": MISSING}, "desktop"),
        ({"presence": "aberto a outra conta"}, "desktop"),
    ],
)
async def test_uninstall_runs_the_installed_script(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    answers: dict[str, str | OSError],
    service: str,
) -> None:
    monkeypatch.setattr(secure_desktop, "ProgramFileGuard", lambda: InstalledCopies(**answers))
    elevator = FakeElevator("ok")
    assert await presence_module.uninstall(None, None, elevator=elevator) == EXIT_OK
    tools = tmp_path / "Programs" / "UniOver" / service / "app" / "tools"
    assert elevator.script == tools / "install-presence.ps1"
    assert elevator.arguments == ["-Action", "uninstall"]


@pytest.mark.usefixtures("on_windows")
@pytest.mark.parametrize("answer", [MISSING, PermissionError(), "aberto a outra conta"])
async def test_uninstall_without_a_trusted_copy_elevates_nothing_and_says_what_to_do(
    answer: str | OSError, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    guard = InstalledCopies(presence=answer, desktop=answer)
    monkeypatch.setattr(secure_desktop, "ProgramFileGuard", lambda: guard)
    settings, store = paired()
    api, elevator = FakeApi(), FakeElevator("ok")
    code = await presence_module.uninstall(settings, lambda: store, api=api, elevator=elevator)
    assert code == EXIT_FAILURE
    assert (elevator.script, api.calls) == (None, [])
    said = capsys.readouterr()
    assert said.out == ""
    assert "`uniover-agent presence install`" in said.err
    assert "desinstalador" in said.err
    if isinstance(answer, str):
        assert answer in said.err


@pytest.mark.usefixtures("on_windows")
async def test_uninstall_runs_the_script_in_place(monkeypatch: pytest.MonkeyPatch) -> None:
    asked: list[dict[str, bool]] = []

    def elevator(**options: bool) -> FakeElevator:
        asked.append(options)
        return FakeElevator("ok")

    monkeypatch.setattr(presence_elevation, "ShellElevator", elevator)
    assert await presence_module.uninstall(None, None) == EXIT_OK
    assert asked == [{"in_place": True}]


@pytest.mark.usefixtures("on_windows")
async def test_uninstall_works_even_when_the_pc_is_no_longer_paired() -> None:
    elevator = FakeElevator("ok")
    code = await presence_module.uninstall(Settings(), FakeSecretStore, elevator=elevator)
    assert code == EXIT_OK
    assert elevator.arguments[:2] == ["-Action", "uninstall"]


@pytest.mark.usefixtures("on_windows")
async def test_uninstall_refused_uac_keeps_everything() -> None:
    settings, store = paired()
    api = FakeApi()
    code = await presence_module.uninstall(
        settings, lambda: store, api=api, elevator=FakeElevator("cancelled")
    )
    assert code == presence_module.EXIT_DECLINED
    assert api.calls == []


def link_folder(link: Path, target: Path) -> None:
    if sys.platform == "win32":
        subprocess.run(  # noqa: S603 - o cmd do sistema, só para criar a junção do teste
            ["cmd", "/c", "mklink", "/J", str(link), str(target)],  # noqa: S607
            capture_output=True,
            check=True,
        )
    else:
        link.symlink_to(target, target_is_directory=True)


@pytest.mark.usefixtures("on_windows")
async def test_install_passes_the_real_paths_behind_links_and_no_log_path(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # O passo elevado recusa links: o atalho do winget para o `uv` chega como o arquivo de verdade.
    real = tmp_path / "real"
    (real / "uv").mkdir(parents=True)
    (real / "uv" / "uv.exe").write_bytes(b"")
    agent_folder(real / "agent")
    link_folder(tmp_path / "link", real)
    linked_uv = str(tmp_path / "link" / "uv" / "uv.exe")
    monkeypatch.setattr(presence_module, "find_uv", lambda: linked_uv)
    monkeypatch.setattr(presence_module, "agent_source_dir", lambda: tmp_path / "link" / "agent")
    settings, store = paired()
    elevator = FakeElevator("ok")
    code = await presence_module.install(
        settings,
        store,
        api=FakeApi(),
        elevator=elevator,
        sealer=FakeSealer(),
        handoff=FakeHandoff(),
    )
    assert code == EXIT_OK
    arguments = elevator.arguments
    assert arguments[arguments.index("-Source") + 1] == str((real / "agent").resolve())
    assert arguments[arguments.index("-Uv") + 1] == str((real / "uv" / "uv.exe").resolve())
    assert "-LogFile" not in arguments


def test_find_uv_uses_the_path_noted_by_the_installer(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from uniover_agent.adapters import installation  # noqa: PLC0415

    monkeypatch.delenv("UV", raising=False)
    monkeypatch.setattr(shutil, "which", lambda _: None)
    monkeypatch.setattr(installation, "installation_base", lambda: tmp_path)
    monkeypatch.setattr(Path, "home", lambda: tmp_path / "home")
    uv = tmp_path / "ferramentas" / "uv.exe"
    uv.parent.mkdir()
    uv.write_bytes(b"")
    (tmp_path / "runtime").mkdir()
    (tmp_path / "runtime" / "uv-path.txt").write_text(f"{uv}\n", encoding="utf-8")
    assert presence_module.find_uv() == str(uv)


def test_service_version_reads_the_copied_pyproject(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    def not_installed(name: str) -> str:
        raise importlib.metadata.PackageNotFoundError(name)

    monkeypatch.setattr(importlib.metadata, "version", not_installed)
    package = tmp_path / "app" / "uniover_agent"
    package.mkdir(parents=True)
    assert presence_module.service_version(package) == "0.0.0"
    pyproject = tmp_path / "app" / "pyproject.toml"
    pyproject.write_text('[project]\nversion = "1.2.3"\n', encoding="utf-8")
    assert presence_module.service_version(package) == "1.2.3"
    pyproject.write_text('[project]\nversion = "1 2; drop"\n', encoding="utf-8")
    assert presence_module.service_version(package) == "0.0.0"


def test_service_version_rejects_a_trailing_newline(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    def not_installed(name: str) -> str:
        raise importlib.metadata.PackageNotFoundError(name)

    monkeypatch.setattr(importlib.metadata, "version", not_installed)
    package = tmp_path / "app" / "uniover_agent"
    package.mkdir(parents=True)
    (tmp_path / "app" / "pyproject.toml").write_text(
        '[project]\nversion = "1.2.3\\n"\n', encoding="utf-8"
    )
    assert presence_module.service_version(package) == "0.0.0"


def forbidden(*args: object, **kwargs: object) -> object:
    raise AssertionError("este comando não mexe na pasta do usuário nem lê a configuração")


def test_status_prints_the_service_state_without_the_user_folder_or_settings(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    from uniover_agent.adapters import windows_service  # noqa: PLC0415

    monkeypatch.setattr(windows_service, "query_state", lambda name: "not_installed")
    monkeypatch.setattr(main_module, "migrate_layout", forbidden)
    monkeypatch.setattr(main_module, "_load_settings", forbidden)
    assert main(["presence", "status"], secrets=FakeSecretStore()) == EXIT_OK
    assert "não instalado" in capsys.readouterr().out


def test_status_works_with_a_refused_agent_configuration(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    from uniover_agent.adapters import windows_service  # noqa: PLC0415

    monkeypatch.setenv("UNIOVER_TV_KIND", "outro")
    monkeypatch.setattr(windows_service, "query_state", lambda name: "running")
    assert main(["presence", "status"], secrets=FakeSecretStore()) == EXIT_OK
    assert "no ar" in capsys.readouterr().out


@pytest.mark.usefixtures("on_windows")
def test_uninstall_with_a_refused_configuration_still_removes_the_service(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("UNIOVER_TV_KIND", "outro")
    elevator = FakeElevator("ok")
    monkeypatch.setattr(presence_module, "_default_elevator", lambda **_: elevator)
    monkeypatch.setattr(presence_module, "_default_api", forbidden)
    store = FakeSecretStore()
    store.set(AGENT_ID, DEVICE)
    assert main(["presence", "uninstall"], secrets=store) == EXIT_OK
    assert elevator.arguments[:2] == ["-Action", "uninstall"]
    out = capsys.readouterr()
    assert "removido deste PC" in out.out
    assert "outro" not in out.err  # o valor recusado nunca é ecoado


@pytest.mark.usefixtures("on_windows")
async def test_uninstall_with_a_broken_secret_store_removes_and_leaves_the_token() -> None:
    def broken_store() -> FakeSecretStore:
        raise OSError("cofre fora do ar")

    settings, _ = paired()
    api, elevator = FakeApi(), FakeElevator("ok")
    code = await presence_module.uninstall(settings, broken_store, api=api, elevator=elevator)
    assert code == EXIT_OK
    assert elevator.arguments[:2] == ["-Action", "uninstall"]
    assert api.calls == []


def test_the_service_entry_skips_the_user_folder_and_settings(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls: list[tuple[bool, Path | None]] = []

    def fake_run_service(*, console: bool = False, data_dir: Path | None = None) -> int:
        calls.append((console, data_dir))
        return 0

    def forbidden(*args: object, **kwargs: object) -> object:
        raise AssertionError("o serviço não mexe na pasta do usuário")

    monkeypatch.setattr(presence_module, "run_service", fake_run_service)
    monkeypatch.setattr(main_module, "migrate_layout", forbidden)
    monkeypatch.setattr(main_module, "_load_settings", forbidden)
    code = main(["presence-service", "--console", "--data-dir", str(tmp_path)])
    assert code == 0
    assert calls == [(True, tmp_path)]


def test_the_presence_composition_is_loaded_by_the_selfcheck() -> None:
    assert "uniover_agent.composition.presence" in main_module.LAZY_MODULES
