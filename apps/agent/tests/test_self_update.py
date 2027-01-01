"""Self update: same or new sha, refusals and the atomic folder swap."""

import zipfile
from pathlib import Path

import pytest

from tests.support_self_update import NEW, OLD, Installation, make_zip
from uniover_agent.adapters import self_update as module
from uniover_agent.adapters.self_update import (
    SelfUpdateError,
    extract_agent,
    self_update,
    swap_directories,
)
from uniover_agent.adapters.update_basics import UpdateResult, read_version


@pytest.fixture
def installed(tmp_path: Path) -> Installation:
    return Installation(tmp_path / "UniOver")


def test_the_same_sha_changes_nothing(installed: Installation) -> None:
    result = installed.update(OLD)
    assert (result.updated, installed.downloads, installed.synced) == (False, [], [])
    assert "mais recente" in result.message


def test_a_new_sha_downloads_that_exact_commit_and_swaps_the_folder(
    installed: Installation,
) -> None:
    result = installed.update(NEW)
    assert result == UpdateResult(True, "agente atualizado")
    # Baixa o commit exato que a API informou, não a branch.
    assert installed.downloads == [NEW]
    source = installed.source
    assert (source / "pyproject.toml").read_text(encoding="utf-8") == "# versão nova"
    assert (source / "src" / "uniover_agent" / "marca.py").read_text(encoding="utf-8") == (
        "MARCA = 'nova'"
    )
    # Só `apps/agent` vem do zip, sem a pasta do repositório nem o resto dele.
    assert not (source / "README.md").exists()
    assert not (source / "apps").exists()
    assert read_version(source) == NEW
    assert installed.synced == [installed.base / "agent-src.new"]
    assert installed.checked == [installed.base / "agent-src.new"]
    # A anterior fica para o wrapper do Windows poder voltar atrás após quedas curtas.
    assert (installed.base / "agent-src.previous" / "pyproject.toml").is_file()
    assert installed.leftovers() == ["agent-src.previous"]


def test_a_missing_version_file_counts_as_outdated(tmp_path: Path) -> None:
    installation = Installation(tmp_path / "UniOver", version=None)
    assert installation.update(NEW).updated
    assert read_version(installation.source) == NEW


def test_no_sync_flag_skips_uv_sync(installed: Installation) -> None:
    assert installed.update(NEW, sync=False).updated
    assert installed.synced == []
    assert installed.checked == [installed.base / "agent-src.new"]


def test_a_failed_sync_refuses_the_update_and_keeps_the_previous_version(
    installed: Installation,
) -> None:
    def failing(_source: Path) -> None:
        raise SelfUpdateError("uv não encontrado")

    result = installed.update(NEW, run_sync=failing)
    assert not result.updated
    assert "uv não encontrado" in result.message
    assert read_version(installed.source) == OLD
    assert installed.leftovers() == []


def test_a_failed_quick_check_refuses_the_update_and_keeps_the_previous_version(
    installed: Installation,
) -> None:
    def failing(_source: Path) -> None:
        raise SelfUpdateError("import não passou")

    result = installed.update(NEW, run_check=failing)
    assert not result.updated
    assert "import não passou" in result.message
    assert read_version(installed.source) == OLD
    assert installed.leftovers() == []


def test_a_version_blocked_by_the_wrapper_is_not_downloaded(installed: Installation) -> None:
    runtime = installed.base / "runtime"
    runtime.mkdir()
    (runtime / module.BLOCKED_VERSIONS_FILE).write_text(NEW + "\n", encoding="utf-8")
    result = installed.update(NEW)
    assert not result.updated
    assert installed.downloads == []
    assert "caiu repetidamente" in result.message


def test_a_network_failure_on_the_commit_check_keeps_everything(
    installed: Installation, caplog: pytest.LogCaptureFixture
) -> None:
    def offline() -> str:
        raise SelfUpdateError("não consegui consultar as atualizações (ConnectError)")

    result = self_update(installed.source, fetch_latest=offline, download=installed.download)
    assert (result.updated, installed.downloads) == (False, [])
    assert "não atualizei agora" in result.message
    assert read_version(installed.source) == OLD
    assert "adiada" in caplog.text


