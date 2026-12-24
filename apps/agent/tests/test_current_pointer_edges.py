r"""Bordas do ponteiro `runtime\current.json`: vazio, inválido, troca de versão e falhas de E/S."""

import json
import os
import shutil
from pathlib import Path

import pytest

from uniover_agent.adapters import current_pointer as pointer
from uniover_agent.adapters.current_pointer import Pointer, Slot
from uniover_agent.adapters.self_update import apply_prepared, trial_marker

from .test_current_pointer import link_folder

OLD = "a" * 40
NEW = "b" * 40
OLDER = "c" * 40


def put(base: Path, name: str, content: str | bytes) -> Path:
    path = base / "runtime" / name
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(content, bytes):
        path.write_bytes(content)
    else:
        path.write_text(content, encoding="utf-8")
    return path


def slot_body(commit: str, /, **over: object) -> dict[str, object]:
    body: dict[str, object] = {
        "sha": commit,
        "app": f"app.staging\\{commit}",
        "venv": f"runtime\\venv-{commit}",
    }
    body.update(over)
    return body


def staged(base: Path, sha: str) -> Slot:
    return Slot(sha, pointer.staged_app(base, sha), pointer.staged_venv(base, sha))


def make_dirs(base: Path, sha: str) -> Slot:
    slot = staged(base, sha)
    slot.app.mkdir(parents=True)
    slot.venv.mkdir(parents=True)
    return slot


def refuse_replace(src: object, dst: object) -> None:
    raise PermissionError("locked")


# --- leitura: vazio e inválido ---


def test_a_pointer_that_is_a_folder_is_not_trusted(tmp_path: Path) -> None:
    (tmp_path / "runtime" / "current.json").mkdir(parents=True)
    assert pointer.read(tmp_path) is None
    assert pointer.resolve(tmp_path).explicit is False


def test_a_pointer_with_bytes_that_are_not_utf8_is_not_trusted(tmp_path: Path) -> None:
    put(tmp_path, "current.json", b"\xff\xfe\x00{")
    assert pointer.read(tmp_path) is None


def test_a_pointer_with_a_byte_order_mark_is_read(tmp_path: Path) -> None:
    body = json.dumps({"v": 1, "current": slot_body(NEW)})
    put(tmp_path, "current.json", b"\xef\xbb\xbf" + body.encode("utf-8"))
    read = pointer.read(tmp_path)
    assert read is not None
    assert read.current.sha == NEW


def test_the_size_limit_is_inclusive(tmp_path: Path) -> None:
    body = json.dumps({"v": 1, "current": slot_body(NEW)})
    put(tmp_path, "current.json", body + " " * (4096 - len(body)))
    assert pointer.read(tmp_path) is not None
    put(tmp_path, "current.json", body + " " * (4097 - len(body)))
    assert pointer.read(tmp_path) is None


@pytest.mark.parametrize("field", ["app", "venv"])
@pytest.mark.parametrize("value", [None, 7, ["a"], {"a": 1}, "x" * 261])
def test_a_slot_with_a_wrong_typed_or_overlong_path_is_ignored(
    tmp_path: Path, field: str, value: object
) -> None:
    body = {"v": 1, "current": slot_body(NEW, **{field: value})}
    put(tmp_path, "current.json", json.dumps(body))
    assert pointer.read(tmp_path) is None


def test_a_missing_path_field_is_ignored(tmp_path: Path) -> None:
    current = slot_body(NEW)
    del current["venv"]
    put(tmp_path, "current.json", json.dumps({"v": 1, "current": current}))
    assert pointer.read(tmp_path) is None


@pytest.mark.parametrize("sha", ["B" * 40, "b" * 39, "b" * 41, "xyz", 12, None])
def test_an_invalid_sha_keeps_the_slot_but_drops_the_commit(tmp_path: Path, sha: object) -> None:
    put(tmp_path, "current.json", json.dumps({"v": 1, "current": slot_body(NEW, sha=sha)}))
    read = pointer.read(tmp_path)
    assert read is not None
    assert read.current.sha is None
    assert read.current.app == tmp_path / "app.staging" / NEW


