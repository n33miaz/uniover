"""Listing and reading in the PC file store."""

import hashlib
import os
import sys
from pathlib import Path

import pytest

from tests.support_pc_store import (
    OFFLINE,
    open_store,
    read,
    refused,
    set_attributes,
)
from uniover_agent.adapters.pc_files_store import BLOCK_BYTES, Limits
from uniover_agent.core.pc.files.paths import FileRefusedError

if sys.platform != "win32":
    pytest.skip("precisa do Windows", allow_module_level=True)

import _winapi

pytest_plugins = ["tests.support_pc_store"]


# Listing


def test_folders_come_first_and_each_entry_says_what_it_is(root: Path) -> None:
    (root / "b.txt").write_bytes(b"12345")
    (root / "A.txt").write_bytes(b"")
    (root / "z").mkdir()
    os.utime(root / "b.txt", (1000, 1000))
    entries = open_store(root).list().entries
    assert [(e.name, e.folder, e.size, e.on_pc) for e in entries] == [
        ("z", True, 0, True),
        ("A.txt", False, 0, True),
        ("b.txt", False, 5, True),
    ]
    assert entries[2].modified == 1000


def test_a_long_folder_is_listed_in_pages(root: Path) -> None:
    for number in range(5):
        (root / f"{number}.txt").touch()
    store = open_store(root, Limits(page=2))
    seen: list[str] = []
    after: int | None = 0
    sizes = []
    while after is not None:
        page = store.list(after=after)
        sizes.append(len(page.entries))
        seen += [entry.name for entry in page.entries]
        after = page.next
    assert sizes == [2, 2, 1]
    assert seen == [f"{number}.txt" for number in range(5)]


def test_a_name_that_cannot_be_addressed_is_not_listed(root: Path) -> None:
    (root / "cafe\u0301.txt").touch()
    (root / ".uniover-partes").mkdir()
    assert open_store(root).list().entries == ()


def test_a_file_that_is_only_in_the_cloud_is_shown_and_never_fetched(root: Path) -> None:
    (root / "photo.jpg").write_bytes(b"x")
    set_attributes(root / "photo.jpg", OFFLINE)
    store = open_store(root)
    assert [(e.name, e.on_pc) for e in store.list().entries] == [("photo.jpg", False)]
    refused("cloud", lambda: read(store, "photo.jpg"))


# Reading


def test_a_file_is_read_in_blocks_with_their_digest(root: Path) -> None:
    data = os.urandom(BLOCK_BYTES + 10)
    (root / "a.bin").write_bytes(data)
    with open_store(root).read(["a.bin"]) as file:
        assert file.size == len(data)
        blocks = [file.block(0), file.block(BLOCK_BYTES)]
        assert file.block(len(data))[0] == b""
    assert b"".join(block for block, _ in blocks) == data
    assert all(hashlib.sha256(block).digest() == digest for block, digest in blocks)


def test_a_missing_file_a_folder_and_a_bad_name_are_refused(root: Path) -> None:
    (root / "folder").mkdir()
    (root / "file.txt").touch()
    store = open_store(root)
    refused("missing", lambda: read(store, "nothing.txt"))
    refused("missing", lambda: read(store, "nothing", "file.txt"))
    refused("missing", lambda: read(store, "folder"))
    refused("missing", lambda: store.list(["file.txt"]))
    refused("name", lambda: read(store, "..", "outside.txt"))
    refused("name", lambda: read(store))


def test_a_file_above_the_size_limit_is_refused(root: Path) -> None:
    (root / "a.bin").write_bytes(b"12345")
    assert read(open_store(root, Limits(max_bytes=5)), "a.bin") == b"12345"
    refused("too_big", lambda: read(open_store(root, Limits(max_bytes=4)), "a.bin"))


@pytest.mark.parametrize("data", [b"1234567", b"12", b"54321"], ids=["grown", "cut", "rewritten"])
def test_a_file_changed_during_the_reading_is_refused(root: Path, data: bytes) -> None:
    (root / "a.txt").write_bytes(b"12345")
    with open_store(root).read(["a.txt"]) as file:
        file.block(0)
        (root / "a.txt").write_bytes(data)
        os.utime(root / "a.txt", (1000, 1000))
        refused("changed", lambda: file.block(0))


def test_a_file_held_by_another_program_is_refused(root: Path) -> None:
    (root / "a.txt").write_bytes(b"x")
    handle = _winapi.CreateFile(str(root / "a.txt"), 0xC0000000, 0, 0, 3, 0, 0)
    try:
        refused("busy", lambda: read(open_store(root), "a.txt"))
    finally:
        _winapi.CloseHandle(handle)


def test_a_refusal_never_carries_a_path(root: Path) -> None:
    with pytest.raises(FileRefusedError) as error:
        read(open_store(root), "secret.txt")
    assert "secret" not in str(error.value)


def test_no_handle_is_left_open(root: Path) -> None:
    (root / "sub").mkdir()
    (root / "sub" / "a.txt").write_bytes(b"x")
    store = open_store(root)
    read(store, "sub", "a.txt")
    store.list(["sub"])
    refused("missing", lambda: read(store, "sub", "b.txt"))
    (root / "sub").rename(root / "moved")
    root.rename(root.with_name("free"))


def test_the_newest_items_can_come_first(root: Path) -> None:
    for number, name in enumerate(("b.txt", "c.txt", "a.txt")):
        (root / name).touch()
        os.utime(root / name, (number, number))
    names = [entry.name for entry in open_store(root).list(recent=True).entries]
    assert names == ["a.txt", "c.txt", "b.txt"]


def test_the_state_of_a_file_changes_with_it_and_a_taken_name_is_seen(root: Path) -> None:
    (root / "a.txt").write_bytes(b"12345")
    store = open_store(root)
    state = store.state(["a.txt"])
    assert state[0] == 5
    os.utime(root / "a.txt", (1000, 1000))
    assert store.state(["a.txt"]) != state
    assert store.taken(["A.TXT"])
    assert not store.taken(["b.txt"])
    refused("name", lambda: store.taken(["..", "a.txt"]))
    refused("name", lambda: store.taken([]))