def test_a_failed_download_leaves_the_current_folder_and_no_residue(
    installed: Installation,
) -> None:
    def broken(sha: str, destination: Path) -> None:
        destination.write_bytes(b"metade")
        raise SelfUpdateError("não consegui baixar o pacote (ReadTimeout)")

    result = installed.update(NEW, download=broken)
    assert not result.updated
    assert read_version(installed.source) == OLD
    assert (installed.source / "pyproject.toml").read_text(encoding="utf-8") == "# versão antiga"
    assert installed.leftovers() == []


def test_a_bad_zip_is_refused_without_touching_the_installation(installed: Installation) -> None:
    def not_a_zip(sha: str, destination: Path) -> None:
        destination.write_bytes(b"isto nao e um zip")

    assert not installed.update(NEW, download=not_a_zip).updated
    assert read_version(installed.source) == OLD
    assert installed.leftovers() == []


def test_a_zip_without_the_agent_is_refused(installed: Installation) -> None:
    def without_agent(sha: str, destination: Path) -> None:
        make_zip(destination, {f"uniover-{NEW}/apps/web/package.json": "{}"})

    result = installed.update(NEW, download=without_agent)
    assert not result.updated
    assert "não contém apps/agent" in result.message
    assert installed.leftovers() == []


def test_a_zip_with_a_path_that_escapes_is_refused(tmp_path: Path) -> None:
    archive = tmp_path / "evil.zip"
    make_zip(
        archive,
        {
            f"uniover-{NEW}/apps/agent/pyproject.toml": "ok",
            f"uniover-{NEW}/apps/agent/../../../fora.txt": "x",
        },
    )
    destination = tmp_path / "novo"
    destination.mkdir()
    with pytest.raises(SelfUpdateError, match="caminho inválido"):
        extract_agent(archive, destination)
    assert not (tmp_path / "fora.txt").exists()


def test_symlinks_in_the_zip_are_ignored(tmp_path: Path) -> None:
    archive = tmp_path / "links.zip"
    with zipfile.ZipFile(archive, "w") as bundle:
        bundle.writestr(f"uniover-{NEW}/apps/agent/pyproject.toml", "ok")
        link = zipfile.ZipInfo(f"uniover-{NEW}/apps/agent/atalho")
        link.external_attr = 0o120777 << 16
        bundle.writestr(link, "/etc/passwd")
    destination = tmp_path / "novo"
    destination.mkdir()
    extract_agent(archive, destination)
    assert sorted(p.name for p in destination.iterdir()) == ["pyproject.toml"]


def test_a_missing_installation_is_not_created(tmp_path: Path) -> None:
    result = self_update(tmp_path / "nao-existe", fetch_latest=lambda: pytest.fail("sem rede"))
    assert not result.updated
    assert "não instalado" in result.message
    assert not (tmp_path / "nao-existe").exists()


def test_the_swap_is_a_pair_of_renames_and_rolls_back_if_the_second_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    current, new = tmp_path / "agent-src", tmp_path / "agent-src.new"
    current.mkdir()
    (current / "v").write_text("velha", encoding="utf-8")
    new.mkdir()
    (new / "v").write_text("nova", encoding="utf-8")
    original = Path.rename

    def flaky(self: Path, target: Path) -> Path:
        if self == new:
            raise PermissionError("em uso")
        return original(self, target)

    monkeypatch.setattr(Path, "rename", flaky)
    with pytest.raises(SelfUpdateError, match="versão nova"):
        swap_directories(current, new)
    # Voltou atrás: a velha segue no lugar, inteira.
    assert (current / "v").read_text(encoding="utf-8") == "velha"
    assert not (tmp_path / "agent-src.old").exists()


def test_a_locked_current_folder_is_a_soft_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    current, new = tmp_path / "agent-src", tmp_path / "agent-src.new"
    current.mkdir()
    new.mkdir()

    def locked(self: Path, target: Path) -> Path:
        raise PermissionError("em uso")

    monkeypatch.setattr(Path, "rename", locked)
    with pytest.raises(SelfUpdateError, match="em uso"):
        swap_directories(current, new)