def test_a_malformed_previous_does_not_discard_the_current(tmp_path: Path) -> None:
    body = {"v": 1, "current": slot_body(NEW), "previous": {"sha": OLD, "app": "..\\x"}}
    put(tmp_path, "current.json", json.dumps(body))
    read = pointer.read(tmp_path)
    assert read is not None
    assert read.previous is None
    assert pointer.previous_app(tmp_path) == tmp_path / "app.previous"


@pytest.mark.parametrize("previous", [None, "", {}, [], 0])
def test_an_empty_previous_means_no_previous(tmp_path: Path, previous: object) -> None:
    body = {"v": 1, "current": slot_body(NEW), "previous": previous}
    put(tmp_path, "current.json", json.dumps(body))
    read = pointer.read(tmp_path)
    assert read is not None
    assert read.previous is None


# --- troca de versão ---


def test_the_first_switch_keeps_the_layout_from_before_as_the_previous(tmp_path: Path) -> None:
    after = pointer.switch_to(tmp_path, staged(tmp_path, NEW))
    assert after.explicit is True
    assert after.previous == pointer.legacy_slot(tmp_path)
    assert pointer.read(tmp_path) == after
    assert pointer.previous_app(tmp_path) == tmp_path / "app"


def test_switching_to_the_same_version_keeps_the_previous_one(tmp_path: Path) -> None:
    target = staged(tmp_path, NEW)
    pointer.switch_to(tmp_path, target)
    after = pointer.switch_to(tmp_path, target)
    assert after.current == target
    assert after.previous == pointer.legacy_slot(tmp_path)


def test_rolling_back_swaps_current_and_previous(tmp_path: Path) -> None:
    one, two = staged(tmp_path, NEW), staged(tmp_path, OLD)
    pointer.switch_to(tmp_path, one)
    pointer.switch_to(tmp_path, two)
    back = pointer.switch_to(tmp_path, one)
    assert (back.current, back.previous) == (one, two)
    assert pointer.current_app(tmp_path) == one.app


def test_a_pointer_rewritten_without_previous_drops_the_old_one(tmp_path: Path) -> None:
    current, previous = staged(tmp_path, NEW), staged(tmp_path, OLD)
    pointer.write(tmp_path, Pointer(current, previous, explicit=True))
    pointer.write(tmp_path, Pointer(current, None, explicit=True))
    body = json.loads((tmp_path / "runtime" / "current.json").read_text(encoding="utf-8"))
    assert "previous" not in body
    assert pointer.previous_app(tmp_path) == tmp_path / "app.previous"


def test_writing_a_slot_outside_the_installation_is_refused(tmp_path: Path) -> None:
    base = tmp_path / "install"
    base.mkdir()
    outside = Slot(NEW, tmp_path / "other" / "app", tmp_path / "other" / "venv")
    with pytest.raises(ValueError):
        pointer.write(base, Pointer(outside, None, explicit=True))
    assert not pointer.pointer_path(base).exists()


# --- falhas de E/S ---


