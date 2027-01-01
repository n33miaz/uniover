"""Sizes what a cleanup of the PC could free. It only reads: nothing here deletes, moves or writes.

No link is followed. An item that is a link is counted and left; a folder is opened as the file
manager does, by a handle that must be exactly where it was looked for, and stays held while it is
listed, so a folder swapped for a link in the meantime is refused too.
"""

import ctypes
import os
import stat
import sys
import time
from collections.abc import Callable, Iterator
from contextlib import AbstractContextManager, nullcontext
from ctypes import wintypes
from fnmatch import fnmatch
from pathlib import Path, PureWindowsPath
from typing import Final

from uniover_agent.adapters.pc_files_open import FOLDER, LONG_PREFIX, confined
from uniover_agent.adapters.pc_files_store import _PROFILES, _known_folder
from uniover_agent.core.pc.cleanup_scan import (
    CATEGORIES,
    PLACES,
    Category,
    CategorySize,
    CleanupReport,
    Place,
)
from uniover_agent.core.pc.files.paths import FileRefusedError

_LOCAL: Final = "{F1B32785-6FBA-4FCF-9D55-7B8E7F157091}"
_DAY: Final = 86400
SCAN_SECONDS: Final = 60.0


class BinUnreadableError(Exception):
    """Windows did not say how much the recycle bin holds."""


class _BinInfo(ctypes.Structure):
    _fields_ = (
        ("length", wintypes.DWORD),
        ("size", ctypes.c_int64),
        ("items", ctypes.c_int64),
    )


def windows_recycle_bin() -> tuple[int, int]:
    """Bytes and items that this user has in the recycle bins of every drive."""
    info = _BinInfo(length=ctypes.sizeof(_BinInfo))
    if ctypes.windll.shell32.SHQueryRecycleBinW(None, ctypes.byref(info)):
        raise BinUnreadableError
    return info.size, info.items


def belongs_to_a_person(folder: str, profiles: str) -> bool:
    """Whether `folder` is below the folder of the users, and so not of a Windows service."""
    if not folder or not profiles:
        return False
    path, parent = PureWindowsPath(folder), PureWindowsPath(profiles)
    return path != parent and path.is_relative_to(parent)


def user_local_folder() -> Path:
    """The local application data of who is signed in, as Windows gives it: an environment variable
    could point somewhere else."""
    folder = _known_folder(_LOCAL)
    if not belongs_to_a_person(folder, _known_folder(_PROFILES)):
        raise FileRefusedError("place")
    return Path(folder)


def hold(folder: str) -> AbstractContextManager[object]:
    """Keeps a folder in place while it is listed; refuses it if any link leads to it."""
    if sys.platform == "win32":
        return confined(folder, FOLDER, hidden=True)
    if os.path.realpath(folder) != folder:
        raise FileRefusedError("link")
    return nullcontext()


def _is_link(info: os.stat_result) -> bool:
    attributes = getattr(info, "st_file_attributes", 0)
    return stat.S_ISLNK(info.st_mode) or bool(attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)


class PcCleanupScan:
    def __init__(  # noqa: PLR0913 - what the tests replace, all by name
        self,
        local: Path,
        *,
        recycle_bin: Callable[[], tuple[int, int]] = windows_recycle_bin,
        hold: Callable[[str], AbstractContextManager[object]] = hold,
        seconds: float = SCAN_SECONDS,
        now: Callable[[], float] = time.time,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        prefix = LONG_PREFIX if sys.platform == "win32" else ""
        self._local: Final = f"{prefix}{local}"
        self._recycle_bin: Final = recycle_bin
        self._hold: Final = hold
        self._seconds: Final = seconds
        self._now: Final = now
        self._clock: Final = clock
        self._deadline = 0.0

    def scan(self) -> CleanupReport:
        """Blocks for up to `seconds`; what was not reached by then is marked incomplete."""
        self._deadline = self._clock() + self._seconds
        at = self._now()
        sizes: dict[Category, CategorySize] = {category: CategorySize() for category in CATEGORIES}
        try:
            sizes["recycleBin"].bytes, sizes["recycleBin"].items = self._recycle_bin()
        except BinUnreadableError:
            sizes["recycleBin"].unreadable = 1
        for place in PLACES:
            self._measure(place, sizes[place.category], at - place.min_days * _DAY)
        return CleanupReport(at, sizes)

    def _measure(self, place: Place, size: CategorySize, before: float) -> None:
        pending = self._folders(place, size)
        while pending:
            for item, info in self._items(pending.pop(), size):
                if stat.S_ISDIR(info.st_mode):
                    if not place.files:
                        pending.append(item.path)
                elif stat.S_ISREG(info.st_mode) and fnmatch(item.name, place.files or "*"):
                    if info.st_mtime > before:
                        size.kept_bytes += info.st_size
                    else:
                        size.bytes += info.st_size
                        size.items += 1

    def _folders(self, place: Place, size: CategorySize) -> list[str]:
        """The folders of a place, with each `*` replaced by the names that are really there."""
        folders = [self._local]
        for part in place.parts:
            if "*" in part:
                folders = [
                    item.path
                    for folder in folders
                    for item, info in self._items(folder, size)
                    if stat.S_ISDIR(info.st_mode) and fnmatch(item.name, part)
                ]
            else:
                folders = [os.path.join(folder, part) for folder in folders]
        return folders

    def _items(
        self, folder: str, size: CategorySize
    ) -> Iterator[tuple[os.DirEntry[str], os.stat_result]]:
        """What is in a folder, without its links; a folder that is missing is empty."""
        try:
            with self._hold(folder), os.scandir(folder) as found:
                for item in found:
                    if self._clock() >= self._deadline:
                        size.complete = False
                        return
                    try:
                        info = item.stat(follow_symlinks=False)
                    except OSError:
                        size.unreadable += 1
                        continue
                    if _is_link(info):
                        size.links += 1
                    else:
                        yield item, info
        except FileRefusedError as refusal:
            if refusal.reason == "link":
                size.links += 1
            elif refusal.reason != "missing":
                size.unreadable += 1
        except FileNotFoundError:
            return
        except OSError:
            size.unreadable += 1
