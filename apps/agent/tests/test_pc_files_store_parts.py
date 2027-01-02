"""The parts of unfinished transfers: limits, disk reserve, cleaning and records."""

import os
import time
from pathlib import Path

import pytest

from tests.support_pc_store import (
    OTHER,
    TRANSFER,
    open_store,
    part,
    parts,
    refused,
    send,
)
from uniover_agent.adapters import pc_files_store
from uniover_agent.adapters.installation import installation_base
from uniover_agent.adapters.pc_files_store import Limits
from uniover_agent.core.pc.files.paths import FileRefusedError

pytest_plugins = ["tests.support_pc_store"]


def test_the_size_limit_and_the_disk_reserve_are_kept(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = open_store(root, Limits(max_bytes=10, keep_free=100))
    refused("too_big", lambda: store.begin(TRANSFER, 11))
    refused("too_big", lambda: store.begin(TRANSFER, -1))
    refused("too_big", lambda: send(store, b"x" * 11))
    free = 110
    monkeypatch.setattr(pc_files_store, "_free_bytes", lambda _: free)
    assert store.begin(TRANSFER, 10) == 0
    free = 109
    refused("no_space", lambda: store.begin(TRANSFER, 10))
    refused("no_space", lambda: send(store, b"x" * 10))
    assert part(root).stat().st_size == 0


def test_a_refusal_for_space_leaves_no_new_part_and_keeps_the_one_that_resumes(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store, free = open_store(root, Limits(keep_free=100)), 109
    monkeypatch.setattr(pc_files_store, "_free_bytes", lambda _: free)
    refused("no_space", lambda: store.begin(TRANSFER, 10))
    assert os.listdir(root) == []
    free = 110
    assert store.begin(TRANSFER, 10) == 0
    free = 109
    refused("no_space", lambda: store.begin(TRANSFER, 10))
    refused("no_space", lambda: store.begin(OTHER, 10))
    assert parts(root) == [f"{TRANSFER}.part"]


def numbered(number: int) -> str:
    return f"0a1b2c3d-0000-4000-8000-{number:012}"


def test_the_oldest_parts_leave_when_a_new_one_goes_over_the_limit(root: Path) -> None:
    store = open_store(root, Limits(max_parts=3))
    now = time.time()
    for number in range(5):
        store.begin(numbered(number), 5)
        os.utime(part(root, numbered(number)), (now - 100 + number, now - 100 + number))
    # Without a new part to make, only the age counts; one that resumes makes no new part.
    assert store.clean_parts() == 0
    assert store.clean_parts(numbered(0)) == 0
    # Room for the new one: two of the five stay.
    assert store.clean_parts(numbered(9)) == 3
    assert parts(root) == [f"{numbered(number)}.part" for number in (3, 4)]
    assert store.clean_parts(numbered(9)) == 0


def test_an_old_part_counts_for_the_limit_when_it_leaves(root: Path) -> None:
    store = open_store(root, Limits(max_parts=3, part_hours=24))
    for number in range(3):
        store.begin(numbered(number), 5)
    os.utime(part(root, numbered(1)), (1000, 1000))
    assert store.clean_parts(numbered(9)) == 1
    assert parts(root) == [f"{numbered(number)}.part" for number in (0, 2)]


def test_the_part_in_use_stays_and_the_next_oldest_leaves(root: Path) -> None:
    store = open_store(root, Limits(max_parts=3))
    now = time.time()
    for number in range(3):
        store.begin(numbered(number), 5)
        os.utime(part(root, numbered(number)), (now - 100 + number, now - 100 + number))
    # As a copy holds its own part while it is being written.
    with store.part(numbered(0)):
        assert store.clean_parts(numbered(9)) == 1
    assert parts(root) == [f"{numbered(number)}.part" for number in (0, 2)]


def test_cancelling_removes_only_that_part(root: Path) -> None:
    store = open_store(root)
    store.cancel(TRANSFER)
    assert not (root / ".uniover-partes").exists()
    store.begin(TRANSFER, 5)
    store.begin(OTHER, 5)
    store.cancel(TRANSFER)
    store.cancel(TRANSFER)
    assert parts(root) == [f"{OTHER}.part"]


def test_the_cleaning_removes_only_old_parts_of_its_own(root: Path) -> None:
    store = open_store(root, Limits(part_hours=24))
    assert store.clean_parts() == 0
    assert not (root / ".uniover-partes").exists()
    store.begin(TRANSFER, 5)
    store.begin(OTHER, 5)
    folder = root / ".uniover-partes"
    kept = ["notes.txt", "x.part", f"{TRANSFER}.part.bak", f"{TRANSFER[:-1]}3.part"]
    for name in kept[:-1]:
        (folder / name).write_bytes(b"x")
    (folder / kept[-1]).mkdir()
    (root / f"{TRANSFER}.part").write_bytes(b"x")
    old = part(root).stat().st_mtime - 25 * 3600
    for path in (*folder.iterdir(), root / f"{TRANSFER}.part"):
        if path != part(root, OTHER):
            os.utime(path, (old, old))
    assert store.clean_parts() == 1
    assert parts(root) == sorted([*kept, f"{OTHER}.part"])
    assert (root / f"{TRANSFER}.part").exists()


def test_a_part_the_agent_did_not_make_is_never_touched(root: Path) -> None:
    folder = root / ".uniover-partes"
    folder.mkdir()
    part(root).write_bytes(b"of the user")
    os.utime(part(root), (1000, 1000))
    store = open_store(root)
    assert store.clean_parts() == 0
    store.cancel(TRANSFER)
    refused("changed", lambda: store.begin(TRANSFER, 5))
    refused("changed", lambda: send(store, b"12345"))
    refused("changed", lambda: store.finish(TRANSFER, 11, ["a.txt"]))
    assert part(root).read_bytes() == b"of the user"
    assert os.listdir(root) == [".uniover-partes"]


def test_a_file_put_in_the_place_of_a_part_is_never_removed(root: Path) -> None:
    store = open_store(root)
    store.begin(TRANSFER, 5)
    part(root).rename(root / "moved")
    part(root).write_bytes(b"of the user")
    os.utime(part(root), (1000, 1000))
    assert store.clean_parts() == 0
    store.cancel(TRANSFER)
    assert part(root).read_bytes() == b"of the user"


def test_the_parts_are_still_known_after_a_restart_and_forgotten_at_their_end(root: Path) -> None:
    records = installation_base() / "runtime" / "pc-files-parts"
    for transfer in (TRANSFER, OTHER):
        open_store(root).begin(transfer, 0)
    assert len(os.listdir(records)) == 2
    open_store(root).finish(TRANSFER, 0, ["a.txt"])
    os.utime(part(root, OTHER), (1000, 1000))
    assert open_store(root).clean_parts() == 1
    assert (parts(root), os.listdir(records)) == ([], [])


def test_a_part_that_cannot_be_recorded_is_not_left_behind(root: Path) -> None:
    records = installation_base() / "runtime" / "pc-files-parts"
    records.parent.mkdir(parents=True)
    records.write_bytes(b"in the way")
    refused("denied", lambda: open_store(root).begin(TRANSFER, 5))
    assert parts(root) == []


def test_a_refusal_for_space_says_how_much_is_missing(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(pc_files_store, "_free_bytes", lambda _: 109)
    with pytest.raises(FileRefusedError) as error:
        open_store(root, Limits(keep_free=100)).begin(TRANSFER, 10)
    assert (error.value.reason, error.value.missing) == ("no_space", 1)