def test_a_failed_replace_keeps_the_previous_pointer_intact(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    written = pointer.switch_to(tmp_path, staged(tmp_path, NEW))
    monkeypatch.setattr(os, "replace", refuse_replace)
    with pytest.raises(PermissionError):
        pointer.switch_to(tmp_path, staged(tmp_path, OLD))
    monkeypatch.undo()
    assert pointer.read(tmp_path) == written


def test_a_failed_prepared_replace_leaves_no_marker(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(os, "replace", refuse_replace)
    with pytest.raises(PermissionError):
        pointer.write_prepared(tmp_path, NEW)
    assert not pointer.prepared_path(tmp_path).exists()


def test_a_runtime_that_is_a_file_makes_the_write_fail_loudly(tmp_path: Path) -> None:
    (tmp_path / "runtime").write_text("not a folder", encoding="utf-8")
    with pytest.raises(OSError):
        pointer.write(tmp_path, Pointer(staged(tmp_path, NEW), None, explicit=True))
    assert pointer.read(tmp_path) is None


def test_pruning_survives_a_folder_that_cannot_be_removed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    locked, free = make_dirs(tmp_path, OLDER), make_dirs(tmp_path, OLD)
    real = shutil.rmtree

    def selective(path: Path) -> None:
        if Path(path) == locked.app:
            raise PermissionError("in use")
        real(path)

    monkeypatch.setattr(shutil, "rmtree", selective)
    removed = pointer.prune(tmp_path)
    assert locked.app.exists()
    assert not free.app.exists()
    assert not free.venv.exists()
    assert not locked.venv.exists()
    assert len(removed) == 3  # pasta e ambiente da livre, mais o ambiente da travada


def test_pruning_without_the_folders_does_nothing(tmp_path: Path) -> None:
    assert pointer.prune(tmp_path) == []


def test_pruning_ignores_names_that_are_not_a_full_sha_and_loose_files(tmp_path: Path) -> None:
    (tmp_path / "app.staging" / "scratch").mkdir(parents=True)
    (tmp_path / "app.staging" / OLD).write_text("a file", encoding="utf-8")
    (tmp_path / "runtime" / "venv-short").mkdir(parents=True)
    (tmp_path / "runtime" / "other").mkdir()
    assert pointer.prune(tmp_path) == []
    assert (tmp_path / "app.staging" / "scratch").is_dir()
    assert (tmp_path / "app.staging" / OLD).is_file()
    assert (tmp_path / "runtime" / "venv-short").is_dir()
    assert (tmp_path / "runtime" / "other").is_dir()


# --- versão preparada: vazio e inválido ---


@pytest.mark.parametrize("text", ["", "nao e json", "[]", "null", '{"sha": 1}'])
def test_an_unreadable_prepared_file_is_ignored(tmp_path: Path, text: str) -> None:
    put(tmp_path, "prepared.json", text)
    assert pointer.read_prepared(tmp_path) is None


def test_a_prepared_file_without_a_valid_sha_is_ignored(tmp_path: Path) -> None:
    put(tmp_path, "prepared.json", json.dumps(slot_body(NEW, sha="not-a-sha")))
    assert pointer.read_prepared(tmp_path) is None


def test_a_prepared_file_that_is_a_folder_is_ignored(tmp_path: Path) -> None:
    (tmp_path / "runtime" / "prepared.json").mkdir(parents=True)
    assert pointer.read_prepared(tmp_path) is None


def test_clearing_a_missing_marker_is_fine(tmp_path: Path) -> None:
    pointer.clear_prepared(tmp_path)
    assert not pointer.prepared_path(tmp_path).exists()


def test_clearing_a_marker_that_cannot_be_removed_does_not_raise(tmp_path: Path) -> None:
    (tmp_path / "runtime" / "prepared.json").mkdir(parents=True)
    pointer.clear_prepared(tmp_path)  # a operação sobre pasta falha com OSError, engolido
    assert pointer.prepared_path(tmp_path).is_dir()


# --- links ---


@pytest.mark.parametrize("folder", ["app.staging", "runtime"])
def test_pruning_skips_a_linked_folder_with_one_warning(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, folder: str
) -> None:
    base, outside = tmp_path / "base", tmp_path / "outside"
    base.mkdir()
    kept = [outside / OLD / "file.txt", outside / f"venv-{OLD}" / "file.txt"]
    for item in kept:
        item.parent.mkdir(parents=True)
        item.write_text("keep", encoding="utf-8")
    link_folder(base / folder, outside)

    assert pointer.prune(base) == []

    assert all(item.is_file() for item in kept)
    assert len([r for r in caplog.records if r.levelname == "WARNING"]) == 1


def test_pruning_removes_only_the_link_of_a_linked_version(tmp_path: Path) -> None:
    base, outside = tmp_path / "base", tmp_path / "outside"
    (base / "app.staging").mkdir(parents=True)
    outside.mkdir()
    (outside / "file.txt").write_text("keep", encoding="utf-8")
    link = base / "app.staging" / OLD
    link_folder(link, outside)

    assert len(pointer.prune(base)) == 1

    assert not os.path.lexists(link)
    assert (outside / "file.txt").is_file()


def test_pruning_does_not_follow_a_link_inside_a_version(tmp_path: Path) -> None:
    base, outside = tmp_path / "base", tmp_path / "outside"
    old = base / "app.staging" / OLD
    old.mkdir(parents=True)
    outside.mkdir()
    (outside / "file.txt").write_text("keep", encoding="utf-8")
    link_folder(old / "inner", outside)

    assert len(pointer.prune(base)) == 1

    assert not old.exists()
    assert (outside / "file.txt").is_file()


def test_pruning_works_when_only_a_folder_above_the_root_is_linked(tmp_path: Path) -> None:
    real = tmp_path / "real"
    old = make_dirs(real / "base", OLD)
    link_folder(tmp_path / "profile", real)

    assert len(pointer.prune(tmp_path / "profile" / "base")) == 2

    assert not old.app.exists()
    assert not old.venv.exists()


@pytest.mark.parametrize("name", [pointer.POINTER_FILE, pointer.PREPARED_FILE])
def test_writing_leaves_an_existing_temporary_name_alone(tmp_path: Path, name: str) -> None:
    outside = tmp_path / "outside.txt"
    outside.write_text("keep", encoding="utf-8")
    base = tmp_path / "base"
    (base / "runtime").mkdir(parents=True)
    os.link(outside, base / "runtime" / f"{name}.tmp")

    if name == pointer.POINTER_FILE:
        pointer.switch_to(base, staged(base, NEW))
    else:
        pointer.write_prepared(base, NEW)

    assert outside.read_text(encoding="utf-8") == "keep"
    names = {item.name for item in (base / "runtime").iterdir()}
    assert names == {name, f"{name}.tmp"}


@pytest.mark.parametrize("name", [pointer.POINTER_FILE, pointer.PREPARED_FILE])
def test_writing_into_a_linked_runtime_folder_is_refused(tmp_path: Path, name: str) -> None:
    base, outside = tmp_path / "base", tmp_path / "outside"
    base.mkdir()
    outside.mkdir()
    (outside / name).write_text("keep", encoding="utf-8")
    link_folder(base / "runtime", outside)

    with pytest.raises(OSError, match="link"):
        if name == pointer.POINTER_FILE:
            pointer.switch_to(base, staged(base, NEW))
        else:
            pointer.write_prepared(base, NEW)

    assert [item.name for item in outside.iterdir()] == [name]
    assert (outside / name).read_text(encoding="utf-8") == "keep"


def test_a_refused_switch_keeps_the_version_in_use_and_is_logged(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    base, outside = tmp_path / "base", tmp_path / "outside"
    source = base / "app"
    source.mkdir(parents=True)
    outside.mkdir()
    link_folder(base / "runtime", outside)
    slot = make_dirs(base, NEW)
    for item in ("pyproject.toml", "tools/run-agent.ps1", ".version"):
        (slot.app / item).parent.mkdir(exist_ok=True)
        (slot.app / item).touch()
    (slot.venv / "Scripts").mkdir()
    (slot.venv / "Scripts" / "python.exe").touch()
    put(base, pointer.PREPARED_FILE, json.dumps(slot_body(NEW)))

    result = apply_prepared(source, ignore_deferral=True)

    assert result.outcome == "failed"
    assert pointer.current_app(base) == source
    assert not (outside / pointer.POINTER_FILE).exists()
    assert not trial_marker(source).exists()
    assert any("link" in r.message for r in caplog.records if r.levelname == "WARNING")


def test_writing_works_when_the_installation_folder_itself_is_linked(tmp_path: Path) -> None:
    real, base = tmp_path / "real", tmp_path / "base"
    real.mkdir()
    link_folder(base, real)

    written = pointer.switch_to(base, staged(base, NEW))
    pointer.write_prepared(base, NEW)

    assert pointer.read(base) == written
    assert (real / "runtime" / pointer.PREPARED_FILE).is_file()


def test_a_failed_replace_leaves_no_temporary_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(os, "replace", refuse_replace)
    with pytest.raises(PermissionError):
        pointer.write_prepared(tmp_path, NEW)
    assert list((tmp_path / "runtime").iterdir()) == []
