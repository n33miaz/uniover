"""Changes inside the allowed folders: the rules on any system, then the real disk of Windows."""

import hashlib
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import pc_files_changes, pc_files_store, pc_files_worker
from uniover_agent.adapters.pc_files_store import BLOCK_BYTES, Limits, PcFilesStore
from uniover_agent.core.pc.files.changes import (
    Change,
    ChangeKind,
    ChangeLimits,
    Place,
    Stopped,
    run_change,
)
from uniover_agent.core.pc.files.paths import FileRefusedError
from uniover_agent.core.pc.files.transfer import Conflict

from .support_files import (
    Desk,
    FolderDisk,
    FolderStore,
)
from .support_files import desk as fixture_desk  # noqa: F401
from .support_files import kept as fixture_kept  # noqa: F401

pytest_plugins = ["tests.support_files"]

__all__ = ["BLOCK_BYTES"]

windows_only = pytest.mark.skipif(sys.platform != "win32", reason="precisa do Windows")
WAIT = 10
HOME, OTHER = Place("documents"), Place("desktop")
Setup = tuple[FolderDisk, Path, Path]


def content(folder: Path) -> dict[str, bytes | None]:
    """Everything below a folder: the bytes of each file, `None` for a folder."""
    return {
        path.relative_to(folder).as_posix(): None if path.is_dir() else path.read_bytes()
        for path in sorted(folder.rglob("*"))
        if ".uniover-partes" not in path.parts
    }


def fill(folder: Path, items: dict[str, bytes | None]) -> None:
    for name, data in items.items():
        path = folder / name
        if data is None:
            path.mkdir(parents=True)
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)


def carry(
    kind: ChangeKind,
    *names: str,
    to: Place = OTHER,
    conflict: Conflict = "rename",
    folder: Place = HOME,
) -> Change:
    return Change(kind, folder, names, to=to, conflict=conflict)


@pytest.fixture
def setup(tmp_path: Path) -> Setup:
    stores = {}
    for name in ("documents", "desktop"):
        (tmp_path / name).mkdir()
        stores[name] = FolderStore(tmp_path / name)
    disk = FolderDisk(stores, tmp_path / "bin")
    return disk, tmp_path / "documents", tmp_path / "desktop"


def do(disk: Any, change: Change, stopped: Stopped = lambda: False, **limits: int) -> None:
    run_change(change, disk, stopped, ChangeLimits(**limits))


def refuses(
    why: str, disk: Any, change: Change, stopped: Stopped = lambda: False, **limits: int
) -> None:
    with pytest.raises(FileRefusedError) as error:
        do(disk, change, stopped, **limits)
    assert error.value.reason == why


def no_parts(disk: FolderDisk) -> bool:
    return not any(any(store.parts.iterdir()) for store in disk.stores.values())


# The rules

TRANSFER = "0b6f7c1e-3f0a-4d53-9f0e-5a4b8f7f0c11"
Send = Callable[[bytes], None]


@pytest.fixture(params=["inbox", "root of the worker", "root of the manager"])
def put(request: pytest.FixtureRequest, desk: Desk, monkeypatch: pytest.MonkeyPatch) -> Send:
    """Sends `a.txt` to replace the one there, through each way the agent opens a store."""
    folders = {
        pc_files_store._DOWNLOADS: desk.user,
        pc_files_store._MANAGED["documents"][1]: desk.home,
    }
    monkeypatch.setattr(pc_files_store, "INBOX_NAME", desk.home.name)
    monkeypatch.setattr(
        pc_files_store, "_known_folder", lambda identifier: str(folders.get(identifier, ""))
    )
    monkeypatch.setattr(pc_files_store, "system_places", lambda _: desk.places)
    if request.param == "inbox":
        store = pc_files_worker.open_own_inbox(Limits())
    elif request.param == "root of the worker":
        opened = pc_files_worker.OwnRoots(("documents",), Limits())("documents")
        assert isinstance(opened, PcFilesStore)
        store = opened
    else:
        monkeypatch.setattr(pc_files_store, "INBOX_NAME", desk.other.name)
        roots = {root.id: root.store for root in pc_files_changes.open_manager(Limits(), ()).roots}
        assert isinstance(roots["documents"], PcFilesStore)
        store = roots["documents"]

    def send(data: bytes) -> None:
        assert store.begin(TRANSFER, len(data)) == 0
        if data:
            store.write(TRANSFER, len(data), 0, data, hashlib.sha256(data).digest())
        assert store.finish(TRANSFER, len(data), ["a.txt"], replace=True) == "a.txt"

    return send


def refused_by_the_bin(*_: object) -> None:
    raise FileRefusedError("denied")


ALONE = """
import sys
from uniover_agent.adapters.pc_files_changes import _send_to_bin
_send_to_bin(sys.argv[1], lambda: True)
"""


def windows_alone(path: Path) -> str:
    """Only Windows decides, in a process that ends even if a window waits for an answer."""
    try:
        done = subprocess.run(  # noqa: S603 - this interpreter and a fixed text
            [sys.executable, "-c", ALONE, str(path)],
            check=False,
            capture_output=True,
            text=True,
            timeout=30,
        )
    except subprocess.TimeoutExpired:
        return "waiting"
    return "recycled" if done.returncode == 0 else done.stderr[-200:]
