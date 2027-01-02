"""A store in a temporary folder with the behaviour of `PcFilesStore`, for any system."""

import ctypes
import errno
import hashlib
import os
import uuid
from collections.abc import Callable, Generator, Iterator, Sequence
from contextlib import contextmanager
from pathlib import Path

import pytest

from uniover_agent.adapters import pc_files_changes
from uniover_agent.adapters.pc_files_changes import PcFilesChanges
from uniover_agent.adapters.pc_files_store import BLOCK_BYTES, Entry, Limits, Page, PcFilesStore
from uniover_agent.core.pc.files.changes import Change, ChangeKind, Found, Give, Place
from uniover_agent.core.pc.files.paths import FileRefusedError, Places, check_path, numbered_name
from uniover_agent.core.pc.files.transfer import Conflict, Root

HIDDEN, SYSTEM, OFFLINE = 0x2, 0x4, 0x1000
WAIT = 10
HOME, OTHER = Place("documents"), Place("desktop")


def support_content(folder: Path) -> dict[str, bytes | None]:
    return {
        path.relative_to(folder).as_posix(): None if path.is_dir() else path.read_bytes()
        for path in sorted(folder.rglob("*"))
        if ".uniover-partes" not in path.parts
    }


def support_fill(folder: Path, items: dict[str, bytes | None]) -> None:
    for name, data in items.items():
        path = folder / name
        if data is None:
            path.mkdir(parents=True)
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)


def support_carry(
    kind: ChangeKind,
    *names: str,
    to: Place = OTHER,
    conflict: Conflict = "rename",
    folder: Place = HOME,
) -> Change:
    return Change(kind, folder, names, to=to, conflict=conflict)


class Desk:
    """Two roots of a user who does not exist, in the temporary folder."""

    def __init__(self, folder: Path) -> None:
        self.user = Path(os.path.realpath(folder)) / "Users" / "me"
        self.home, self.other = self.user / "Documents", self.user / "Desktop"
        self.outside = self.user / "outside"
        for path in (self.home, self.other, self.outside):
            path.mkdir(parents=True)
        (self.outside / "file.txt").write_bytes(b"outside")
        self.places = Places(
            str(self.user.parent), str(self.user), (str(self.user.parent / "win"),)
        )
        self.disk = self.open()
        self.links: list[Path] = []

    def open(self, limits: Limits | None = None) -> PcFilesChanges:
        return PcFilesChanges(
            Root(name, name, PcFilesStore(path, self.places, limits or Limits()))
            for name, path in (("documents", self.home), ("desktop", self.other))
        )

    def junction(self, link: Path, target: Path) -> None:
        import _winapi  # noqa: PLC0415 - only exists on Windows

        _winapi.CreateJunction(str(target), str(link))
        self.links.append(link)

    def untouched(self) -> bool:
        return support_content(self.outside) == {"file.txt": b"outside"}

    def parts(self) -> list[str]:
        found = []
        for root in (self.home, self.other):
            if (root / ".uniover-partes").exists():
                found += os.listdir(root / ".uniover-partes")
        return found


def set_attributes(path: Path, attributes: int) -> None:
    assert ctypes.windll.kernel32.SetFileAttributesW(str(path), attributes)


def symlink(link: Path, target: Path, *, folder: bool) -> None:
    try:
        link.symlink_to(target, target_is_directory=folder)
    except OSError:
        pytest.skip("symbolic links need a privilege this account does not have")


@pytest.fixture
def desk(tmp_path: Path) -> Iterator[Desk]:
    real_desk = Desk(tmp_path)
    yield real_desk
    for link in real_desk.links:
        if link.is_junction():
            link.unlink()


@pytest.fixture
def far(desk: Desk, monkeypatch: pytest.MonkeyPatch) -> Desk:
    """The two roots behave as if they are in different volumes."""
    monkeypatch.setattr(PcFilesChanges, "same_volume", lambda *_: False)
    return desk


