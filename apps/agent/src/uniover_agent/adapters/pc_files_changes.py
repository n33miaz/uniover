"""The disk of the changes: new folders, renaming, moving, copying and the Recycle Bin.

It works on top of the confinement of the store. The folders of both sides stay open, without
sharing deletion, while an item is used, and the item is judged by its own handle. Nothing here
removes a file of the user: the only way out is the Recycle Bin, and what it would not keep stays
where it is.
"""

import ctypes
import os
import stat
import uuid
from collections.abc import Callable, Generator, Iterable, Iterator
from contextlib import ExitStack, contextmanager, nullcontext, suppress
from pathlib import Path
from typing import Any, Final

from uniover_agent.adapters.pc_files_store import (
    BLOCK_BYTES,
    FILE,
    FOLDER,
    LEAVING,
    LONG_PREFIX,
    LOOK,
    NO_WRITER,
    Limits,
    OpenedFile,
    PcFilesStore,
    apart,
    confined,
    demand_whole,
    make_way,
    manager_roots,
    mark_room,
    read_mark,
    refusal_of,
    rename_handle,
    set_modified,
    write_mark,
)
from uniover_agent.core.pc.files.changes import Found, Give, Manager, Place, inside
from uniover_agent.core.pc.files.paths import FileRefusedError, utf16_units
from uniover_agent.core.pc.files.transfer import Root

_BIN_SETTINGS: Final = r"Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume"
_BIN_POLICY: Final = r"Software\Microsoft\Windows\CurrentVersion\Policies\Explorer"
_VOLUME_NAME: Final = 50
_HIDDEN: Final = stat.FILE_ATTRIBUTE_HIDDEN | stat.FILE_ATTRIBUTE_SYSTEM
# The smaller reading of the unit, on purpose.
_MEGABYTE: Final = 1000**2
_MAX_PATH: Final = 260
# More than the bin puts before what is inside a recycled folder: `C:\$Recycle.Bin\<SID>\$R...`.
_BIN_PATH: Final = 100

_FILE_OPERATION: Final = "3ad05575-8857-4850-9277-11b85bdb8e09"
_IFILE_OPERATION: Final = "947aab5f-0a5c-4c13-b4d6-4bf7836fc9f8"
_ISHELL_ITEM: Final = "43826d1e-e718-42ee-bc55-a1e261c37bfe"
_IUNKNOWN: Final = "00000000-0000-0000-c000-000000000046"
_IPROGRESS_SINK: Final = "04b0f1a7-9490-44bc-96e1-4296a31252e2"
# The places of the methods in the tables of `IUnknown` and `IFileOperation`.
_RELEASE, _SET_FLAGS, _DELETE_ITEM, _PERFORM = 2, 5, 18, 21
_STA: Final = 0x2
_IN_PROCESS: Final = 0x1
# SILENT, NOCONFIRMATION, ALLOWUNDO, NOERRORUI, NO_CONNECTED_ELEMENTS, WANTNUKEWARNING (a removal
# for good is never a silent yes), RECYCLEONDELETE (the bin is demanded) and EARLYFAILURE.
_BIN_FLAGS: Final = 0x4 | 0x10 | 0x40 | 0x400 | 0x2000 | 0x4000 | 0x80000 | 0x100000
# TSF_DELETE_RECYCLE_IF_POSSIBLE: only comes for an item that is on its way to the bin.
_GOES_TO_BIN: Final = 0x80
_ABORT: Final = -0x7FFFBFFC  # E_ABORT
_NO_INTERFACE: Final = -0x7FFFBFFE  # E_NOINTERFACE


@contextmanager
def _reasons() -> Iterator[None]:
    """A failure of Windows becomes a fixed reason: its text may hold a path."""
    try:
        yield
    except OSError as error:
        raise refusal_of(error) from None


def _identity(path: str) -> tuple[int, int]:
    with confined(path, LOOK) as descriptor:
        info = os.fstat(descriptor)
        return info.st_dev, info.st_ino


