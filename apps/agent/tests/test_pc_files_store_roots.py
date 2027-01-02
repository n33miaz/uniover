"""Which folders the PC file store accepts as a root, and the inbox it makes."""

import ctypes
import os
import sys
import uuid
from functools import partial
from pathlib import Path
from typing import Any

import pytest

from tests.support_pc_store import (
    OFFLINE,
    TRANSFER,
    LinkFolder,
    open_store,
    part,
    places,
    refused,
)
from uniover_agent.adapters import pc_files_open, pc_files_store
from uniover_agent.adapters.pc_files_store import Limits, PcFilesStore, system_places
from uniover_agent.core.pc.files.paths import root_refused

if sys.platform != "win32":
    pytest.skip("precisa do Windows", allow_module_level=True)

pytest_plugins = ["tests.support_pc_store"]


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
