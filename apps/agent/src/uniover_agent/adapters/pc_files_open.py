"""The only code that opens files of the user for the phone, without following links.

Every folder from the root to the item is opened and stays open, without sharing deletion, while
the item is used, so no level can be renamed or swapped meanwhile. Each handle is then judged by
itself: its attributes and the path where it really is. The way from the drive to the root is
opened the same way when the root is accepted.
"""

import ctypes
import os
import stat
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager, suppress
from ctypes import wintypes
from pathlib import Path
from typing import Final, NamedTuple

from uniover_agent.adapters.pc_files_win32 import (
    _ERRORS,
    _HIDDEN,
    _kernel,
    apart,
    is_link,
)
from uniover_agent.core.pc.files.paths import FileRefusedError

_READ_DATA: Final = 0x1  # listing, for a folder
_READ_ATTRIBUTES: Final = 0x80
_WRITE: Final = 0x40000000
_DELETE: Final = 0x10000  # what allows the renaming
_READ_WRITE_RENAME: Final = 0x80000000 | _WRITE | _DELETE
_SHARE_READ: Final = 0x1
_SHARE_READ_WRITE: Final = 0x3
_SHARE_DELETE: Final = 0x4
_SHARE_ALL: Final = 0x7
_OPEN_EXISTING: Final = 3
_OPEN_ALWAYS: Final = 4
_CREATE_NEW: Final = 1
# BACKUP_SEMANTICS (folders), OPEN_REPARSE_POINT (never follow) and OPEN_NO_RECALL (never fetch).
_OPEN_FLAGS: Final = 0x02000000 | 0x00200000 | 0x00100000
_INVALID_HANDLE: Final = ctypes.c_void_p(-1).value
_ATTRIBUTE_TAG_INFO: Final = 9
_LONG_PATH: Final = 32768
LONG_PREFIX: Final = "\\\\?\\"


class Mode(NamedTuple):
    access: int
    share: int
    disposition: int = _OPEN_EXISTING
    folder: bool | None = False  # what the item has to be; `None` for any of the two
    above: bool = False  # a folder above a root: nothing is asked of it but not to be a link


# A folder does not share deletion, so it cannot be renamed or removed while it is held.
FOLDER: Final = Mode(_READ_DATA | _READ_ATTRIBUTES, _SHARE_READ_WRITE, folder=True)
_ABOVE: Final = Mode(_READ_ATTRIBUTES, _SHARE_READ_WRITE, folder=True, above=True)
FILE: Final = Mode(_READ_DATA | _READ_ATTRIBUTES, _SHARE_ALL)
# Any item: only to look at it, or to rename it while nobody else may.
LOOK: Final = Mode(_READ_ATTRIBUTES, _SHARE_ALL, folder=None)
LEAVING: Final = Mode(_DELETE | _READ_ATTRIBUTES, _SHARE_READ_WRITE, folder=None)
# A file that may leave, but not change, while it is held.
NO_WRITER: Final = Mode(_READ_DATA | _READ_ATTRIBUTES, _SHARE_READ | _SHARE_DELETE)
_PART_FILE: Final = Mode(_READ_WRITE_RENAME, _SHARE_READ)
_NEW_PART_FILE: Final = Mode(_READ_WRITE_RENAME, _SHARE_READ, _CREATE_NEW)
_OLD_PART_FILE: Final = Mode(_DELETE | _READ_ATTRIBUTES, _SHARE_READ_WRITE)
# A copy to be removed: nobody may be writing to it.
_SENT_COPY: Final = Mode(_DELETE | _READ_ATTRIBUTES, _SHARE_READ)
_MARK_FILE: Final = Mode(_WRITE, _SHARE_ALL, _OPEN_ALWAYS)


def _create(path: str, mode: Mode) -> int:
    """A file descriptor over a handle that follows no link."""
    import msvcrt  # noqa: PLC0415 - only exists on Windows

    kernel = _kernel()
    handle = kernel.CreateFileW(
        path, mode.access, mode.share, None, mode.disposition, _OPEN_FLAGS, None
    )
    if handle == _INVALID_HANDLE:
        raise FileRefusedError(_ERRORS.get(ctypes.get_last_error(), "denied"))
    return msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)


def _judge(descriptor: int, mode: Mode, hidden: bool) -> str:
    """Where an open item really is; refuses anything but a plain visible file or folder."""
    import msvcrt  # noqa: PLC0415 - only exists on Windows

    kernel, handle = _kernel(), msvcrt.get_osfhandle(descriptor)
    info = (wintypes.DWORD * 2)()  # FILE_ATTRIBUTE_TAG_INFO: attributes and reparse tag
    path = ctypes.create_unicode_buffer(_LONG_PATH)
    if (
        not kernel.GetFileInformationByHandleEx(
            handle, _ATTRIBUTE_TAG_INFO, info, ctypes.sizeof(info)
        )
        or not 0 < kernel.GetFinalPathNameByHandleW(handle, path, _LONG_PATH, 0) < _LONG_PATH
    ):
        raise FileRefusedError("denied")
    attributes, tag = info
    reason = apart(attributes & ~_HIDDEN if hidden else attributes, tag)
    if mode.above:
        reason = "link" if is_link(attributes, tag) else None
    if reason is not None:
        raise FileRefusedError(reason)
    found = bool(attributes & stat.FILE_ATTRIBUTE_DIRECTORY)
    if mode.folder is not None and found != mode.folder:
        raise FileRefusedError("missing")
    # A second name (hard link) may belong to a file outside the root.
    if not found and os.fstat(descriptor).st_nlink != 1:
        raise FileRefusedError("link")
    return path.value


@contextmanager
def _open(path: str, mode: Mode, *, hidden: bool = False) -> Iterator[tuple[int, str]]:
    descriptor = _create(path, mode)
    try:
        yield descriptor, _judge(descriptor, mode, hidden)
    finally:
        os.close(descriptor)


@contextmanager
def confined(path: str, mode: Mode, *, hidden: bool = False) -> Iterator[int]:
    """Opens `path`, below the real path of the root, only if the handle is exactly there."""
    with _open(path, mode, hidden=hidden) as (descriptor, real):
        if real.casefold() != path.casefold():
            raise FileRefusedError("link")
        yield descriptor


@contextmanager
def _reached(folder: Path, *, create: bool = False) -> Iterator[str]:
    """Opens a configured folder level by level from its drive, refusing a link at any of them, and
    holds them all; gives its real path. `create` makes the levels that are missing."""
    path = LONG_PREFIX + folder.anchor
    with ExitStack() as held:
        held.enter_context(confined(path, _ABOVE))
        for name in folder.parts[1:]:
            path = f"{path.rstrip('\\')}\\{name}"
            if create and not os.path.lexists(path):
                with suppress(FileExistsError):
                    os.mkdir(path)
            held.enter_context(confined(path, _ABOVE))
        yield path
