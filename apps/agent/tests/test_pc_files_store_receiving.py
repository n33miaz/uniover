"""Receiving a file into the PC file store: whole, resumed and never through a link."""

import hashlib
import os
import sys
from pathlib import Path

import pytest

from tests.support_pc_store import (
    HIDDEN,
    OTHER,
    TRANSFER,
    LinkFolder,
    bin_in,
    open_store,
    part,
    parts,
    receive,
    refused,
    send,
    set_attributes,
)
from uniover_agent.adapters.pc_files_changes import recycle_file
from uniover_agent.adapters.pc_files_store import BLOCK_BYTES

if sys.platform != "win32":
    pytest.skip("precisa do Windows", allow_module_level=True)

pytest_plugins = ["tests.support_pc_store"]


@pytest.mark.parametrize("size", [0, 1, BLOCK_BYTES, 2 * BLOCK_BYTES + 5])
def test_a_received_file_only_appears_whole_and_leaves_no_part(root: Path, size: int) -> None:
    data = os.urandom(size)
    (root / "sub").mkdir()
    store = open_store(root)
    assert store.begin(TRANSFER, size) == 0
    assert send(store, data) == size
    assert os.listdir(root / "sub") == []
    assert store.finish(TRANSFER, size, ["sub", "Relatório.pdf"]) == "Relatório.pdf"
    assert (root / "sub" / "Relatório.pdf").read_bytes() == data
    assert parts(root) == []


def test_a_received_file_carries_the_mark_of_another_computer(root: Path) -> None:
    receive(open_store(root), b"x", "setup.exe")
    with open(f"{root / 'setup.exe'}:Zone.Identifier", encoding="ascii") as mark:
        assert "ZoneId=3" in mark.read()


def test_the_folder_of_parts_is_hidden_and_never_listed(root: Path) -> None:
    (root / ".uniover-partes").mkdir()
    store = open_store(root)
    store.begin(TRANSFER, 5)
    assert os.stat(root / ".uniover-partes").st_file_attributes & HIDDEN
    assert store.list().entries == ()


@pytest.mark.parametrize("extra", [0, 1, BLOCK_BYTES - 1])
@pytest.mark.parametrize("blocks", [0, 1, 2])
def test_a_cut_transfer_resumes_at_the_last_good_block(root: Path, blocks: int, extra: int) -> None:
    data = os.urandom(3 * BLOCK_BYTES + 7)
    held = blocks * BLOCK_BYTES
    store = open_store(root)
    store.begin(TRANSFER, len(data))
    part(root).write_bytes(data[:held] + b"?" * extra)
    offset = open_store(root).begin(TRANSFER, len(data))
    assert offset == held
    send(store, data, offset)
    store.finish(TRANSFER, len(data), ["a.bin"])
    assert (root / "a.bin").read_bytes() == data


def test_a_transfer_already_whole_resumes_at_its_end(root: Path) -> None:
    store = open_store(root)
    store.begin(TRANSFER, 5)
    send(store, b"12345")
    assert store.begin(TRANSFER, 5) == 5


def test_a_block_that_is_corrupted_or_out_of_place_is_never_written(root: Path) -> None:
    size = 2 * BLOCK_BYTES
    good = b"x" * BLOCK_BYTES
    digest = hashlib.sha256(good).digest()
    store = open_store(root)
    store.begin(TRANSFER, size)
    refused("corrupt", lambda: store.write(TRANSFER, size, 0, b"y" * BLOCK_BYTES, digest))
    short = hashlib.sha256(b"x").digest()
    refused("corrupt", lambda: store.write(TRANSFER, size, 0, b"x", short))
    refused("corrupt", lambda: store.write(TRANSFER, size, -BLOCK_BYTES, good, digest))
    refused("corrupt", lambda: store.write(TRANSFER, size, size, b"", hashlib.sha256().digest()))
    refused("changed", lambda: store.write(TRANSFER, size, BLOCK_BYTES, good, digest))
    assert part(root).stat().st_size == 0


def test_an_unfinished_or_unknown_transfer_cannot_be_finished(root: Path) -> None:
    store = open_store(root)
    refused("missing", lambda: store.finish(TRANSFER, 5, ["a.bin"]))
    refused("missing", lambda: send(store, b"12345"))
    store.begin(TRANSFER, 5)
    refused("changed", lambda: store.finish(TRANSFER, 5, ["a.bin"]))
    send(store, b"12345")
    refused("changed", lambda: store.begin(TRANSFER, 4))
    assert not (root / "a.bin").exists()


