"""The PC file store on real temporary folders: nothing outside the root is ever reached."""

import ctypes
import hashlib
import os
import sys
from collections.abc import Callable, Iterator
from functools import partial
from pathlib import Path

import pytest

from uniover_agent.adapters import pc_files_store
from uniover_agent.adapters.pc_files_store import BLOCK_BYTES, Limits, PcFilesStore, system_places
from uniover_agent.core.pc.files.paths import FileRefusedError, Places, root_refused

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


def open_store(root: Path, limits: Limits | None = None) -> PcFilesStore:
    return PcFilesStore(root, places(root.parent), limits or Limits())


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
    monkeypatch.setattr(pc_files_store, "_open", lambda *_, **__: pytest.fail("opened"))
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


def test_a_root_reached_through_a_link_is_judged_by_where_it_really_is(
    home: Path, link_folder: LinkFolder
) -> None:
    (home / "AppData" / "x").mkdir(parents=True)
    link_folder(home / "Link", home / "AppData")
    refused("place", lambda: PcFilesStore(home / "Link" / "x", places(home), Limits()))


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
    real = pc_files_store._create
    tried: list[str] = []

    def swap_first(path: str, mode: pc_files_store._Mode) -> int:
        if path.endswith("file.txt"):
            for folder in (root / "sub", root):
                with pytest.raises(PermissionError):
                    folder.rename(folder.with_name("moved"))
                tried.append(folder.name)
        return real(path, mode)

    monkeypatch.setattr(pc_files_store, "_create", swap_first)
    assert read(store, "sub", "file.txt") == b"inside"
    assert tried == ["sub", "Documents"]


def test_a_handle_that_ends_up_outside_the_root_is_refused(
    root: Path, outside: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (root / "file.txt").write_bytes(b"inside")
    store = open_store(root)
    real = pc_files_store._create

    def swapped(path: str, mode: pc_files_store._Mode) -> int:
        return real(str(outside / "file.txt") if path.endswith("file.txt") else path, mode)

    monkeypatch.setattr(pc_files_store, "_create", swapped)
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
