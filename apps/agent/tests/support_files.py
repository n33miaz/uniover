"""A store in a temporary folder with the behaviour of `PcFilesStore`, for any system."""

import errno
import hashlib
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from pathlib import Path

from uniover_agent.adapters.pc_files_store import BLOCK_BYTES, Entry, Page
from uniover_agent.core.pc.files.paths import FileRefusedError, numbered_name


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

    def cancel(self, transfer: str) -> None:
        self.part(transfer).unlink(missing_ok=True)

    def clean_parts(self) -> int:
        self.cleanings += 1
        return 0
