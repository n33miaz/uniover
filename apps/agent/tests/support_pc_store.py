"""Shared setup of the PC file store tests, on real temporary folders."""

import ctypes
import hashlib
import os
import sys
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest

from uniover_agent.adapters.pc_files_store import (
    BLOCK_BYTES,
    Limits,
    PcFilesStore,
    Recycle,
    no_bin,
)
from uniover_agent.core.pc.files.paths import FileRefusedError, Places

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
