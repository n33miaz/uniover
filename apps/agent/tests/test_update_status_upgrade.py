"""Estado da auto-atualização: caminho da "versão atual instalada" para "esta versão"."""

import json
import os
import shutil
import subprocess
import sys
import zipfile
from collections.abc import Callable
from pathlib import Path

import pytest

from uniover_agent.adapters.self_update import (
    SelfUpdateError,
    SignedManifest,
    agent_blob_hashes,
    archive_url,
    self_update,
)
from uniover_agent.adapters.update_status import STATUS_FILE, FileUpdateStatus, record_result
from uniover_agent.core import update_body

from .support_update_status import NEW, NOW, OLD, factory


def fixture_manifest(_: bytes, sha: str) -> SignedManifest:
    return SignedManifest("teste", sha, "0" * 64, archive_url(sha))


AGENT_ROOT = Path(__file__).parents[1]
CANDIDATE_CHECK = "import uniover_agent.main; import uniover_agent.contracts.agent_hello_v1"
SKIPPED_DIRS = {".venv", "__pycache__", ".mypy_cache", ".ruff_cache", ".pytest_cache", "tests"}


def zip_of_this_agent(destination: Path, sha: str, override: dict[str, str] | None = None) -> None:
    """O zip que o GitHub serviria para o commit: `<repo>-<sha>/apps/agent/...` com esta árvore."""
    with zipfile.ZipFile(destination, "w", zipfile.ZIP_DEFLATED) as bundle:
        # O commit vem gravado no comentário do zip, como no do GitHub (a atualização o confere).
        bundle.comment = sha.encode("ascii")
        for root, dirs, files in os.walk(AGENT_ROOT):
            dirs[:] = [d for d in dirs if d not in SKIPPED_DIRS]
            for name in files:
                file = Path(root) / name
                if file.suffix in {".pyc", ".coverage"} or name == ".coverage":
                    continue
                relative = file.relative_to(AGENT_ROOT).as_posix()
                target = f"uniover-{sha}/apps/agent/{relative}"
                if override and relative in override:
                    bundle.writestr(target, override[relative])
                else:
                    bundle.write(file, target)


def candidate_imports(candidate: Path) -> None:
    """A verificação do `uv run ... python -c`: interpretador novo, só com a candidata."""
    environment = {**os.environ, "PYTHONPATH": str(candidate / "src")}
    try:
        subprocess.run(  # noqa: S603 - o próprio interpretador e uma importação fixa
            [sys.executable, "-c", CANDIDATE_CHECK],
            check=True,
            env=environment,
            cwd=candidate.parent,
            capture_output=True,
        )
    except subprocess.CalledProcessError:
        raise SelfUpdateError("a verificação rápida da atualização falhou") from None


def copier(archive: Path) -> Callable[[str, Path], None]:
    def download(sha: str, destination: Path) -> None:
        shutil.copyfile(archive, destination)

    return download


def fake_install(base: Path) -> Path:
    """Instalação "atual": `app` com o commit antigo e o estado como o supervisor o deixa."""
    source = base / "app"
    care = source / "src" / "uniover_agent" / "adapters"
    care.mkdir(parents=True)
    (care / "maintenance_signals.py").write_text("", encoding="utf-8")
    (source / ".version").write_text(OLD + "\n", encoding="utf-8")
    (base / "runtime").mkdir()
    return source


def test_this_version_installs_over_the_current_one_and_reports_both(tmp_path: Path) -> None:
    source = fake_install(tmp_path)
    archive = tmp_path / "published.zip"
    zip_of_this_agent(archive, NEW)

    result = self_update(
        source,
        sync=False,
        fetch_latest=lambda: NEW,
        download=copier(archive),
        run_check=candidate_imports,
        fetch_signed_manifest=lambda: b"{}",
        parse_manifest=fixture_manifest,
        verify_signed_archive=lambda manifest, archive: None,
        verify_files=lambda archive, sha: True,
    )

    assert result.updated and result.outcome == "updated"
    assert (source / ".version").read_text(encoding="utf-8").strip() == NEW
    assert (tmp_path / "app.previous" / ".version").read_text(encoding="utf-8").strip() == OLD
    record_result(tmp_path / "runtime" / STATUS_FILE, result, NOW)
    status = FileUpdateStatus(tmp_path / "runtime" / STATUS_FILE, source, lambda: NOW).read()
    assert (status.outcome, status.installed_sha, status.previous_sha) == ("updated", NEW, OLD)
    assert status.latest_sha == NEW
    # O que o agente novo manda no `hello` passa pelo portão de saída com o contrato do repositório.
    hello = factory().hello(
        "0.1.0+" + NEW[:12], ["agent.maintenance.v1"], update=update_body(status)
    )
    assert hello["body"]["update"]["previousSha"] == OLD


