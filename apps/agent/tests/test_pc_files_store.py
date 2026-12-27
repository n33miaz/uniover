"""The PC file store on real temporary folders: nothing outside the root is ever reached."""

import asyncio
import ctypes
import hashlib
import os
import sys
import time
import uuid
from collections.abc import Callable, Iterator
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters import pc_files_open, pc_files_store
from uniover_agent.adapters.installation import installation_base
from uniover_agent.adapters.pc_files_changes import recycle_file
from uniover_agent.adapters.pc_files_store import (
    BLOCK_BYTES,
    Limits,
    PcFilesStore,
    Recycle,
    no_bin,
    system_places,
)
from uniover_agent.adapters.pc_files_worker import FilesSession, WorkerOffer
from uniover_agent.core.pc.files.frames import Block, BlockReceiver, ack, block_frames, parse
from uniover_agent.core.pc.files.paths import FileRefusedError, Places, root_refused
from uniover_agent.core.pc.files.transfer import Job

if sys.platform != "win32":
    pytest.skip("precisa do Windows", allow_module_level=True)

import _winapi

HIDDEN, SYSTEM, OFFLINE = 0x2, 0x4, 0x1000
LinkFolder = Callable[[Path, Path], None]


@pytest.fixture
def home(tmp_path: Path) -> Path:
    # The real path: the temporary folder may come with a short name.
    home = Path(os.path.realpath(tmp_path)) / "Users" / "me"
    (home / "Documents").mkdir(parents=True)
    return home


@pytest.fixture
def root(home: Path) -> Path:
    return home / "Documents"


@pytest.fixture
def outside(home: Path) -> Path:
    folder = home / "outside"
    folder.mkdir()
    (folder / "file.txt").write_bytes(b"outside")
    return folder


@pytest.fixture
def link_folder() -> Iterator[LinkFolder]:
    """Makes a junction, which needs no privilege; only the link itself is removed at the end."""
    links: list[Path] = []

    def make(link: Path, target: Path) -> None:
        _winapi.CreateJunction(str(target), str(link))
        links.append(link)

    yield make
    for link in links:
        link.unlink()


def places(home: Path) -> Places:
    return Places(str(home.parent), str(home), (str(home.parent.parent / "Windows"),))


def open_store(root: Path, limits: Limits | None = None, recycle: Recycle = no_bin) -> PcFilesStore:
    return PcFilesStore(root, places(root.parent), limits or Limits(), recycle)


def bin_in(folder: Path) -> Recycle:
    """A folder in the place of the Recycle Bin."""
    folder.mkdir()
    return lambda path: os.rename(path, folder / Path(path).name)


def set_attributes(path: Path, attributes: int) -> None:
    assert ctypes.windll.kernel32.SetFileAttributesW(str(path), attributes)


def read(store: PcFilesStore, *path: str) -> bytes:
    with store.read(path) as file:
        return file.block(0)[0]


def refused(reason: str, action: Callable[[], object]) -> None:
    with pytest.raises(FileRefusedError) as error:
        action()
    assert error.value.reason == reason


def symlink(link: Path, target: Path, *, folder: bool) -> None:
    try:
        link.symlink_to(target, target_is_directory=folder)
    except OSError:
        pytest.skip("symbolic links need a privilege this account does not have")


# Roots


def test_a_protected_place_is_refused_as_a_root(home: Path) -> None:
    for name in ("AppData", "AppData/Local/x"):
        (home / name).mkdir(parents=True)
    other = home.parent / "other" / "Documents"
    other.mkdir(parents=True)
    windows = home.parent.parent / "Windows"
    windows.mkdir()
    for folder in (home, home / "AppData", home / "AppData/Local/x", other, windows):
        refused("place", partial(PcFilesStore, folder, places(home), Limits()))


