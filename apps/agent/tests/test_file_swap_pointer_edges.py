"""Edge cases of the atomic swap and of the current-version pointer: exact limits, empty input,
read and write failures, repetition."""

import asyncio
import json
import os
import shutil
import time
from pathlib import Path

import pytest

from uniover_agent.adapters import current_pointer as pointer
from uniover_agent.adapters.current_pointer import Pointer, Slot
from uniover_agent.adapters.file_swap import REPLACE_PAUSE_SECONDS, replace_file

SHA_A = "a" * 40
SHA_B = "b" * 40
SHA_C = "c" * 40


def fake_replace(monkeypatch: pytest.MonkeyPatch, failures: int) -> tuple[list[int], list[float]]:
    """`os.replace` that raises `PermissionError` `failures` times and then succeeds."""
    calls: list[int] = []
    pauses: list[float] = []

    def replace(*_args: object) -> None:
        calls.append(1)
        if len(calls) <= failures:
            raise PermissionError("file in use")

    monkeypatch.setattr(os, "replace", replace)
    monkeypatch.setattr(time, "sleep", pauses.append)
    return calls, pauses


def write_pointer_file(base: Path, body: object) -> Path:
    path = pointer.pointer_path(base)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(body if isinstance(body, str) else json.dumps(body), encoding="utf-8")
    return path


def slot_body(
    sha: str | None = SHA_A, app: str = "app", venv: str = "runtime/venv"
) -> dict[str, str | None]:
    return {"sha": sha, "app": app, "venv": venv}


# --- file_swap ---