class PcFilesChanges:
    """`ChangeDisk` over the stores of a closed list of roots."""

    def __init__(self, roots: Iterable[Root[PcFilesStore]]) -> None:
        self._stores: Final = {root.id: root.store for root in roots}

    def _store(self, place: Place) -> PcFilesStore:
        if place.root not in self._stores:
            raise FileRefusedError("missing")
        return self._stores[place.root]

    @contextmanager
    def _held(self, item: Place) -> Iterator[str]:
        """The path of an item, with every folder above it held."""
        self.check(item)
        with self._store(item).folder(item.path[:-1]) as folder:
            yield f"{folder}\\{item.path[-1]}"

    def _keep_roots(self, path: str) -> None:
        """A root, or a folder with one inside, does not leave its place."""
        if any(inside(path, store.place) for store in self._stores.values()):
            raise FileRefusedError("place")

    @contextmanager
    def hold(self, *folders: Place) -> Iterator[None]:
        with ExitStack() as held:
            for folder in folders:
                store = self._store(folder)
                store.check(folder.path)
                held.enter_context(store.folder(folder.path))
            yield

    def where(self, folder: Place) -> str:
        return "\\".join((self._store(folder).place, *folder.path))

    def same_volume(self, one: Place, other: Place) -> bool:
        volumes = set()
        for folder in (one, other):
            with confined(self.where(folder), FOLDER) as descriptor:
                volumes.add(os.fstat(descriptor).st_dev)
        return len(volumes) == 1

    def check(self, item: Place) -> None:
        if not item.path:
            raise FileRefusedError("name")
        self._store(item).check(item.path)

    def is_folder(self, item: Place, *, leaves: bool) -> bool:
        with (
            self._held(item) as path,
            confined(path, LEAVING if leaves else LOOK) as descriptor,
        ):
            if leaves:
                self._keep_roots(path)
            return stat.S_ISDIR(os.fstat(descriptor).st_mode)

    def taken(self, item: Place) -> bool:
        return self._store(item).taken(item.path)

    def make_folder(self, item: Place) -> bool:
        with _reasons(), self._held(item) as path:
            try:
                os.mkdir(path)
            except FileExistsError:
                return False
            return True

    def rename(self, item: Place, target: Place, *, replace: bool) -> bool:
        with (
            self._held(item) as path,
            self._held(target) as goal,
            confined(path, LEAVING) as descriptor,
        ):
            self._keep_roots(path)
            if replace:
                make_way(goal, recycle_file)
            return rename_handle(descriptor, goal)

    # ---- copying ------------------------------------------------------------------------------

    def tree(self, item: Place, to: Place | None = None) -> Generator[Found]:
        """What the phone cannot see (links, hidden and system items) comes only marked, and is
        never opened. A visible item that cannot be copied refuses the whole copy, before anything
        is written; with `to`, also one with named data that its copy there would lose."""
        room = None if to is None else mark_room(self.where(to))
        if not self.is_folder(item, leaves=False):
            with self._held(item) as path:
                yield self._file((), path, room)
            return
        store = self._store(item)
        waiting: list[tuple[str, ...]] = [()]
        while waiting:
            below = waiting.pop()
            yield Found(below, folder=True)
            with (
                _reasons(),
                store.folder((*item.path, *below)) as folder,
                os.scandir(folder) as items,
            ):
                if room is not None:
                    # Not even the mark: the copy of a folder is a new one.
                    with confined(folder, LOOK) as descriptor:
                        demand_whole(descriptor, 0)
                for entry in items:
                    info = entry.stat(follow_symlinks=False)
                    attributes, tag = info.st_file_attributes, info.st_reparse_tag
                    reason = apart(attributes, tag)
                    inner = (*below, entry.name)
                    is_folder = bool(attributes & stat.FILE_ATTRIBUTE_DIRECTORY)
                    if reason == "hidden" and apart(attributes & ~_HIDDEN, tag) == "link":
                        reason = "link"
                    if reason == "cloud":
                        raise FileRefusedError(reason)
                    if reason is not None:
                        yield Found(inner, folder=is_folder, apart=reason)
                        continue
                    self.check(item.below(*inner))
                    if is_folder:
                        waiting.append(inner)
                    else:
                        yield self._file(inner, f"{folder}\\{entry.name}", room)

    @staticmethod
    def _file(below: tuple[str, ...], path: str, room: int | None) -> Found:
        with confined(path, FILE) as descriptor:
            if room is not None:
                demand_whole(descriptor, room)
            file = OpenedFile(descriptor)
            return Found(below, folder=False, size=file.size, stamp=file.stamp)

    def reserve(self, folder: Place, size: int) -> None:
        store = self._store(folder)
        with _reasons():
            store.clean_parts()
            store.reserve(size)

    @contextmanager
    def copy(
        self, item: Place, found: Found, to: Place, *, verify: bool, go_on: Callable[[], None]
    ) -> Iterator[Give]:
        store, identifier = self._store(to), str(uuid.uuid4())
        try:
            with (
                _reasons(),
                self._held(item) as path,
                confined(path, FILE) as descriptor,
                store.part(identifier, create=True) as (written, part),
            ):
                file = OpenedFile(descriptor)
                if (file.size, file.stamp) != (found.size, found.stamp):
                    raise FileRefusedError("changed")
                self._fill(file, written, store, go_on, verify=verify)
                # Only a source that came from another computer leaves its mark in the copy.
                if mark := read_mark(path):
                    write_mark(part, mark)
                    if verify and read_mark(part) != mark:
                        raise FileRefusedError("corrupt")
                set_modified(written, file.stamp)

                def give(target: Place, replace: bool) -> bool:
                    with self._held(target) as goal:
                        if replace:
                            make_way(goal, recycle_file)
                        return rename_handle(written, goal)

                yield give
        finally:
            # Nothing is left when the part received its name.
            with suppress(FileRefusedError, OSError):
                store.cancel(identifier)

    @staticmethod
    def _fill(
        file: OpenedFile,
        written: int,
        store: PcFilesStore,
        go_on: Callable[[], None],
        *,
        verify: bool,
    ) -> None:
        for offset in range(0, file.size, BLOCK_BYTES):
            go_on()
            data = file.block(offset)[0]
            store.reserve(len(data))
            if os.write(written, data) != len(data):
                raise FileRefusedError("no_space")
        os.fsync(written)
        if verify:
            # The source is about to leave: what is in the disk is compared with it once more.
            os.lseek(written, 0, os.SEEK_SET)
            for offset in range(0, file.size, BLOCK_BYTES):
                go_on()
                if os.read(written, BLOCK_BYTES) != file.block(offset)[0]:
                    raise FileRefusedError("corrupt")

    # ---- the Recycle Bin ----------------------------------------------------------------------

    def check_bin(self, item: Place) -> None:
        with _reasons(), self._held(item) as path:
            if not _bin_keeps(path):
                raise FileRefusedError("denied")

    def recycle(self, item: Place) -> None:
        with _reasons(), self._held(item) as path:
            with confined(path, LEAVING) as descriptor:
                self._keep_roots(path)
                folder = stat.S_ISDIR(os.fstat(descriptor).st_mode)
            _recycle(path, folder=folder)