def test_a_drive_root_and_a_network_path_are_refused_without_being_opened(
    home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(pc_files_open, "_open", lambda *_, **__: pytest.fail("opened"))
    for text in (home.anchor, r"\\server\share\folder", r"\\?\UNC\server\share\folder"):
        refused("place", partial(PcFilesStore, Path(text), places(home), Limits()))


@pytest.mark.parametrize("kind", [0, 1, 2, 4, 5, 6])
def test_only_a_fixed_drive_can_hold_a_root(
    root: Path, monkeypatch: pytest.MonkeyPatch, kind: int
) -> None:
    monkeypatch.setattr(pc_files_store, "_drive_kind", lambda _: kind)
    refused("place", lambda: open_store(root))


def test_a_root_that_is_a_link_is_refused(
    home: Path, outside: Path, link_folder: LinkFolder
) -> None:
    link_folder(home / "Music", outside)
    refused("link", lambda: open_store(home / "Music"))


@pytest.fixture
def configured(home: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Path]:
    """What Windows answers for each known folder, by its id, exactly as it was configured."""
    folders: dict[str, Path] = {}
    texts: list[ctypes.c_wchar_p] = []

    def answer(guid: ctypes.Array[ctypes.c_char], _flags: int, _user: None, text: Any) -> int:
        folder = folders.get("{" + str(uuid.UUID(bytes_le=guid.raw)).upper() + "}")
        texts.append(ctypes.c_wchar_p(str(folder) if folder else None))
        ctypes.memmove(text, ctypes.byref(texts[-1]), ctypes.sizeof(ctypes.c_void_p))
        return 0

    monkeypatch.setattr(ctypes.windll.shell32, "SHGetKnownFolderPath", answer)
    monkeypatch.setattr(ctypes.windll.ole32, "CoTaskMemFree", lambda _: None)
    monkeypatch.setattr(pc_files_store, "system_places", lambda _: places(home))
    return folders


@pytest.fixture
def linked(home: Path, outside: Path, link_folder: LinkFolder) -> Path:
    link_folder(home / "link", outside)
    return home / "link"


@pytest.mark.parametrize("level", ["the folder", "a folder above"])
@pytest.mark.parametrize("identifier", ["documents", "inbox"])
def test_a_configured_root_with_a_link_on_its_path_is_refused(
    outside: Path, linked: Path, configured: dict[str, Path], identifier: str, level: str
) -> None:
    (outside / "sub").mkdir()
    guid = pc_files_store._MANAGED["downloads" if identifier == "inbox" else identifier][1]
    configured[guid] = linked if level == "the folder" else linked / "sub"
    refused("link", lambda: pc_files_store.open_root(identifier, Limits(), ()))
    assert sorted(os.listdir(outside)) == ["file.txt", "sub"]
    assert os.listdir(outside / "sub") == []


def test_only_the_configured_roots_without_a_link_are_offered(
    home: Path, linked: Path, configured: dict[str, Path]
) -> None:
    (linked / "Pictures").mkdir()
    for name, folder in (
        ("downloads", home / "new" / "Downloads"),
        ("documents", home / "Documents"),
        ("pictures", linked / "Pictures"),
    ):
        configured[pc_files_store._MANAGED[name][1]] = folder
    roots = pc_files_store.manager_roots(Limits(), ())
    assert [root.id for root in roots] == ["inbox", "documents", "downloads"]
    assert (home / "new" / "Downloads" / "uniover").is_dir()


def test_a_root_reached_through_a_link_is_refused(home: Path, link_folder: LinkFolder) -> None:
    (home / "real" / "x").mkdir(parents=True)
    link_folder(home / "link", home / "real")
    refused("link", lambda: PcFilesStore(home / "link" / "x", places(home), Limits()))


def test_a_cloud_folder_above_a_root_is_not_a_link() -> None:
    cloud, junction, folder = 0x9000701A, 0xA0000003, 0x10 | 0x400
    assert not pc_files_store.is_link(folder, cloud)
    assert not pc_files_store.is_link(0x10, 0)
    assert pc_files_store.is_link(folder, junction)
    assert pc_files_store.is_link(folder | OFFLINE, junction)


def test_a_root_that_moved_behind_a_link_is_no_longer_served(
    home: Path, outside: Path, link_folder: LinkFolder
) -> None:
    (home / "a" / "root").mkdir(parents=True)
    (outside / "root").mkdir()
    store = PcFilesStore(home / "a" / "root", places(home), Limits())
    (home / "a").rename(home / "b")
    link_folder(home / "a", outside)
    refused("link", store.list)


def test_the_places_of_this_windows_refuse_its_own_folders(home: Path) -> None:
    real = system_places([home / "agent"])
    for name in ("WINDIR", "PROGRAMFILES", "PROGRAMDATA"):
        assert os.path.realpath(os.environ[name]) in real.forbidden, name
    for name in ("Roaming", "Local", "LocalLow"):
        assert os.path.join(real.profile, "AppData", name) in real.forbidden, name
    assert root_refused(real.profile, real)
    assert root_refused(str(home / "agent" / "data"), real)
    assert not root_refused(os.path.join(real.profile, "Documents"), real)


# Links and hidden items


def test_a_junction_is_not_listed_nor_entered(
    root: Path, outside: Path, link_folder: LinkFolder
) -> None:
    (root / "sub").mkdir()
    link_folder(root / "sub" / "link", outside)
    store = open_store(root)
    assert store.list(["sub"]).entries == ()
    refused("link", lambda: store.list(["sub", "link"]))
    refused("link", lambda: read(store, "sub", "link", "file.txt"))
    refused("link", lambda: read(store, "sub", "link"))


def test_a_symbolic_link_is_not_listed_nor_followed(root: Path, outside: Path) -> None:
    symlink(root / "file.txt", outside / "file.txt", folder=False)
    symlink(root / "folder", outside, folder=True)
    store = open_store(root)
    assert store.list().entries == ()
    refused("link", lambda: read(store, "file.txt"))
    refused("link", lambda: read(store, "folder", "file.txt"))


def test_a_file_with_a_second_name_is_refused(root: Path, outside: Path) -> None:
    os.link(outside / "file.txt", root / "file.txt")
    refused("link", lambda: read(open_store(root), "file.txt"))


def test_a_folder_cannot_be_swapped_while_a_file_in_it_is_being_opened(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (root / "sub").mkdir()
    (root / "sub" / "file.txt").write_bytes(b"inside")
    store = open_store(root)
    real = pc_files_open._create
    tried: list[str] = []

    def swap_first(path: str, mode: pc_files_store.Mode) -> int:
        if path.endswith("file.txt"):
            for folder in (root / "sub", root):
                with pytest.raises(PermissionError):
                    folder.rename(folder.with_name("moved"))
                tried.append(folder.name)
        return real(path, mode)

    monkeypatch.setattr(pc_files_open, "_create", swap_first)
    assert read(store, "sub", "file.txt") == b"inside"
    assert tried == ["sub", "Documents"]


def test_a_handle_that_ends_up_outside_the_root_is_refused(
    root: Path, outside: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (root / "file.txt").write_bytes(b"inside")
    store = open_store(root)
    real = pc_files_open._create

    def swapped(path: str, mode: pc_files_store.Mode) -> int:
        return real(str(outside / "file.txt") if path.endswith("file.txt") else path, mode)

    monkeypatch.setattr(pc_files_open, "_create", swapped)
    refused("link", lambda: read(store, "file.txt"))


@pytest.mark.parametrize("attributes", [HIDDEN, SYSTEM, HIDDEN | SYSTEM])
def test_a_hidden_or_system_item_is_not_listed_nor_addressable(root: Path, attributes: int) -> None:
    (root / "file.txt").write_bytes(b"x")
    (root / "folder").mkdir()
    (root / "folder" / "inner.txt").write_bytes(b"x")
    set_attributes(root / "file.txt", attributes)
    set_attributes(root / "folder", attributes)
    store = open_store(root)
    assert store.list().entries == ()
    refused("hidden", lambda: read(store, "file.txt"))
    refused("hidden", lambda: store.list(["folder"]))
    refused("hidden", lambda: read(store, "folder", "inner.txt"))


def test_an_alternative_short_name_is_refused(root: Path) -> None:
    (root / "a long folder name").mkdir()
    buffer = ctypes.create_unicode_buffer(300)
    ctypes.windll.kernel32.GetShortPathNameW(str(root / "a long folder name"), buffer, 300)
    short = Path(buffer.value).name
    if short == "a long folder name":
        pytest.skip("this drive makes no short names")
    refused("link", lambda: open_store(root).list([short]))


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


# Receiving

TRANSFER = "0a1b2c3d-0000-4000-8000-000000000001"
OTHER = "0a1b2c3d-0000-4000-8000-000000000002"


def parts(root: Path) -> list[str]:
    return sorted(os.listdir(root / ".uniover-partes"))


def part(root: Path, transfer: str = TRANSFER) -> Path:
    return root / ".uniover-partes" / f"{transfer}.part"


def send(store: PcFilesStore, data: bytes, offset: int = 0, transfer: str = TRANSFER) -> int:
    """Sends the blocks of `data` from `offset` on."""
    while offset < len(data):
        block = data[offset : offset + BLOCK_BYTES]
        digest = hashlib.sha256(block).digest()
        offset = store.write(transfer, len(data), offset, block, digest)
    return offset


def receive(store: PcFilesStore, data: bytes, *path: str, replace: bool = False) -> str:
    send(store, data, store.begin(TRANSFER, len(data)))
    return store.finish(TRANSFER, len(data), path, replace=replace)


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


def test_the_inbox_is_made_in_the_downloads_and_only_in_an_allowed_place(
    home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    downloads = home / "Downloads"
    monkeypatch.setattr(pc_files_store, "_known_folder", lambda _: str(downloads))
    monkeypatch.setattr(pc_files_store, "system_places", lambda _: places(home))
    pc_files_store.open_inbox(Limits(), ()).begin(TRANSFER, 5)
    assert part(downloads / "uniover").exists()
    downloads = home / "AppData" / "Downloads"
    refused("place", lambda: pc_files_store.open_inbox(Limits(), ()))
    assert not downloads.exists()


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


def test_a_refusal_for_space_says_how_much_is_missing(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(pc_files_store, "_free_bytes", lambda _: 109)
    with pytest.raises(FileRefusedError) as error:
        open_store(root, Limits(keep_free=100)).begin(TRANSFER, 10)
    assert (error.value.reason, error.value.missing) == ("no_space", 1)


async def test_the_worker_moves_a_file_both_ways_over_this_store(root: Path) -> None:
    store, data = open_store(root), os.urandom(2 * BLOCK_BYTES + 7)
    replies: list[dict[str, object]] = []
    whole = asyncio.Event()

    def reply(message: dict[str, object]) -> None:
        replies.append(message)
        whole.set()

    store.begin(TRANSFER, len(data))
    put = Job(TRANSFER, "put", ("a.bin",), len(data), 0)
    offer = WorkerOffer("", "t", 30, 60, 30, (), Limits(), put)
    session = FilesSession(offer, lambda _: store, reply)
    session._channel = channel = SimpleNamespace(
        readyState="open", bufferedAmount=0, send=lambda _: None
    )
    session._ready.set()
    session._begin()
    identifier = uuid.UUID(TRANSFER).bytes
    for offset in range(0, len(data), BLOCK_BYTES):
        piece = data[offset : offset + BLOCK_BYTES]
        block = Block(offset, piece, hashlib.sha256(piece).digest())
        for message in block_frames(identifier, block):
            session.on_message(message)
    await asyncio.wait_for(whole.wait(), 20)
    assert (root / "a.bin").read_bytes() == data
    assert parts(root) == []

    received, receiver = bytearray(), BlockReceiver(len(data), 0)
    loop = asyncio.get_running_loop()

    def take(message: bytes) -> None:
        block = receiver.feed(parse(message))
        if block is not None:
            received.extend(block.data)
            session.on_message(ack(identifier, len(received)))

    channel.send = lambda message: loop.call_soon(take, message)
    whole.clear()
    size, stamp = store.state(["a.bin"])
    await session.open(Job(TRANSFER, "get", ("a.bin",), size, 0, stamp=stamp))
    await asyncio.wait_for(whole.wait(), 20)
    await session.drop(TRANSFER)
    assert received == data
    assert [message.get("whole") for message in replies] == [True, True, None]
    (root / "a.bin").rename(root / "free.bin")
    session._disk.shutdown()