def test_a_swap_that_works_the_first_time_never_pauses(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls, pauses = fake_replace(monkeypatch, failures=0)
    replace_file(tmp_path / "a", tmp_path / "b")
    assert (len(calls), pauses) == (1, [])


def test_a_swap_that_passes_on_the_last_attempt_does_not_raise(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls, pauses = fake_replace(monkeypatch, failures=2)
    replace_file(tmp_path / "a", tmp_path / "b", attempts=3)
    assert len(calls) == 3
    assert len(pauses) == 2


def test_a_single_attempt_raises_at_once_without_pausing(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls, pauses = fake_replace(monkeypatch, failures=5)
    with pytest.raises(PermissionError):
        replace_file(tmp_path / "a", tmp_path / "b", attempts=1)
    assert (len(calls), pauses) == (1, [])


def test_the_pauses_grow_linearly_from_the_base_pause(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _calls, pauses = fake_replace(monkeypatch, failures=10)
    with pytest.raises(PermissionError):
        replace_file(tmp_path / "a", tmp_path / "b", attempts=4, pause_seconds=0.5)
    assert pauses == [0.5, 1.0, 1.5]
    assert REPLACE_PAUSE_SECONDS > 0


def test_inside_an_event_loop_the_attempts_run_without_sleeping(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls, pauses = fake_replace(monkeypatch, failures=10)

    async def run() -> None:
        with pytest.raises(PermissionError):
            replace_file(tmp_path / "a", tmp_path / "b", attempts=3)

    asyncio.run(run())
    assert (len(calls), pauses) == (3, [])


def test_a_missing_source_is_raised_at_once_and_the_target_is_kept(tmp_path: Path) -> None:
    target = tmp_path / "target.txt"
    target.write_text("old", encoding="utf-8")
    with pytest.raises(FileNotFoundError):
        replace_file(tmp_path / "missing.txt", target)
    assert target.read_text(encoding="utf-8") == "old"


def test_the_swap_overwrites_an_existing_target_and_consumes_the_source(tmp_path: Path) -> None:
    source, target = tmp_path / "source.txt", tmp_path / "target.txt"
    source.write_text("new", encoding="utf-8")
    target.write_text("old", encoding="utf-8")
    replace_file(source, target)
    assert target.read_text(encoding="utf-8") == "new"
    assert not source.exists()


def test_swapping_an_empty_file_gives_an_empty_target(tmp_path: Path) -> None:
    source, target = tmp_path / "source.txt", tmp_path / "target.txt"
    source.write_bytes(b"")
    target.write_text("old", encoding="utf-8")
    replace_file(source, target)
    assert target.read_bytes() == b""


def test_repeating_the_swap_after_it_consumed_the_source_fails_loudly(tmp_path: Path) -> None:
    source, target = tmp_path / "source.txt", tmp_path / "target.txt"
    source.write_text("new", encoding="utf-8")
    replace_file(source, target)
    with pytest.raises(FileNotFoundError):
        replace_file(source, target)
    assert target.read_text(encoding="utf-8") == "new"


# --- the pointer file: limits ---


def padded_pointer(size: int) -> str:
    body = json.dumps({"current": slot_body()})
    return body + " " * (size - len(body))


def test_a_pointer_file_of_exactly_the_size_limit_is_read(tmp_path: Path) -> None:
    write_pointer_file(tmp_path, padded_pointer(4096))
    assert pointer.read(tmp_path) is not None


def test_a_pointer_file_one_byte_over_the_limit_is_ignored(tmp_path: Path) -> None:
    write_pointer_file(tmp_path, padded_pointer(4097))
    assert pointer.read(tmp_path) is None


def test_a_path_of_exactly_the_character_limit_is_kept(tmp_path: Path) -> None:
    write_pointer_file(tmp_path, {"current": slot_body(app="a" * 260)})
    read = pointer.read(tmp_path)
    assert read is not None
    assert read.current.app == tmp_path / ("a" * 260)


def test_a_path_one_character_over_the_limit_is_ignored(tmp_path: Path) -> None:
    write_pointer_file(tmp_path, {"current": slot_body(venv="a" * 261)})
    assert pointer.read(tmp_path) is None


@pytest.mark.parametrize("sha", ["a" * 39, "a" * 41, "A" * 40, "g" * 40, "", None, 5])
def test_a_sha_that_is_not_forty_lowercase_hex_digits_becomes_unknown(
    tmp_path: Path, sha: object
) -> None:
    write_pointer_file(tmp_path, {"current": slot_body(sha=sha)})  # type: ignore[arg-type]
    read = pointer.read(tmp_path)
    assert read is not None
    assert read.current.sha is None


def test_a_sha_of_exactly_forty_hex_digits_is_kept(tmp_path: Path) -> None:
    write_pointer_file(tmp_path, {"current": slot_body(sha="0123456789abcdef" * 2 + "01234567")})
    read = pointer.read(tmp_path)
    assert read is not None
    assert read.current.sha == "0123456789abcdef" * 2 + "01234567"


# --- the pointer file: empty and odd shapes ---


@pytest.mark.parametrize("previous", [None, {}, [], "", 0, False])
def test_an_empty_previous_means_there_is_no_previous(tmp_path: Path, previous: object) -> None:
    write_pointer_file(tmp_path, {"current": slot_body(), "previous": previous})
    read = pointer.read(tmp_path)
    assert read is not None
    assert read.previous is None


def test_an_unsafe_previous_is_dropped_but_the_current_is_kept(tmp_path: Path) -> None:
    write_pointer_file(tmp_path, {"current": slot_body(), "previous": slot_body(app="..\\x")})
    read = pointer.read(tmp_path)
    assert read is not None
    assert read.previous is None


def test_a_slot_missing_the_venv_is_ignored(tmp_path: Path) -> None:
    write_pointer_file(tmp_path, {"current": {"sha": SHA_A, "app": "app"}})
    assert pointer.read(tmp_path) is None


def test_a_pointer_file_with_a_byte_order_mark_is_read(tmp_path: Path) -> None:
    path = pointer.pointer_path(tmp_path)
    path.parent.mkdir(parents=True)
    path.write_bytes(b"\xef\xbb\xbf" + json.dumps({"current": slot_body()}).encode("utf-8"))
    assert pointer.read(tmp_path) is not None


def test_a_pointer_file_that_is_not_utf8_is_ignored(tmp_path: Path) -> None:
    path = pointer.pointer_path(tmp_path)
    path.parent.mkdir(parents=True)
    path.write_bytes(b'{"current": "\xff\xfe"}')
    assert pointer.read(tmp_path) is None


def test_a_forward_slash_parent_reference_is_ignored(tmp_path: Path) -> None:
    write_pointer_file(tmp_path, {"current": slot_body(app="app/../../out")})
    assert pointer.read(tmp_path) is None


# --- read and write failures ---


def test_a_pointer_that_is_a_folder_reads_as_no_pointer(tmp_path: Path) -> None:
    pointer.pointer_path(tmp_path).mkdir(parents=True)
    assert pointer.read(tmp_path) is None
    assert pointer.resolve(tmp_path).explicit is False


def test_a_failing_read_means_the_layout_from_before(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    write_pointer_file(tmp_path, {"current": slot_body()})

    def refuse(*_args: object, **_kwargs: object) -> str:
        raise PermissionError("locked")

    monkeypatch.setattr(Path, "read_text", refuse)
    assert pointer.read(tmp_path) is None
    assert pointer.read_prepared(tmp_path) is None


def test_a_failed_swap_on_write_keeps_the_old_pointer_whole(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    first = Slot(SHA_A, tmp_path / "app", tmp_path / "runtime" / "venv")
    pointer.write(tmp_path, Pointer(first, None, explicit=True))
    before = pointer.pointer_path(tmp_path).read_bytes()

    def refuse(*_args: object) -> None:
        raise PermissionError("locked")

    monkeypatch.setattr(os, "replace", refuse)
    second = Slot(SHA_B, tmp_path / "app.staging" / SHA_B, tmp_path / "runtime" / f"venv-{SHA_B}")
    with pytest.raises(PermissionError):
        pointer.write(tmp_path, Pointer(second, first, explicit=True))
    assert pointer.pointer_path(tmp_path).read_bytes() == before


def test_a_failed_write_of_the_temp_file_leaves_no_pointer(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    def refuse(*_args: object, **_kwargs: object) -> int:
        raise OSError("disk full")

    monkeypatch.setattr(Path, "write_text", refuse)
    slot = Slot(SHA_A, tmp_path / "app", tmp_path / "runtime" / "venv")
    with pytest.raises(OSError, match="disk full"):
        pointer.write(tmp_path, Pointer(slot, None, explicit=True))
    assert not pointer.pointer_path(tmp_path).exists()


def test_a_slot_outside_the_installation_cannot_be_written(tmp_path: Path) -> None:
    base = tmp_path / "install"
    base.mkdir()
    outside = Slot(SHA_A, tmp_path / "elsewhere", base / "runtime" / "venv")
    with pytest.raises(ValueError):
        pointer.write(base, Pointer(outside, None, explicit=True))
    assert not pointer.pointer_path(base).exists()


def test_writing_the_prepared_mark_fails_when_the_swap_is_refused(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    def refuse(*_args: object) -> None:
        raise PermissionError("locked")

    monkeypatch.setattr(os, "replace", refuse)
    with pytest.raises(PermissionError):
        pointer.write_prepared(tmp_path, SHA_A)
    assert not pointer.prepared_path(tmp_path).exists()


# --- repetition ---


def test_writing_the_same_pointer_twice_gives_the_same_file(tmp_path: Path) -> None:
    slot = Slot(SHA_A, tmp_path / "app", tmp_path / "runtime" / "venv")
    value = Pointer(slot, None, explicit=True)
    pointer.write(tmp_path, value)
    first = pointer.pointer_path(tmp_path).read_bytes()
    pointer.write(tmp_path, value)
    assert pointer.pointer_path(tmp_path).read_bytes() == first
    assert not pointer.pointer_path(tmp_path).with_name("current.json.tmp").exists()


def test_a_pointer_without_previous_drops_the_previous_key(tmp_path: Path) -> None:
    slot = Slot(SHA_A, tmp_path / "app", tmp_path / "runtime" / "venv")
    pointer.write(tmp_path, Pointer(slot, slot, explicit=True))
    pointer.write(tmp_path, Pointer(slot, None, explicit=True))
    assert "previous" not in json.loads(pointer.pointer_path(tmp_path).read_text("utf-8"))


def test_the_first_switch_from_the_old_layout_keeps_it_as_the_previous(tmp_path: Path) -> None:
    target = pointer.Slot(
        SHA_A, pointer.staged_app(tmp_path, SHA_A), pointer.staged_venv(tmp_path, SHA_A)
    )
    after = pointer.switch_to(tmp_path, target)
    assert after.previous == pointer.legacy_slot(tmp_path)


def test_clearing_a_missing_prepared_mark_twice_is_quiet(tmp_path: Path) -> None:
    pointer.clear_prepared(tmp_path)
    pointer.clear_prepared(tmp_path)


def test_a_refused_delete_of_the_prepared_mark_is_swallowed(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    pointer.write_prepared(tmp_path, SHA_A)

    def refuse(*_args: object, **_kwargs: object) -> None:
        raise PermissionError("locked")

    monkeypatch.setattr(Path, "unlink", refuse)
    pointer.clear_prepared(tmp_path)
    assert pointer.prepared_path(tmp_path).exists()


@pytest.mark.parametrize("body", ["", "[]", "null", '{"sha": "x"}', "{"])
def test_a_prepared_mark_with_an_odd_body_is_ignored(tmp_path: Path, body: str) -> None:
    path = pointer.prepared_path(tmp_path)
    path.parent.mkdir(parents=True)
    path.write_text(body, encoding="utf-8")
    assert pointer.read_prepared(tmp_path) is None


def test_a_prepared_mark_without_a_known_sha_is_ignored(tmp_path: Path) -> None:
    body = {"sha": None, "app": f"app.staging\\{SHA_A}", "venv": f"runtime\\venv-{SHA_A}"}
    path = pointer.prepared_path(tmp_path)
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps(body), encoding="utf-8")
    assert pointer.read_prepared(tmp_path) is None


# --- handover and pruning ---


@pytest.mark.parametrize("text", ["", "   \n", "a" * 39, "a" * 41, "A" * 40, "xyz"])
def test_a_handover_mark_that_is_not_a_sha_is_ignored(tmp_path: Path, text: str) -> None:
    path = tmp_path / "runtime" / pointer.HANDOVER_FILE
    path.parent.mkdir()
    path.write_text(text, encoding="ascii")
    assert pointer.handover_sha(tmp_path) is None


def test_a_handover_mark_with_surrounding_whitespace_is_read(tmp_path: Path) -> None:
    path = tmp_path / "runtime" / pointer.HANDOVER_FILE
    path.parent.mkdir()
    path.write_text(f"\n  {SHA_A}\r\n", encoding="ascii")
    assert pointer.handover_sha(tmp_path) == SHA_A


def test_a_handover_mark_with_non_ascii_bytes_is_ignored(tmp_path: Path) -> None:
    path = tmp_path / "runtime" / pointer.HANDOVER_FILE
    path.parent.mkdir()
    path.write_bytes(b"\xff\xfe" + SHA_A.encode("ascii"))
    assert pointer.handover_sha(tmp_path) is None


def test_pruning_an_installation_with_no_folders_removes_nothing(tmp_path: Path) -> None:
    assert pointer.prune(tmp_path) == []


def test_pruning_never_touches_names_that_are_not_a_full_sha(tmp_path: Path) -> None:
    keep = [
        tmp_path / pointer.STAGING_DIR / ("a" * 39),
        tmp_path / pointer.STAGING_DIR / ("A" * 40),
        tmp_path / "runtime" / f"{pointer.VENV_PREFIX}{'a' * 41}",
        tmp_path / "runtime" / f"other-{SHA_A}",
        tmp_path / "runtime" / SHA_A,
    ]
    for folder in keep:
        folder.mkdir(parents=True)
    assert pointer.prune(tmp_path) == []
    assert all(folder.is_dir() for folder in keep)


def test_pruning_ignores_plain_files_named_like_a_sha(tmp_path: Path) -> None:
    (tmp_path / pointer.STAGING_DIR).mkdir()
    stray = tmp_path / pointer.STAGING_DIR / SHA_A
    stray.write_text("x", encoding="utf-8")
    assert pointer.prune(tmp_path) == []
    assert stray.is_file()


def test_pruning_keeps_the_version_being_handed_over_before_the_pointer_names_it(
    tmp_path: Path,
) -> None:
    folder = pointer.staged_app(tmp_path, SHA_A)
    folder.mkdir(parents=True)
    (tmp_path / "runtime").mkdir()
    (tmp_path / "runtime" / pointer.HANDOVER_FILE).write_text(SHA_A, encoding="ascii")
    assert pointer.prune(tmp_path) == []
    assert folder.is_dir()


def test_pruning_a_stale_version_twice_reports_it_only_once(tmp_path: Path) -> None:
    pointer.staged_app(tmp_path, SHA_C).mkdir(parents=True)
    first = pointer.prune(tmp_path)
    assert first == [f"versão preparada antiga ({SHA_C[:12]})"]
    assert pointer.prune(tmp_path) == []


def test_a_folder_that_cannot_be_removed_is_not_reported_and_pruning_goes_on(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    pointer.staged_app(tmp_path, SHA_B).mkdir(parents=True)
    pointer.staged_app(tmp_path, SHA_C).mkdir(parents=True)
    attempts: list[str] = []

    def stubborn(item: object, *_args: object, **_kwargs: object) -> None:
        attempts.append(Path(str(item)).name)
        if Path(str(item)).name == SHA_B:
            raise PermissionError("in use")

    monkeypatch.setattr(shutil, "rmtree", stubborn)
    removed = pointer.prune(tmp_path)
    assert sorted(attempts) == [SHA_B, SHA_C]
    assert removed == [f"versão preparada antiga ({SHA_C[:12]})"]


def test_a_current_without_a_sha_does_not_protect_anything_extra(tmp_path: Path) -> None:
    pointer.staged_app(tmp_path, SHA_A).mkdir(parents=True)
    legacy = Pointer(pointer.legacy_slot(tmp_path), None, explicit=True)
    pointer.write(tmp_path, legacy)
    assert pointer.prune(tmp_path) == [f"versão preparada antiga ({SHA_A[:12]})"]


# --- defects found while writing these tests (kept as strict expected failures) ---


@pytest.mark.xfail(
    strict=True, reason="a path of just '.' resolves to the installation folder (#2084)"
)
def test_a_dot_path_is_not_accepted_as_the_app_folder(tmp_path: Path) -> None:
    write_pointer_file(tmp_path, {"current": slot_body(app=".")})
    assert pointer.read(tmp_path) is None


@pytest.mark.xfail(
    os.name == "nt",
    strict=True,
    reason="a path rooted without a drive ('\\x') replaces the installation folder on Windows"
    " (#2084)",
)
def test_a_rooted_path_without_a_drive_stays_inside_the_installation(tmp_path: Path) -> None:
    base = tmp_path / "install"
    write_pointer_file(base, {"current": slot_body(app="\\outside")})
    read = pointer.read(base)
    assert read is None or read.current.app.is_relative_to(base)


@pytest.mark.xfail(
    strict=True, reason="switching to the version already in use erases the rollback (#2084)"
)
def test_switching_to_the_version_already_in_use_keeps_the_real_previous(tmp_path: Path) -> None:
    older = Slot(SHA_A, pointer.staged_app(tmp_path, SHA_A), pointer.staged_venv(tmp_path, SHA_A))
    current = Slot(SHA_B, pointer.staged_app(tmp_path, SHA_B), pointer.staged_venv(tmp_path, SHA_B))
    pointer.write(tmp_path, Pointer(current, older, explicit=True))
    after = pointer.switch_to(tmp_path, current)
    assert after.previous == older
