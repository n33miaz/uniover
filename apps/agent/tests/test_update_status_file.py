"""Estado da auto-atualização: arquivo local."""

import json
import os
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.update_basics import UpdateResult
from uniover_agent.adapters.update_status import (
    STATUS_FILE,
    FileUpdateStatus,
    default_status_path,
    record_failure,
    record_result,
    record_status,
    record_updating,
)

from .support_update_status import LATEST, NEW, NOW, OLD, STAMP


def installation(tmp_path: Path, *, version: str | None = OLD) -> tuple[Path, Path]:
    source = tmp_path / "app"
    source.mkdir()
    if version:
        (source / ".version").write_text(version + "\n", encoding="utf-8")
    return source, tmp_path / "runtime" / STATUS_FILE


def reader(source: Path, path: Path) -> FileUpdateStatus:
    return FileUpdateStatus(path, source, lambda: NOW)


def test_without_a_state_file_the_installed_version_is_still_reported(tmp_path: Path) -> None:
    source, path = installation(tmp_path)
    status = reader(source, path).read()
    assert (status.outcome, status.installed_sha) == ("not_checked", OLD)
    assert status.installed_at is not None and status.installed_at.endswith("Z")
    assert status.previous_sha is None


@pytest.mark.parametrize(
    "content",
    [b"", b"{", b"[1, 2]", b'"texto"', b"\xff\xfe\x00", b"null", b'{"outcome": {"a": 1}}'],
)
def test_a_corrupt_state_file_never_breaks_the_reader(tmp_path: Path, content: bytes) -> None:
    source, path = installation(tmp_path)
    path.parent.mkdir()
    path.write_bytes(content)
    status = reader(source, path).read()
    assert (status.outcome, status.installed_sha) == ("not_checked", OLD)


def test_an_oversized_state_file_is_ignored(tmp_path: Path) -> None:
    source, path = installation(tmp_path)
    path.parent.mkdir()
    path.write_text(json.dumps({"outcome": "updated", "reason": "x" * 50_000}), encoding="utf-8")
    assert reader(source, path).read().outcome == "not_checked"


def test_the_previous_version_comes_from_the_folder_next_to_app(tmp_path: Path) -> None:
    source, path = installation(tmp_path)
    previous = tmp_path / "app.previous"
    care = previous / "src" / "uniover_agent" / "adapters"
    care.mkdir(parents=True)
    (care / "maintenance_signals.py").write_text("", encoding="utf-8")
    (previous / ".version").write_text(NEW + "\n", encoding="utf-8")
    assert reader(source, path).read().previous_sha == NEW


def test_a_previous_version_without_remote_care_is_not_offered_to_go_back_to(
    tmp_path: Path,
) -> None:
    source, path = installation(tmp_path)
    previous = tmp_path / "app.previous"
    previous.mkdir()
    (previous / ".version").write_text(NEW + "\n", encoding="utf-8")
    assert reader(source, path).read().previous_sha is None


def test_running_without_a_version_file_is_not_an_error(tmp_path: Path) -> None:
    source, path = installation(tmp_path, version=None)
    status = reader(source, path).read()
    assert (status.installed_sha, status.installed_at) == (None, None)


def test_writes_merge_clear_with_none_and_leave_no_temp_file(tmp_path: Path) -> None:
    _, path = installation(tmp_path)
    record_status(path, {"outcome": "failed", "reason": "um", "latestSha": LATEST})
    record_status(path, {"outcome": "up_to_date", "reason": None})
    assert json.loads(path.read_text(encoding="utf-8")) == {
        "outcome": "up_to_date",
        "latestSha": LATEST,
    }
    assert [p.name for p in path.parent.iterdir()] == [STATUS_FILE]


def test_a_brief_lock_on_the_state_file_does_not_lose_the_result(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, path = installation(tmp_path)
    record_status(path, {"outcome": "failed"})
    real = os.replace
    refusals = 2

    def held_by_a_reader(source: Path, target: Path) -> None:
        nonlocal refusals
        if refusals:
            refusals -= 1
            raise PermissionError(13, "file in use")
        real(source, target)

    monkeypatch.setattr(os, "replace", held_by_a_reader)

    record_status(path, {"outcome": "up_to_date"})

    assert json.loads(path.read_text(encoding="utf-8")) == {"outcome": "up_to_date"}


def test_a_state_that_cannot_be_written_is_only_a_warning(tmp_path: Path) -> None:
    blocker = tmp_path / "runtime"
    blocker.write_text("sou um arquivo", encoding="utf-8")
    record_status(blocker / STATUS_FILE, {"outcome": "updating"})


def test_the_default_path_lives_in_the_runtime_folder_of_the_installation() -> None:
    assert default_status_path().parts[-2:] == ("runtime", STATUS_FILE)
    assert default_status_path().is_relative_to(Path(os.environ["LOCALAPPDATA"]))


def test_results_of_each_kind_are_recorded(tmp_path: Path) -> None:
    _, path = installation(tmp_path)
    record_status(path, {"rolledBack": True, "blockedSha": NEW, "nextCheckAt": STAMP})

    def state() -> dict[str, Any]:
        loaded: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
        return loaded

    record_updating(path, NOW)
    assert state()["outcome"] == "updating"
    record_result(path, UpdateResult(False, "m", "up_to_date", latest=LATEST), NOW)
    assert state()["outcome"] == "up_to_date" and state()["rolledBack"] is True
    record_result(path, UpdateResult(False, "m", "blocked", latest=NEW, blocked=NEW), NOW)
    assert state()["outcome"] == "blocked" and state()["blockedSha"] == NEW
    record_result(path, UpdateResult(False, "não atualizei agora: sem rede", "failed"), NOW)
    assert state()["reason"] == "não atualizei agora: sem rede".encode().decode()
    assert state()["latestSha"] == NEW  # a checagem que falhou não apaga o que se sabia
    record_result(path, UpdateResult(True, "ok", "updated", latest=LATEST), NOW)
    assert (state()["outcome"], "rolledBack" in state(), "blockedSha" in state()) == (
        "updated",
        False,
        False,
    )
    assert state()["nextCheckAt"] == STAMP  # o que é do supervisor fica
    record_result(path, UpdateResult(False, "sem instalação"), NOW)  # sem `outcome`: nada
    assert state()["outcome"] == "updated"
    record_failure(path, "erro inesperado", NOW)
    assert state()["outcome"] == "failed"