@pytest.fixture
def kept(desk: Desk, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A folder in the place of the bin, which takes anything."""
    folder = desk.user / "bin"
    folder.mkdir()

    def send(path: str, allowed: Callable[[], bool]) -> None:
        assert allowed()
        os.rename(path, folder / Path(path).name)

    monkeypatch.setattr(pc_files_changes, "_bin_room", lambda _: 10**9)
    monkeypatch.setattr(pc_files_changes, "_send_to_bin", send)
    return folder


def everything(name: str, to: Place = OTHER, folder: Place = HOME) -> list[Change]:
    return [
        Change("rename", folder, (name,), "new"),
        support_carry("move", name, to=to, folder=folder),
        support_carry("copy", name, to=to, folder=folder),
        Change("recycle", folder, (name,)),
    ]


class DiskFile:
    def __init__(self, store: FolderStore, path: Path) -> None:
        self._store = store
        self._path = path
        self._file = path.open("rb")
        info = path.stat()
        self.size, self.stamp = info.st_size, info.st_mtime_ns

    def block(self, offset: int) -> tuple[bytes, bytes]:
        info = self._path.stat()
        if (info.st_size, info.st_mtime_ns) != (self.size, self.stamp):
            raise FileRefusedError("changed")
        self._file.seek(offset)
        data = self._file.read(BLOCK_BYTES)
        return data, hashlib.sha256(data).digest()

    def close(self) -> None:
        self._file.close()


class FolderStore:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.parts = root.with_name(f"{root.name}-parts")
        self.parts.mkdir(exist_ok=True)
        self.open_files = 0
        self.missing = 0
        self.disk_full_at: int | None = None
        self.cleanings = 0

    def part(self, transfer: str) -> Path:
        return self.parts / transfer

    def names(self) -> list[str]:
        return sorted(item.name for item in self.root.iterdir())

    def list(self, path: Sequence[str] = (), after: int = 0, *, recent: bool = False) -> Page:
        found = sorted(self.root.joinpath(*path).iterdir())
        entries = [
            Entry(i.name, i.is_dir(), i.stat().st_size, i.stat().st_mtime, True) for i in found
        ]
        if recent:
            entries.sort(key=lambda entry: entry.modified, reverse=True)
        end = after + 100
        return Page(tuple(entries[after:end]), end if end < len(entries) else None)

    def state(self, path: Sequence[str]) -> tuple[int, int]:
        with self.read(path) as file:
            return file.size, file.stamp

    def taken(self, path: Sequence[str]) -> bool:
        return self.root.joinpath(*path).exists()

    def begin(self, transfer: str, size: int) -> int:
        if self.missing:
            raise FileRefusedError("no_space", missing=self.missing)
        part = self.part(transfer)
        part.touch()
        held = part.stat().st_size
        return held if held == size else held - held % BLOCK_BYTES

    def write(self, transfer: str, size: int, offset: int, data: bytes, digest: bytes) -> int:
        if hashlib.sha256(data).digest() != digest:
            raise FileRefusedError("corrupt")
        if self.disk_full_at is not None and offset + len(data) > self.disk_full_at:
            raise OSError(errno.ENOSPC, "disk full: secret-name.txt")
        part = self.part(transfer)
        if part.stat().st_size != offset:
            raise FileRefusedError("changed")
        with part.open("ab") as file:
            file.write(data)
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
        assert self.part(transfer).stat().st_size == size
        for number in range(1, 9):
            target = self.root.joinpath(*path[:-1], numbered_name(path[-1], number))
            if replace or not target.exists():
                self.part(transfer).replace(target)
                return target.name
            if refuse:
                raise FileRefusedError("exists")
        raise FileRefusedError("denied")

    @contextmanager
    def read(self, path: Sequence[str]) -> Iterator[DiskFile]:
        target = self.root.joinpath(*path)
        if not target.is_file():
            raise FileRefusedError("missing")
        file = DiskFile(self, target)
        self.open_files += 1
        try:
            yield file
        finally:
            self.open_files -= 1
            file.close()

    def identity(self, path: Sequence[str]) -> str:
        with self.read(path):
            info = self.root.joinpath(*path).stat()
        return f"{info.st_ino:x}-{info.st_size:x}-{info.st_mtime_ns:x}"

    def discard(self, path: Sequence[str], identity: str) -> bool:
        if self.identity(path) != identity:
            return False
        self.root.joinpath(*path).unlink()
        return True

    def cancel(self, transfer: str) -> None:
        self.part(transfer).unlink(missing_ok=True)

    def clean_parts(self, transfer: str | None = None) -> int:
        self.cleanings += 1
        return 0


class FolderDisk:
    """The disk of the changes over the folders of some `FolderStore`, for any system."""

    def __init__(self, stores: dict[str, FolderStore], recycled: Path) -> None:
        self.stores = stores
        self.recycled = recycled
        recycled.mkdir(exist_ok=True)
        # The roots on another disk, and the names that only exist in the cloud or that the bin
        # refuses: always (`unkept`) or only when their turn comes (`stuck`).
        self.elsewhere: set[str] = set()
        self.cloud: set[str] = set()
        # The names that the phone never sees.
        self.hidden: set[str] = set()
        self.links: set[str] = set()
        self.unkept: set[str] = set()
        self.stuck: set[str] = set()
        self.room = 1024**4
        self.held: tuple[Place, ...] = ()
        self.before: Callable[[str], None] = lambda step: None

    def path(self, place: Place) -> Path:
        return self.stores[place.root].root.joinpath(*place.path)

    def _item(self, place: Place) -> Path:
        self.check(place)
        path = self.path(place)
        if not path.exists():
            raise FileRefusedError("missing")
        return path

    @contextmanager
    def hold(self, *folders: Place) -> Iterator[None]:
        for folder in folders:
            if folder.root not in self.stores or not self.path(folder).is_dir():
                raise FileRefusedError("missing")
        self.held = folders
        yield
        self.held = ()

    def where(self, folder: Place) -> str:
        return "\\".join(self.path(folder).parts)

    def same_volume(self, one: Place, other: Place) -> bool:
        return (one.root in self.elsewhere) == (other.root in self.elsewhere)

    def check(self, item: Place) -> None:
        check_path("C:\\root", item.path)

    def is_folder(self, item: Place, *, leaves: bool) -> bool:
        return self._item(item).is_dir()

    def taken(self, item: Place) -> bool:
        return self.path(item).exists()

    def tree(self, item: Place, to: Place | None = None) -> Generator[Found]:
        top = self._item(item)
        for path in (top, *(sorted(top.rglob("*")) if top.is_dir() else ())):
            below = path.relative_to(top).parts
            if not (self.hidden | self.links).isdisjoint(below[:-1]):
                continue
            if path.name in self.hidden:
                yield Found(below, folder=path.is_dir(), apart="hidden")
                continue
            if path.name in self.links:
                yield Found(below, folder=path.is_dir(), apart="link")
                continue
            if path.name in self.cloud:
                raise FileRefusedError("cloud")
            info = path.stat()
            if path.is_dir():
                yield Found(below, folder=True)
            else:
                yield Found(below, folder=False, size=info.st_size, stamp=info.st_mtime_ns)

    def reserve(self, folder: Place, size: int) -> None:
        if size > self.room:
            raise FileRefusedError("no_space")

    def make_folder(self, item: Place) -> bool:
        self.before("folder")
        if self.taken(item):
            return False
        self.path(item).mkdir()
        return True

    def rename(self, item: Place, target: Place, *, replace: bool) -> bool:
        self.before("rename")
        if not self._free(target, replace):
            return False
        self._item(item).replace(self.path(target))
        return True

    def _free(self, target: Place, replace: bool) -> bool:
        if replace and self.taken(target):
            self.recycle(target)
        return not self.taken(target)

    @contextmanager
    def copy(
        self, item: Place, found: Found, to: Place, *, verify: bool, go_on: Callable[[], None]
    ) -> Iterator[Give]:
        self.before("copy")
        part = self.stores[to.root].part(str(uuid.uuid4()))
        data = self._item(item).read_bytes()
        try:
            with part.open("wb") as file:
                for offset in range(0, len(data), BLOCK_BYTES):
                    go_on()
                    file.write(data[offset : offset + BLOCK_BYTES])

            def give(target: Place, replace: bool) -> bool:
                if not self._free(target, replace):
                    return False
                part.replace(self.path(target))
                return True

            yield give
        finally:
            part.unlink(missing_ok=True)

    def check_bin(self, item: Place) -> None:
        if item.path[-1] in self.unkept:
            raise FileRefusedError("denied")

    def recycle(self, item: Place) -> None:
        self.before("recycle")
        self.check_bin(item)
        if item.path[-1] in self.stuck:
            raise FileRefusedError("denied")
        self._item(item).replace(self.recycled / item.path[-1])