def _recycle(path: str, *, folder: bool) -> None:
    judged = _identity(path)
    # A file cannot grow past what the bin takes while it is on its way there.
    with nullcontext() if folder else confined(path, NO_WRITER):
        _send_to_bin(
            path.removeprefix(LONG_PREFIX),
            lambda: _identity(path) == judged and _bin_keeps(path),
        )


def recycle_file(path: str) -> None:
    """Sends to the bin a plain visible file with a single name; its folder is already held."""
    with _reasons():
        _recycle(path, folder=False)


def _setting(root: int, key: str, name: str) -> int | None:
    import winreg  # noqa: PLC0415 - only exists on Windows

    try:
        with winreg.OpenKey(root, key) as opened:
            value = winreg.QueryValueEx(opened, name)[0]
    except OSError:
        return None
    return value if isinstance(value, int) else None


def _bin_room(path: str) -> int:
    """The bytes the bin of this volume takes in one item; 0 if off or if Windows does not say."""
    import winreg  # noqa: PLC0415 - only exists on Windows

    for root in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        if _setting(root, _BIN_POLICY, "NoRecycleFiles"):
            return 0
    name = ctypes.create_unicode_buffer(_VOLUME_NAME)
    kernel = ctypes.WinDLL("kernel32")
    if not kernel.GetVolumeNameForVolumeMountPointW(path[:3], name, _VOLUME_NAME):
        return 0
    key = f"{_BIN_SETTINGS}\\{name.value.rstrip('\\').rpartition('Volume')[2]}"
    if _setting(winreg.HKEY_CURRENT_USER, key, "NukeOnDelete"):
        return 0
    return (_setting(winreg.HKEY_CURRENT_USER, key, "MaxCapacity") or 0) * _MEGABYTE


