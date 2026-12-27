"""The archive of a commit, which every update downloads, holds only what the agent installs."""

import shutil
import subprocess
import zipfile
from pathlib import Path

import pytest

from uniover_agent.adapters.self_update import (
    APP_ICON,
    agent_blob_hashes,
    extract_agent,
    verify_archive,
    verify_tree,
)

REPO = Path(__file__).resolve().parents[3]
MAX_ARCHIVE_BYTES = 6 * 1024 * 1024


def git(*args: str) -> bytes:
    executable = shutil.which("git")
    assert executable is not None
    done = subprocess.run(  # noqa: S603 - git from PATH, fixed arguments
        [executable, "-C", str(REPO), *args], check=True, capture_output=True
    )
    return done.stdout


@pytest.fixture(scope="module")
def commit() -> str:
    return git("rev-parse", "HEAD").decode("ascii").strip()


@pytest.fixture(scope="module")
def archive(commit: str, tmp_path_factory: pytest.TempPathFactory) -> Path:
    """The zip that GitHub serves for the commit: one root folder and the commit in the comment."""
    path = tmp_path_factory.mktemp("archive") / "commit.zip"
    path.write_bytes(git("archive", "--format=zip", f"--prefix=uniover-{commit}/", commit))
    return path


def agent_tree(commit: str) -> dict[str, str]:
    """Files of `apps/agent` in the commit (path -> git hash), as the updater reads the tree."""
    listing = git("ls-tree", "-r", "-z", f"{commit}:apps/agent").decode("utf-8")
    entries = (line.split("\t", 1) for line in listing.split("\0") if line)
    return {path: details.split()[2] for details, path in entries}


def test_the_archive_holds_the_agent_the_icon_and_the_license_only(
    commit: str, archive: Path
) -> None:
    with zipfile.ZipFile(archive) as bundle:
        files = {info.filename.partition("/")[2] for info in bundle.infolist() if not info.is_dir()}
    expected = {f"apps/agent/{path}" for path in agent_tree(commit)} | {APP_ICON, "LICENSE"}
    assert sorted(expected - files) == []
    assert sorted(files - expected)[:20] == []


def test_the_archive_is_under_6_mb(archive: Path) -> None:
    assert archive.stat().st_size < MAX_ARCHIVE_BYTES


def test_the_updater_accepts_and_installs_the_archive(
    commit: str, archive: Path, tmp_path: Path
) -> None:
    verify_archive(archive, commit)
    assert verify_tree(archive, commit, agent_tree)
    extract_agent(archive, tmp_path / "app")
    installed = {
        path.relative_to(tmp_path / "app").as_posix()
        for path in (tmp_path / "app").rglob("*")
        if path.is_file()
    }
    assert installed == agent_blob_hashes(archive).keys() | {"assets/uniover.ico"}
