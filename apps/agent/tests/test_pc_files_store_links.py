"""Links, hidden items and swapped folders: none of them takes the PC file store elsewhere."""

import ctypes
import os
import sys
from pathlib import Path

import pytest

from tests.support_pc_store import (
    HIDDEN,
    SYSTEM,
    LinkFolder,
    open_store,
    read,
    refused,
    set_attributes,
    symlink,
)
from uniover_agent.adapters import pc_files_open, pc_files_store

if sys.platform != "win32":
    pytest.skip("precisa do Windows", allow_module_level=True)

pytest_plugins = ["tests.support_pc_store"]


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