def _cluster(path: str) -> int:
    sectors, size, free, total = (ctypes.c_uint32() for _ in range(4))
    kernel = ctypes.WinDLL("kernel32")
    if not kernel.GetDiskFreeSpaceW(path[:3], *map(ctypes.byref, (sectors, size, free, total))):
        raise FileRefusedError("denied")
    return sectors.value * size.value


def _bin_keeps(path: str) -> bool:
    """Whether the bin surely takes an item with all that is inside it. Windows removes for good
    what is too large or too deep for the bin, even when recycling is demanded, and says so only
    afterwards: any doubt here is a no."""
    plain = path.removeprefix(LONG_PREFIX)
    room, cluster, total, waiting = _bin_room(plain), _cluster(plain), 0, [path]
    if not room:
        return False
    with confined(path, LOOK) as descriptor:
        info = os.fstat(descriptor)
        if not stat.S_ISDIR(info.st_mode):
            waiting, total = [], info.st_size + cluster
    while waiting and total < room:
        folder = waiting.pop()
        with confined(folder, FOLDER, hidden=True), os.scandir(folder) as items:
            for entry in items:
                found = entry.stat(follow_symlinks=False)
                inner = f"{folder}\\{entry.name}"
                if (
                    utf16_units(inner) - utf16_units(LONG_PREFIX) >= _MAX_PATH
                    or utf16_units(inner) - utf16_units(path) + _BIN_PATH >= _MAX_PATH
                ):
                    return False
                # At least what it takes on the disk.
                total += found.st_size + cluster
                attributes = found.st_file_attributes
                if (
                    attributes & stat.FILE_ATTRIBUTE_DIRECTORY
                    and not attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
                ):
                    waiting.append(inner)
    return total < room


