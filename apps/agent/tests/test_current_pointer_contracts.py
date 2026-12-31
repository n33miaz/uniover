"""Failure contracts of the current-version pointer: refused OS calls and interrupted writes."""

import logging
import os
import secrets
import shutil
from pathlib import Path

import pytest

from uniover_agent.adapters import current_pointer as pointer
from uniover_agent.adapters.current_pointer import Pointer, Slot

SHA = "a" * 40


def refuse_lstat(monkeypatch: pytest.MonkeyPatch, target: Path, error: OSError) -> None:
    """`os.lstat` that raises `error` for `target` only."""
    real = os.lstat

    def lstat(path: str | os.PathLike[str]) -> os.stat_result:
        if Path(path) == target:
            raise error
        return real(path)

    monkeypatch.setattr(os, "lstat", lstat)


def record_rmtree(monkeypatch: pytest.MonkeyPatch) -> list[Path]:
    """Replaces `shutil.rmtree` so nothing is removed; returns the folders it was asked for."""
    asked: list[Path] = []

    def rmtree(path: Path, **_kwargs: object) -> None:
        asked.append(path)

    monkeypatch.setattr(shutil, "rmtree", rmtree)
    return asked


def refuse_unlink(path: Path, missing_ok: bool = False) -> None:
    raise PermissionError("cleanup refused")


@pytest.mark.parametrize("error", [FileNotFoundError(), NotADirectoryError()])
def test_a_level_that_does_not_exist_is_not_a_link(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, error: OSError
) -> None:
    folder = tmp_path / "runtime"
    refuse_lstat(monkeypatch, folder, error)
    assert pointer.linked_level(tmp_path, folder) is None


def test_a_level_that_cannot_be_read_counts_as_a_link(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = tmp_path / "runtime"
    refuse_lstat(monkeypatch, folder, PermissionError("denied"))
    assert pointer.linked_level(tmp_path, folder) == folder


def test_nothing_is_removed_from_a_folder_that_became_unreadable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = tmp_path / "app.staging"
    item = folder / SHA
    item.mkdir(parents=True)
    asked = record_rmtree(monkeypatch)
    refuse_lstat(monkeypatch, folder, PermissionError("denied"))

    with pytest.raises(OSError, match="folder is a link"):
        pointer.remove_entry(tmp_path, item)

    assert asked == []
    assert item.is_dir()


def test_a_tree_under_an_unreadable_folder_is_refused_and_logged(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    parent = tmp_path / "app.staging"
    asked = record_rmtree(monkeypatch)
    refuse_lstat(monkeypatch, parent, PermissionError("denied"))

    with pytest.raises(OSError, match="folder is a link"):
        pointer.remove_tree(tmp_path, parent / SHA)

    assert asked == []
    assert [r.levelno for r in caplog.records] == [logging.WARNING]


def test_writing_is_refused_when_the_runtime_folder_cannot_be_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    refuse_lstat(monkeypatch, tmp_path / "runtime", PermissionError("denied"))
    value = Pointer(pointer.legacy_slot(tmp_path), None, explicit=True)

    with pytest.raises(OSError, match="folder is a link"):
        pointer.write(tmp_path, value)

    assert not (tmp_path / "runtime").exists()


def test_pruning_skips_an_unreadable_folder_and_cleans_the_other(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    staging = tmp_path / pointer.STAGING_DIR
    (staging / SHA).mkdir(parents=True)
    venv = pointer.staged_venv(tmp_path, SHA)
    venv.mkdir(parents=True)
    asked = record_rmtree(monkeypatch)
    refuse_lstat(monkeypatch, staging, PermissionError("denied"))

    assert len(pointer.prune(tmp_path)) == 1
    assert asked == [venv]
    assert [r.levelno for r in caplog.records] == [logging.WARNING]


def test_pruning_goes_on_when_a_folder_cannot_be_listed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    staging = tmp_path / pointer.STAGING_DIR
    (staging / SHA).mkdir(parents=True)
    venv = pointer.staged_venv(tmp_path, SHA)
    venv.mkdir(parents=True)
    asked = record_rmtree(monkeypatch)
    real = Path.iterdir

    def iterdir(folder: Path) -> object:
        if folder == staging:
            raise PermissionError("denied")
        return real(folder)

    monkeypatch.setattr(Path, "iterdir", iterdir)

    assert len(pointer.prune(tmp_path)) == 1
    assert asked == [venv]


def test_a_taken_temporary_name_is_neither_overwritten_nor_removed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(secrets, "token_hex", lambda _size: "taken")
    taken = tmp_path / "current.json.taken.tmp"
    taken.write_text("keep", encoding="utf-8")

    with pytest.raises(FileExistsError):
        pointer.create_exclusive(tmp_path / "current.json", "new")

    assert taken.read_text(encoding="utf-8") == "keep"


@pytest.mark.parametrize("error", [OSError("disk full"), KeyboardInterrupt()])
def test_an_interrupted_write_removes_the_temporary_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, error: BaseException
) -> None:
    def refuse(*_args: object, **_kwargs: object) -> int:
        raise error

    monkeypatch.setattr(Path, "write_text", refuse)

    with pytest.raises(type(error)):
        pointer.create_exclusive(tmp_path / "current.json", "new")

    assert list(tmp_path.iterdir()) == []


def test_a_refused_cleanup_keeps_the_write_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(*_args: object, **_kwargs: object) -> int:
        raise OSError("disk full")

    monkeypatch.setattr(Path, "write_text", refuse)
    monkeypatch.setattr(Path, "unlink", refuse_unlink)

    with pytest.raises(OSError, match="disk full"):
        pointer.create_exclusive(tmp_path / "current.json", "new")


def test_a_refused_cleanup_keeps_the_replace_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    target = tmp_path / "current.json"
    target.write_text("old", encoding="utf-8")

    def refuse(*_args: object) -> None:
        raise PermissionError("target locked")

    monkeypatch.setattr(os, "replace", refuse)
    monkeypatch.setattr(Path, "unlink", refuse_unlink)

    with pytest.raises(PermissionError, match="target locked"):
        pointer.replace_text(target, "new")

    assert target.read_text(encoding="utf-8") == "old"


def test_a_previous_outside_the_installation_keeps_the_stored_pointer(tmp_path: Path) -> None:
    base = tmp_path / "install"
    base.mkdir()
    current = pointer.legacy_slot(base)
    pointer.write(base, Pointer(current, None, explicit=True))
    before = pointer.pointer_path(base).read_bytes()
    outside = Slot(SHA, tmp_path / "elsewhere", current.venv)

    with pytest.raises(ValueError):
        pointer.write(base, Pointer(current, outside, explicit=True))

    assert pointer.pointer_path(base).read_bytes() == before
