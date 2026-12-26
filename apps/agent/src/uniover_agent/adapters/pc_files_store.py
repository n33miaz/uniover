"""The only code that opens files of the user for the phone, always inside one allowed root.

Every folder from the root to the item is opened without following links and stays open, without
sharing deletion, while the item is used, so no level can be renamed or swapped meanwhile. Each
handle is then judged by itself: its attributes and the path where it really is. The way from the
drive to the root is opened the same way when the root is accepted.
"""

import ctypes
import errno
import hashlib
import os
import re
import shutil
import stat
import struct
import sys
import time
import uuid
from collections.abc import Callable, Iterable, Iterator, Sequence
from contextlib import ExitStack, contextmanager, suppress
from ctypes import wintypes
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final, Literal, NamedTuple

from uniover_agent.adapters.installation import installation_base
from uniover_agent.core.pc.files import frames
from uniover_agent.core.pc.files.changes import MAX_NUMBER
from uniover_agent.core.pc.files.paths import (
    MAX_PATH_UNITS,
    PARTS_FOLDER,
    FileRefusedError,
    Places,
    RefusalReason,
    check_path,
    numbered_name,
    root_refused,
)
from uniover_agent.core.pc.files.transfer import INBOX, INBOX_LABEL, Root

BLOCK_BYTES: Final = frames.BLOCK_BYTES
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
_BASIC_INFO: Final = 0
_RENAME_INFO: Final = 3
_DISPOSITION_INFO: Final = 4
_STREAM_INFO: Final = 7
_ATTRIBUTE_TAG_INFO: Final = 9
_ALREADY_EXISTS: Final = frozenset({80, 183})
_FIXED_DRIVE: Final = 3
_LONG_PATH: Final = 32768
LONG_PREFIX: Final = "\\\\?\\"
_KEEP_PATH: Final = 0x4000  # KF_FLAG_DONT_VERIFY: answers even if the folder does not exist
_HIDDEN: Final = stat.FILE_ATTRIBUTE_HIDDEN | stat.FILE_ATTRIBUTE_SYSTEM
# OFFLINE, RECALL_ON_OPEN and RECALL_ON_DATA_ACCESS: the content is not on this disk.
_AWAY: Final = 0x1000 | 0x40000 | 0x400000
_CLOUD_TAG: Final = 0x9000001A
_CLOUD_TAG_MASK: Final = 0xFFFF0FFF
_ERRORS: Final[dict[int, RefusalReason]] = {
    2: "missing",
    3: "missing",
    32: "busy",
    33: "busy",
    39: "no_space",
    80: "exists",
    112: "no_space",
}
_PART: Final = re.compile(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.part")
# The mark that makes Windows warn before running a file that came from another computer.
_MARK_STREAM: Final = ":Zone.Identifier"
_CONTENT: Final = "::$DATA"
# Answers for an item with no stream at all (38) and for a volume that has none (1, 50 and 87).
_NO_STREAMS: Final = frozenset({1, 38, 50, 87})
_NAMED_STREAMS: Final = 0x40000  # FILE_NAMED_STREAMS, in the flags of a volume
_STREAMS_BYTES: Final = 64 * 1024
# 1970 in the time of Windows, which counts steps of 100 ns from 1601.
_EPOCH: Final = 116_444_736_000_000_000
_MAX_MARK: Final = 64 * 1024
MARK: Final = b"[ZoneTransfer]\r\nZoneId=3\r\n"
_DOWNLOADS: Final = "{374DE290-123F-4565-9164-39C4925E467B}"
INBOX_NAME: Final = "uniover"
# The roots of the file manager besides the inbox: id, label and known folder.
_MANAGED: Final = {
    "desktop": ("Área de trabalho", "{B4BFCC3A-DB2C-424C-B029-7FE99A87C641}"),
    "documents": ("Documentos", "{FDD39AD0-238F-46AF-ADB4-6C85480369C7}"),
    "downloads": ("Downloads", _DOWNLOADS),
    "pictures": ("Imagens", "{33E28130-4E1E-4676-835A-98395C3BC3BB}"),
    "music": ("Músicas", "{4BD8D571-6D19-48D3-BE97-422220080E43}"),
    "videos": ("Vídeos", "{18989B1D-99B5-455B-841C-AB7C74E4DDFC}"),
}
# What the worker process may serve when the file manager is on.
MANAGER_IDS: Final = (INBOX, *_MANAGED)
_PROFILES: Final = "{0762D272-C50A-4BB0-A382-697DCD729B80}"
_PROFILE: Final = "{5E6C858F-0E22-4760-9AFE-EA3317B67173}"
_FORBIDDEN: Final = (
    "{F38BF404-1D43-42F2-9305-67DE0B28FC23}",  # Windows
    "{905E63B6-C1BF-494E-B29C-65B732D3D21A}",  # Program Files
    "{7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E}",  # Program Files (x86)
    "{62AB5D82-FDC1-4DC3-A9DD-070D1D495D97}",  # ProgramData
    "{3EB685DB-65F9-4CF6-A03A-E3EF65729F3D}",  # AppData\Roaming
    "{F1B32785-6FBA-4FCF-9D55-7B8E7F157091}",  # AppData\Local
    "{A520A1A4-1780-4FF6-BD18-167343C5AF16}",  # AppData\LocalLow
)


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
_MARK_FILE: Final = Mode(_WRITE, _SHARE_ALL, _OPEN_ALWAYS)


# Sends one plain visible file, by its path, to the Recycle Bin, or refuses and leaves it there.
Recycle = Callable[[str], None]


def no_bin(_: str) -> None:
    """A store opened without a bin replaces nothing."""
    raise FileRefusedError("denied")


@dataclass(frozen=True, slots=True)
class Limits:
    max_bytes: int = 2 * 1024**3
    max_path: int = MAX_PATH_UNITS
    page: int = 100
    keep_free: int = 1024**3
    part_hours: float = 24
    max_parts: int = 32


@dataclass(frozen=True, slots=True)
class Entry:
    name: str
    folder: bool
    size: int
    modified: float
    on_pc: bool


@dataclass(frozen=True, slots=True)
class Page:
    entries: tuple[Entry, ...]
    next: int | None


def _kernel() -> Any:
    if sys.platform != "win32":
        raise OSError("the file store only exists on Windows")
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateFileW.argtypes = (
        wintypes.LPCWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
        ctypes.c_void_p,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.HANDLE,
    )
    kernel.CreateFileW.restype = wintypes.HANDLE
    kernel.GetFinalPathNameByHandleW.argtypes = (
        wintypes.HANDLE,
        wintypes.LPWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
    )
    kernel.GetFileInformationByHandleEx.argtypes = (
        wintypes.HANDLE,
        ctypes.c_int,
        ctypes.c_void_p,
        wintypes.DWORD,
    )
    kernel.SetFileInformationByHandle.argtypes = kernel.GetFileInformationByHandleEx.argtypes
    kernel.SetFileAttributesW.argtypes = (wintypes.LPCWSTR, wintypes.DWORD)
    return kernel


def _known_folder(identifier: str) -> str:
    """The path as it is configured, which may cross links; empty if there is none."""
    text = ctypes.c_wchar_p()
    guid = ctypes.create_string_buffer(uuid.UUID(identifier).bytes_le, 16)
    failed = ctypes.windll.shell32.SHGetKnownFolderPath(guid, _KEEP_PATH, None, ctypes.byref(text))
    try:
        return "" if failed or not text.value else text.value
    finally:
        ctypes.windll.ole32.CoTaskMemFree(text)


def _real_folder(identifier: str) -> str:
    folder = _known_folder(identifier)
    return os.path.realpath(folder) if folder else ""


def system_places(own: Iterable[Path]) -> Places:
    """The protected folders of this PC, plus the agent's `own` install and data folders."""
    forbidden = (*map(_real_folder, _FORBIDDEN), *map(os.path.realpath, own))
    return Places(_real_folder(_PROFILES), _real_folder(_PROFILE), forbidden)


def _drive_kind(drive: str) -> int:
    return int(ctypes.windll.kernel32.GetDriveTypeW(drive))


def _free_bytes(folder: str) -> int:
    return shutil.disk_usage(folder).free


def _refuse_place(folder: str, places: Places) -> None:
    if root_refused(folder, places) or _drive_kind(folder[:3]) != _FIXED_DRIVE:
        raise FileRefusedError("place")


def open_inbox(limits: Limits, own: Iterable[Path], recycle: Recycle = no_bin) -> PcFilesStore:
    """The one root of the simple level, inside the downloads of this user; made if missing."""
    downloads = _known_folder(_DOWNLOADS)
    if not downloads:
        raise FileRefusedError("missing")
    folder, places = Path(downloads) / INBOX_NAME, system_places(own)
    _refuse_place(str(folder), places)
    with _reached(folder, create=True):
        return PcFilesStore(folder, places, limits, recycle)


def _open_managed(
    identifier: str, places: Places, limits: Limits, recycle: Recycle
) -> PcFilesStore:
    folder = _known_folder(_MANAGED[identifier][1])
    if not folder:
        raise FileRefusedError("missing")
    return PcFilesStore(Path(folder), places, limits, recycle)


def open_root(
    identifier: str, limits: Limits, own: Iterable[Path], recycle: Recycle = no_bin
) -> PcFilesStore:
    """The store of one root of the closed list, by its id; any other id is `missing`."""
    if identifier == INBOX:
        return open_inbox(limits, own, recycle)
    if identifier not in _MANAGED:
        raise FileRefusedError("missing")
    return _open_managed(identifier, system_places(own), limits, recycle)


def manager_roots(
    limits: Limits, own: Iterable[Path], recycle: Recycle = no_bin
) -> tuple[Root[PcFilesStore], ...]:
    """The inbox and the known folders of this user. One that is missing, refused or the same
    place as another is left out."""
    own = tuple(own)
    roots = [Root(INBOX, INBOX_LABEL, open_inbox(limits, own, recycle))]
    places = system_places(own)
    for identifier, (label, _) in _MANAGED.items():
        with suppress(FileRefusedError, OSError):
            store = _open_managed(identifier, places, limits, recycle)
            if store.place.casefold() not in {root.store.place.casefold() for root in roots}:
                roots.append(Root(identifier, label, store))
    return tuple(roots)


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


def apart(attributes: int, tag: int) -> Literal["hidden", "cloud", "link"] | None:
    """Why an item is not a plain one, if it is not."""
    if attributes & _HIDDEN:
        return "hidden"
    if attributes & _AWAY or tag & _CLOUD_TAG_MASK == _CLOUD_TAG:
        return "cloud"
    return "link" if attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT else None


def is_link(attributes: int, tag: int) -> bool:
    """Whether an item leads somewhere else; a folder of the cloud has a tag, but does not."""
    return bool(
        attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT and tag & _CLOUD_TAG_MASK != _CLOUD_TAG
    )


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


def _discard(descriptor: int) -> bool:
    """Removes the open file itself once it is closed, whatever its name is now."""
    import msvcrt  # noqa: PLC0415 - only exists on Windows

    info = struct.pack("?", True)
    handle = msvcrt.get_osfhandle(descriptor)
    return bool(_kernel().SetFileInformationByHandle(handle, _DISPOSITION_INFO, info, len(info)))


def rename_handle(descriptor: int, target: str) -> bool:
    """Moves the open file itself, whatever its name is now; `False` if `target` is taken: a
    renaming never destroys the file there."""
    import msvcrt  # noqa: PLC0415 - only exists on Windows

    name = target.encode("utf-16-le")
    # FILE_RENAME_INFO: replace, no root handle, length in bytes and the name.
    info = struct.pack("@iPI", False, 0, len(name)) + name + bytes(4)
    handle = msvcrt.get_osfhandle(descriptor)
    if _kernel().SetFileInformationByHandle(handle, _RENAME_INFO, info, len(info)):
        return True
    error = ctypes.get_last_error()
    if error in _ALREADY_EXISTS:
        return False
    raise FileRefusedError(_ERRORS.get(error, "denied"))


def make_way(target: str, recycle: Recycle) -> None:
    """Frees a name to be replaced: what is there goes to the bin, or stays and is refused."""
    if os.path.lexists(target):
        recycle(target)


def refusal_of(error: OSError) -> FileRefusedError:
    """The fixed reason of a failure of Windows, whose text may hold a path."""
    if error.errno == errno.ENOSPC:
        return FileRefusedError("no_space")
    return FileRefusedError(_ERRORS.get(getattr(error, "winerror", None) or 0, "denied"))


def read_mark(file: str) -> bytes:
    """The mark of another computer in an item already judged and held; empty without one."""
    try:
        descriptor = _create(file + _MARK_STREAM, FILE)
    except FileRefusedError as refusal:
        if refusal.reason == "missing":
            return b""
        raise
    try:
        return os.read(descriptor, _MAX_MARK)
    finally:
        os.close(descriptor)


def write_mark(file: str, mark: bytes) -> None:
    descriptor = _create(file + _MARK_STREAM, _MARK_FILE)
    try:
        os.write(descriptor, mark)
    finally:
        os.close(descriptor)


def mark_room(folder: str) -> int:
    """The largest mark that a copy inside this folder keeps; 0 if its volume keeps none."""
    import msvcrt  # noqa: PLC0415 - only exists on Windows

    flags = wintypes.DWORD()
    with confined(folder, FOLDER) as descriptor:
        handle = wintypes.HANDLE(msvcrt.get_osfhandle(descriptor))
        if not _kernel().GetVolumeInformationByHandleW(
            handle, None, 0, None, None, ctypes.byref(flags), None, 0
        ):
            raise FileRefusedError("denied")
    return _MAX_MARK if flags.value & _NAMED_STREAMS else 0


def demand_whole(descriptor: int, room: int) -> None:
    """Refuses an open item with named data that a copy would lose: anything but a mark of up to
    `room` bytes."""
    import msvcrt  # noqa: PLC0415 - only exists on Windows

    found = ctypes.create_string_buffer(_STREAMS_BYTES)
    handle = msvcrt.get_osfhandle(descriptor)
    if not _kernel().GetFileInformationByHandleEx(handle, _STREAM_INFO, found, len(found)):
        if ctypes.get_last_error() in _NO_STREAMS:
            return
        raise FileRefusedError("denied")
    start, step = 0, None
    while step != 0:
        # FILE_STREAM_INFO: step to the next one, length of the name in bytes, size, room and name.
        step, length, size, _ = struct.unpack_from("<IIqq", found, start)
        name = found.raw[start + 24 : start + 24 + length].decode("utf-16-le", "replace")
        mark = name.casefold() == f"{_MARK_STREAM}:$DATA".casefold()
        if name != _CONTENT and not (mark and 0 < size <= room):
            raise FileRefusedError("denied")
        start += step


def set_modified(descriptor: int, stamp: int) -> None:
    """The time of change of an open file, in nanoseconds; its other times stay."""
    import msvcrt  # noqa: PLC0415 - only exists on Windows

    # FILE_BASIC_INFO: created, read, written, changed and attributes; 0 leaves as it is.
    info = struct.pack("<qqqqI4x", 0, 0, stamp // 100 + _EPOCH, 0, 0)
    handle = msvcrt.get_osfhandle(descriptor)
    if not _kernel().SetFileInformationByHandle(handle, _BASIC_INFO, info, len(info)):
        raise FileRefusedError("denied")


def _touched(item: os.DirEntry[str]) -> float:
    return item.stat(follow_symlinks=False).st_mtime


class OpenedFile:
    """One file being read through a single handle; refused once its size or date changes."""

    def __init__(self, descriptor: int) -> None:
        self._descriptor = descriptor
        self._state = self._current()
        self.size, self.stamp = self._state

    def _current(self) -> tuple[int, int]:
        info = os.fstat(self._descriptor)
        return info.st_size, info.st_mtime_ns

    def block(self, offset: int) -> tuple[bytes, bytes]:
        """The block that starts at `offset`, empty at the end, and its SHA-256."""
        os.lseek(self._descriptor, offset, os.SEEK_SET)
        data = os.read(self._descriptor, BLOCK_BYTES)
        expected = min(BLOCK_BYTES, max(0, self.size - offset))
        if len(data) != expected or self._current() != self._state:
            raise FileRefusedError("changed")
        return data, hashlib.sha256(data).digest()


class PcFilesStore:
    def __init__(
        self, root: Path, places: Places, limits: Limits, recycle: Recycle = no_bin
    ) -> None:
        # Before opening, so a network path is never touched, and again where it really is.
        _refuse_place(str(root), places)
        with _reached(root) as real, confined(real, FOLDER):
            _refuse_place(real.removeprefix(LONG_PREFIX), places)
        self.place: Final = real
        # Which parts the agent itself made, for any process of it and after a restart.
        self._records: Final = installation_base() / "runtime" / "pc-files-parts"
        self._limits: Final = limits
        self._recycle: Final = recycle

    def check(self, path: Sequence[str]) -> None:
        """Refuses a path that is too long or has a name that is not plain."""
        root = self.place.removeprefix(LONG_PREFIX)
        check_path(root, path, max_path=self._limits.max_path)

    @contextmanager
    def folder(self, path: Sequence[str]) -> Iterator[str]:
        """Holds the root and every folder of `path` open; gives the path of the last one."""
        if path:
            with self.folder(path[:-1]) as parent:
                folder = f"{parent}\\{path[-1]}"
                with confined(folder, FOLDER):
                    yield folder
        else:
            with confined(self.place, FOLDER):
                yield self.place

    def _entry(self, path: Sequence[str], found: os.DirEntry[str]) -> Entry | None:
        """What the phone may see of an item; `None` for what it could never address."""
        info = found.stat(follow_symlinks=False)
        attributes = info.st_file_attributes
        reason = apart(attributes, info.st_reparse_tag)
        try:
            self.check((*path, found.name))
        except FileRefusedError:
            return None
        if reason in {"hidden", "link"}:
            return None
        folder = bool(attributes & stat.FILE_ATTRIBUTE_DIRECTORY)
        return Entry(found.name, folder, info.st_size, info.st_mtime, reason != "cloud")

    def list(self, path: Sequence[str] = (), after: int = 0, *, recent: bool = False) -> Page:
        """One page of a folder, folders first or the newest first; `after` is the `next` of the
        page before."""
        self.check(path)
        with self.folder(path) as folder, os.scandir(folder) as found:
            entries = [entry for item in found if (entry := self._entry(path, item))]
        entries.sort(key=lambda entry: (not entry.folder, entry.name.casefold(), entry.name))
        if recent:
            entries.sort(key=lambda entry: entry.modified, reverse=True)
        end = after + self._limits.page
        return Page(tuple(entries[after:end]), end if end < len(entries) else None)

    @contextmanager
    def read(self, path: Sequence[str]) -> Iterator[OpenedFile]:
        if not path:
            raise FileRefusedError("name")
        self.check(path)
        with (
            self.folder(path[:-1]) as folder,
            confined(f"{folder}\\{path[-1]}", FILE) as descriptor,
        ):
            file = OpenedFile(descriptor)
            if file.size > self._limits.max_bytes:
                raise FileRefusedError("too_big")
            yield file

    def state(self, path: Sequence[str]) -> tuple[int, int]:
        """The size and the time of change of a file that can be read."""
        with self.read(path) as file:
            return file.size, file.stamp

    def taken(self, path: Sequence[str]) -> bool:
        """Whether something in the folder, even hidden, already has this name."""
        if not path:
            raise FileRefusedError("name")
        self.check(path)
        with self.folder(path[:-1]) as folder:
            return os.path.lexists(f"{folder}\\{path[-1]}")

    @contextmanager
    def _parts(self, *, create: bool = False) -> Iterator[str]:
        """Holds the hidden folder of unfinished files, on the same volume as the root."""
        with self.folder(()) as root:
            folder = f"{root}\\{PARTS_FOLDER}"
            if create:
                with suppress(FileExistsError):
                    os.mkdir(folder)
            with confined(folder, FOLDER, hidden=True):
                if create:
                    _kernel().SetFileAttributesW(folder, stat.FILE_ATTRIBUTE_HIDDEN)
                yield folder

    @contextmanager
    def part(self, transfer: str, *, create: bool = False) -> Iterator[tuple[int, str]]:
        """Holds a part that the agent made; any other file with that name is refused."""
        name = self._part_name(transfer)
        with self._parts(create=create) as folder:
            path = f"{folder}\\{name}"
            if create:
                self._make_part(path, name)
            with confined(path, _PART_FILE) as descriptor:
                record = self._record(descriptor, name)
                if not record.exists():
                    raise FileRefusedError("changed")
                try:
                    yield descriptor, path
                finally:
                    # It received its name, and is now a file of the user.
                    if not os.path.lexists(path):
                        with suppress(OSError):
                            record.unlink()

    def _record(self, descriptor: int, name: str) -> Path:
        """The empty file that says the agent made this very part: its name is the identity."""
        info = os.fstat(descriptor)
        identity = f"{info.st_dev:x}-{info.st_ino:x}-{info.st_birthtime_ns:x}"
        return self._records / f"{name}-{identity}"

    def _make_part(self, path: str, name: str) -> None:
        """Makes and records a part, unless something already has its name."""
        try:
            with confined(path, _NEW_PART_FILE) as descriptor:
                try:
                    self._records.mkdir(parents=True, exist_ok=True)
                    self._record(descriptor, name).touch()
                except OSError as error:
                    _discard(descriptor)
                    raise refusal_of(error) from None
        except FileRefusedError as refusal:
            if refusal.reason != "exists":
                raise

    @staticmethod
    def _part_name(transfer: str) -> str:
        name = f"{transfer}.part"
        if _PART.fullmatch(name) is None:
            raise FileRefusedError("name")
        return name

    def reserve(self, size: int) -> None:
        """Refuses what would not leave the reserve of the disk free."""
        missing = size + self._limits.keep_free - _free_bytes(self.place)
        if missing > 0:
            raise FileRefusedError("no_space", missing=missing)

    def _check_size(self, size: int) -> None:
        if not 0 <= size <= self._limits.max_bytes:
            raise FileRefusedError("too_big")

    def begin(self, transfer: str, size: int) -> int:
        """Starts or resumes a transfer; gives the offset of the next block to send."""
        self._check_size(size)
        name = self._part_name(transfer)
        if not os.path.lexists(f"{self.place}\\{PARTS_FOLDER}\\{name}"):
            self.reserve(size)  # a refusal leaves no new part
        with self.part(transfer, create=True) as (descriptor, _):
            held = os.fstat(descriptor).st_size
            if held > size:
                raise FileRefusedError("changed")
            if held < size:
                held -= held % BLOCK_BYTES
                os.ftruncate(descriptor, held)
            self.reserve(size - held)
            return held

    def write(self, transfer: str, size: int, offset: int, data: bytes, digest: bytes) -> int:
        """Appends one whole verified block; gives the offset of the next one."""
        self._check_size(size)
        expected = min(BLOCK_BYTES, size - offset)
        aligned = offset >= 0 and offset % BLOCK_BYTES == 0 and len(data) == expected > 0
        if not aligned or hashlib.sha256(data).digest() != digest:
            raise FileRefusedError("corrupt")
        with self.part(transfer) as (descriptor, _):
            if os.fstat(descriptor).st_size != offset:
                raise FileRefusedError("changed")
            self.reserve(len(data))
            os.lseek(descriptor, offset, os.SEEK_SET)
            if os.write(descriptor, data) != len(data):
                raise FileRefusedError("denied")
            os.fsync(descriptor)
        return offset + len(data)

    def finish(
        self,
        transfer: str,
        size: int,
        path: Sequence[str],
        *,
        replace: bool = False,
        refuse: bool = False,
    ) -> str:
        """Gives the whole file its name in one step. A name already taken gets a number, unless it
        is to `replace` the file there, which goes to the bin first, or to `refuse` (`exists`). The
        part stays after any refusal."""
        if not path:
            raise FileRefusedError("name")
        self.check(path)
        with (
            self.folder(path[:-1]) as folder,
            self.part(transfer) as (descriptor, part),
        ):
            if os.fstat(descriptor).st_size != size:
                raise FileRefusedError("changed")
            write_mark(part, MARK)
            if replace:
                make_way(f"{folder}\\{path[-1]}", self._recycle)
            for number in range(1, MAX_NUMBER):
                name = numbered_name(path[-1], number)
                self.check((*path[:-1], name))
                if rename_handle(descriptor, f"{folder}\\{name}"):
                    return name
                # Another program may take the name right after the recycling.
                if refuse or replace:
                    raise FileRefusedError("exists")
        raise FileRefusedError("denied")

    def cancel(self, transfer: str) -> None:
        name = self._part_name(transfer)
        self._remove_parts(lambda part: part.name == name)

    def clean_parts(self, transfer: str | None = None) -> int:
        """Removes the parts untouched for `part_hours` and, when `transfer` has none yet, the
        oldest ones until its new part fits in `max_parts`; gives how many."""
        oldest = time.time() - self._limits.part_hours * 3600
        new = None if transfer is None else self._part_name(transfer)
        return self._remove_parts(lambda part: _touched(part) < oldest, new)

    def _remove_parts(
        self, chosen: Callable[[os.DirEntry[str]], bool], new: str | None = None
    ) -> int:
        """The only removal of the store: single files that the agent itself made and recorded. One
        in use is held open and stays, so the next oldest leaves to make room for `new`."""
        removed = 0
        try:
            with self._parts() as folder, os.scandir(folder) as found:
                parts = sorted((i for i in found if _PART.fullmatch(i.name)), key=_touched)
                makes = new is not None and all(item.name != new for item in parts)
                over = len(parts) + 1 - self._limits.max_parts if makes else 0
                for item in parts:
                    if chosen(item) or removed < over:
                        with suppress(FileRefusedError, OSError):
                            removed += self._remove_part(f"{folder}\\{item.name}", item.name)
        except FileRefusedError as refusal:
            if refusal.reason != "missing":
                raise
        return removed

    def _remove_part(self, path: str, name: str) -> bool:
        with confined(path, _OLD_PART_FILE, hidden=True) as descriptor:
            record = self._record(descriptor, name)
            if not record.exists() or not _discard(descriptor):
                return False
        with suppress(OSError):
            record.unlink()
        return True