@pytest.mark.parametrize(
    "transfer", ["", "x", "..\\a", TRANSFER.upper(), TRANSFER + "\n", TRANSFER + ":s", "CON"]
)
def test_a_transfer_id_that_is_not_a_plain_uuid_is_refused(root: Path, transfer: str) -> None:
    store = open_store(root)
    refused("name", lambda: store.begin(transfer, 5))
    refused("name", lambda: store.cancel(transfer))
    refused("name", lambda: store.finish(transfer, 5, ["a.bin"]))
    refused("name", lambda: send(store, b"12345", transfer=transfer))


def test_a_name_already_taken_gets_a_number(root: Path) -> None:
    store = open_store(root)
    names = [receive(store, bytes([n]), "foto.tar.gz") for n in range(3)]
    assert names == ["foto.tar.gz", "foto.tar (2).gz", "foto.tar (3).gz"]
    assert [(root / name).read_bytes() for name in names] == [b"\0", b"\1", b"\2"]
    (root / "folder").mkdir()
    assert receive(store, b"x", "FOLDER") == "FOLDER (2)"


def test_a_store_without_a_bin_replaces_nothing(root: Path) -> None:
    (root / "a.txt").write_bytes(b"old")
    store = open_store(root)
    refused("denied", lambda: receive(store, b"new", "a.txt", replace=True))
    assert (root / "a.txt").read_bytes() == b"old"
    assert part(root).read_bytes() == b"new"


def test_a_file_is_replaced_only_when_asked(root: Path, home: Path) -> None:
    (root / "a.txt").write_bytes(b"old")
    store = open_store(root, recycle=bin_in(home / "bin"))
    assert receive(store, b"new", "a.txt", replace=True) == "a.txt"
    assert (root / "a.txt").read_bytes() == b"new"
    assert (home / "bin" / "a.txt").read_bytes() == b"old"
    assert receive(store, b"x", "b.txt", replace=True) == "b.txt"


def test_a_hidden_file_a_folder_or_a_second_name_is_never_replaced(
    root: Path, outside: Path
) -> None:
    (root / "hidden.txt").write_bytes(b"old")
    set_attributes(root / "hidden.txt", HIDDEN)
    (root / "folder").mkdir()
    os.link(outside / "file.txt", root / "linked.txt")
    store = open_store(root, recycle=recycle_file)
    refused("hidden", lambda: receive(store, b"new", "hidden.txt", replace=True))
    refused("missing", lambda: receive(store, b"new", "folder", replace=True))
    refused("link", lambda: receive(store, b"new", "linked.txt", replace=True))
    assert (root / "hidden.txt").read_bytes() == b"old"
    assert (outside / "file.txt").read_bytes() == b"outside"
    assert parts(root) == [f"{TRANSFER}.part"]


def test_a_file_is_never_received_through_a_link(
    root: Path, outside: Path, link_folder: LinkFolder
) -> None:
    store = open_store(root)
    link_folder(root / "link", outside)
    refused("link", lambda: receive(store, b"x", "link", "a.txt"))
    refused("name", lambda: receive(store, b"x", "..", "a.txt"))
    refused("name", lambda: receive(store, b"x"))
    refused("place", lambda: receive(store, b"x", ".uniover-partes", "a.txt"))
    assert os.listdir(outside) == ["file.txt"]


def test_a_folder_of_parts_that_is_a_link_is_refused(
    root: Path, outside: Path, link_folder: LinkFolder
) -> None:
    link_folder(root / ".uniover-partes", outside)
    (outside / f"{TRANSFER}.part").write_bytes(b"x")
    store = open_store(root)
    os.utime(outside / f"{TRANSFER}.part", (1000, 1000))
    refused("link", lambda: store.begin(TRANSFER, 5))
    refused("link", lambda: store.cancel(TRANSFER))
    refused("link", store.clean_parts)
    assert (outside / f"{TRANSFER}.part").read_bytes() == b"x"


def test_a_part_with_a_second_name_is_never_written(root: Path, outside: Path) -> None:
    store = open_store(root)
    store.begin(OTHER, 5)
    os.link(outside / "file.txt", part(root))
    refused("link", lambda: store.begin(TRANSFER, 5))
    assert (outside / "file.txt").read_bytes() == b"outside"


def test_a_name_taken_during_the_sending_can_be_refused_and_answered_later(
    root: Path, home: Path
) -> None:
    store = open_store(root, recycle=bin_in(home / "bin"))
    store.begin(TRANSFER, 3)
    send(store, b"new")
    (root / "a.txt").write_bytes(b"old")
    refused("exists", lambda: store.finish(TRANSFER, 3, ["a.txt"], refuse=True))
    assert (root / "a.txt").read_bytes() == b"old"
    assert store.finish(TRANSFER, 3, ["a.txt"], replace=True) == "a.txt"
    assert (root / "a.txt").read_bytes() == b"new"