def test_a_candidate_that_does_not_import_is_never_installed_and_the_failure_is_reported(
    tmp_path: Path,
) -> None:
    source = fake_install(tmp_path)
    archive = tmp_path / "broken.zip"
    zip_of_this_agent(archive, NEW, {"src/uniover_agent/main.py": "def (:\n"})

    result = self_update(
        source,
        sync=False,
        fetch_latest=lambda: NEW,
        download=copier(archive),
        run_check=candidate_imports,
        fetch_signed_manifest=lambda: b"{}",
        parse_manifest=fixture_manifest,
        verify_signed_archive=lambda manifest, archive: None,
        verify_files=lambda archive, sha: True,
    )

    assert not result.updated and result.outcome == "failed"
    assert (source / ".version").read_text(encoding="utf-8").strip() == OLD
    assert not (tmp_path / "app.previous").exists()
    record_result(tmp_path / "runtime" / STATUS_FILE, result, NOW)
    status = FileUpdateStatus(tmp_path / "runtime" / STATUS_FILE, source, lambda: NOW).read()
    assert status.outcome == "failed" and status.latest_sha == NEW and status.reason


def _git_archive_of_develop(destination: Path) -> Path | None:
    git = shutil.which("git")
    if git is None:
        return None
    archive = destination / "develop.zip"
    done = subprocess.run(  # noqa: S603 - git do PATH, argumentos fixos
        [git, "archive", "--format=zip", "-o", str(archive), "origin/develop", "."],
        check=False,
        cwd=AGENT_ROOT,
        capture_output=True,
    )
    return archive if done.returncode == 0 else None


OLD_SUPERVISED_UPDATE = """
import json, os, shutil, subprocess, sys
from pathlib import Path
from uniover_agent.adapters import self_update as module
from uniover_agent.adapters.self_update import self_update

source, archive, sha = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
# Sem assinatura ativa a conferência da árvore do commit é obrigatória; o commit do teste não existe
# no GitHub, então a árvore verdadeira (a dos arquivos do pacote) é servida aqui.
tree = json.loads(Path(sys.argv[5]).read_text(encoding="utf-8"))
module.fetch_git_tree = lambda commit: tree

def check(candidate):
    subprocess.run([sys.executable, "-c", sys.argv[4]], check=True, cwd=source.parent,
                   env={**os.environ, "PYTHONPATH": str(candidate / "src")})

result = self_update(source, sync=False, fetch_latest=lambda: sha,
                     download=lambda s, d: shutil.copyfile(archive, d), run_check=check)
print(result.updated, result.message)
"""


def test_the_code_published_in_develop_updates_itself_into_this_version(tmp_path: Path) -> None:
    """Primeiro salto: a `self_update` que está nos PCs hoje (a da `develop`) instala esta."""
    develop_zip = _git_archive_of_develop(tmp_path)
    if develop_zip is None:
        pytest.skip("sem a referência origin/develop neste clone")
    published = tmp_path / "published"
    with zipfile.ZipFile(develop_zip) as bundle:
        bundle.extractall(published)
    old_src = published / "src"
    source = fake_install(tmp_path / "pc")
    archive = tmp_path / "this-version.zip"
    zip_of_this_agent(archive, NEW)
    script = tmp_path / "old_update.py"
    script.write_text(OLD_SUPERVISED_UPDATE, encoding="utf-8")
    tree = {path: hashes[0] for path, hashes in agent_blob_hashes(archive).items()}
    # A árvore vai por arquivo: na linha de comando ela passa do limite do Windows quando o
    # agente cresce.
    tree_file = tmp_path / "tree.json"
    tree_file.write_text(json.dumps(tree), encoding="utf-8")

    done = subprocess.run(  # noqa: S603 - o próprio interpretador, script do teste
        [
            sys.executable,
            str(script),
            str(source),
            str(archive),
            NEW,
            CANDIDATE_CHECK,
            str(tree_file),
        ],
        check=False,
        env={**os.environ, "PYTHONPATH": str(old_src)},
        capture_output=True,
        text=True,
        cwd=tmp_path,
    )

    assert done.returncode == 0, done.stderr
    assert done.stdout.strip().startswith("True"), done.stdout + done.stderr
    assert (source / ".version").read_text(encoding="utf-8").strip() == NEW
    assert (tmp_path / "pc" / "app.previous" / ".version").read_text(
        encoding="utf-8"
    ).strip() == OLD
    # A versão nova, rodando de onde caiu, lê o que a antiga deixou (nada) e fala o seu `hello`.
    probe = (
        "import json; from pathlib import Path;"
        "from uniover_agent.adapters.update_status import FileUpdateStatus;"
        "from uniover_agent.core import update_body;"
        "p = Path(r'%s'); status = FileUpdateStatus(p / 'runtime/update-status.json', p / 'app');"
        "print(json.dumps(update_body(status.read())))" % (tmp_path / "pc")
    )
    seen = subprocess.run(  # noqa: S603 - o próprio interpretador, script fixo do teste
        [sys.executable, "-c", probe],
        check=True,
        env={**os.environ, "PYTHONPATH": str(source / "src")},
        capture_output=True,
        text=True,
        cwd=tmp_path,
    )
    body = json.loads(seen.stdout)
    assert (body["outcome"], body["installedSha"], body["previousSha"]) == (
        "not_checked",
        NEW,
        OLD,
    )