class _Sink:
    """An `IFileOperationProgressSink`: Windows asks it before each removal, and tells it after
    each one whether the item is in the bin."""

    def __init__(self, allowed: Callable[[], bool]) -> None:
        self._allowed = allowed
        self.recycled = False
        pointer, number, result = ctypes.c_void_p, ctypes.c_uint32, ctypes.c_long
        moved = (number, pointer, pointer, pointer)
        plain: Any = lambda *_: 0  # noqa: E731 - the methods with nothing to say
        methods: list[tuple[Any, tuple[Any, ...]]] = [
            (self._query, (pointer, pointer)),
            (lambda *_: 1, ()),
            (lambda *_: 1, ()),
            (plain, ()),  # StartOperations
            (plain, (result,)),  # FinishOperations
            (plain, (number, pointer, pointer)),  # PreRenameItem
            (plain, (number, pointer, pointer, result, pointer)),
            (plain, moved),  # PreMoveItem
            (plain, (*moved, result, pointer)),
            (plain, moved),  # PreCopyItem
            (plain, (*moved, result, pointer)),
            (self._before, (number, pointer)),  # PreDeleteItem
            (self._after, (number, pointer, result, pointer)),  # PostDeleteItem
            (plain, (number, pointer, pointer)),  # PreNewItem
            (plain, (*moved, number, result, pointer)),
            (plain, (number, number)),  # UpdateProgress
            (plain, ()),
            (plain, ()),
            (plain, ()),
        ]
        self._methods = [
            ctypes.WINFUNCTYPE(result, pointer, *kinds)(method) for method, kinds in methods
        ]
        table = [ctypes.cast(method, pointer).value for method in self._methods]
        self._table = (pointer * len(table))(*table)
        self._object = pointer(ctypes.addressof(self._table))
        self.pointer = pointer(ctypes.addressof(self._object))

    def _query(self, this: int, identifier: int, answer: int) -> int:
        known = {uuid.UUID(_IUNKNOWN).bytes_le, uuid.UUID(_IPROGRESS_SINK).bytes_le}
        found = ctypes.string_at(identifier, 16) in known
        ctypes.c_void_p.from_address(answer).value = this if found else None
        return 0 if found else _NO_INTERFACE

    def _before(self, _this: int, flags: int, _item: int) -> int:
        """Stops every removal that is not a recycling, or of an item that is not the judged one.
        An error here would count as a yes."""
        try:
            return 0 if flags & _GOES_TO_BIN and self._allowed() else _ABORT
        except Exception:
            return _ABORT

    def _after(self, _this: int, _flags: int, _item: int, result: int, new: int | None) -> int:
        self.recycled = result >= 0 and bool(new)
        return 0


def _call(this: ctypes.c_void_p, position: int, *values: Any) -> int:
    """Calls a method of a COM object by its place in the table."""
    table = ctypes.cast(this, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents
    kinds = [type(value) for value in values]
    method = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, *kinds)(table[position] or 0)
    return int(method(this, *values))


def _demand(result: int) -> None:
    if result < 0:
        raise FileRefusedError("denied")


def _guid(text: str) -> Any:
    return ctypes.create_string_buffer(uuid.UUID(text).bytes_le, 16)


def _send_to_bin(path: str, allowed: Callable[[], bool]) -> None:
    """Moves one item to the bin of Windows, or refuses (`denied`) and leaves it where it is."""
    ole = ctypes.WinDLL("ole32")
    shell = ctypes.WinDLL("shell32")
    _demand(ole.CoInitializeEx(None, _STA))
    sink = _Sink(allowed)
    operation, item = ctypes.c_void_p(), ctypes.c_void_p()
    try:
        _demand(
            ole.CoCreateInstance(
                _guid(_FILE_OPERATION),
                None,
                _IN_PROCESS,
                _guid(_IFILE_OPERATION),
                ctypes.byref(operation),
            )
        )
        _demand(
            shell.SHCreateItemFromParsingName(
                ctypes.c_wchar_p(path), None, _guid(_ISHELL_ITEM), ctypes.byref(item)
            )
        )
        _demand(_call(operation, _SET_FLAGS, ctypes.c_uint32(_BIN_FLAGS)))
        _demand(_call(operation, _DELETE_ITEM, item, sink.pointer))
        _demand(_call(operation, _PERFORM))
    finally:
        for thing in (item, operation):
            if thing:
                _call(thing, _RELEASE)
        ole.CoUninitialize()
    if not sink.recycled:
        raise FileRefusedError("denied")


def open_manager(limits: Limits, own: Iterable[Path]) -> Manager:
    """The roots of the file manager, with the disk of the changes over the same stores."""
    roots = manager_roots(limits, own, recycle_file)
    return Manager(roots, PcFilesChanges(roots))
