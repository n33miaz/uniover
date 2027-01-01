"""Changes inside the allowed folders: the rules on any system, then the real disk of Windows."""

import ctypes
import hashlib
import os
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import pc_files_changes, pc_files_store, pc_files_worker
from uniover_agent.adapters.pc_files_store import BLOCK_BYTES, Limits, PcFilesStore
from uniover_agent.core.pc.files.changes import (
    MAX_COPY_BYTES,
    MAX_COPY_ENTRIES,
    VIEW_FILES,
    Change,
    ChangeKind,
    ChangeLimits,
    Place,
    Stopped,
    inside,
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


def test_the_message_becomes_a_change() -> None:
    folder = {"root": "documents", "path": ["a"]}
    body = {"changeId": "x", "kind": "copy", "folder": folder, "names": ["n"], "to": folder}
    assert Change.from_body(body) == Change("copy", HOME.below("a"), ("n",), to=HOME.below("a"))
    assert Change.from_body({"kind": "folder", "folder": folder, "newName": "b"}).new_name == "b"


def test_a_folder_is_made_and_a_name_already_taken_is_refused(setup: Setup) -> None:
    disk, home, _ = setup
    do(disk, Change("folder", HOME, new_name="new"))
    refuses("exists", disk, Change("folder", HOME, new_name="new"))
    refuses("name", disk, Change("folder", HOME, new_name=".."))
    assert content(home) == {"new": None}


def test_a_new_name_never_replaces(setup: Setup) -> None:
    disk, home, _ = setup
    fill(home, {"a": b"a", "b": b"b"})
    refuses("exists", disk, Change("rename", HOME, ("a",), "b"))
    do(disk, Change("rename", HOME, ("a",), "c"))
    assert content(home) == {"b": b"b", "c": b"a"}


@pytest.mark.parametrize("kind", ["move", "copy"])
def test_a_repeated_name_receives_a_number(setup: Setup, kind: ChangeKind) -> None:
    disk, home, other = setup
    fill(home, {"a.txt": b"new", "f/x": b"new"})
    fill(other, {"a.txt": b"old", "a (2).txt": b"old", "f/y": b"old"})
    do(disk, carry(kind, "a.txt", "f"))
    kept_items = {"a.txt": b"old", "a (2).txt": b"old", "f": None, "f/y": b"old"}
    assert content(other) == kept_items | {"a (3).txt": b"new", "f (2)": None, "f (2)/x": b"new"}
    assert bool(content(home)) is (kind == "copy")
    assert no_parts(disk)


@pytest.mark.parametrize("kind", ["move", "copy"])
def test_a_repeated_name_can_refuse_before_anything_changes(setup: Setup, kind: ChangeKind) -> None:
    disk, home, other = setup
    fill(home, {"a": b"new", "b": b"new"})
    fill(other, {"b": b"old"})
    disk.before = pytest.fail
    refuses("exists", disk, carry(kind, "a", "b", conflict="refuse"))
    assert content(other) == {"b": b"old"}


@pytest.mark.parametrize("kind", ["move", "copy"])
def test_only_a_file_over_a_file_is_replaced(setup: Setup, kind: ChangeKind) -> None:
    disk, home, other = setup
    fill(home, {"file": b"new", "folder/x": b"new", "mixed": b"new", "turned/x": b"new"})
    fill(other, {"file": b"old", "folder/y": b"old", "mixed/y": b"old", "turned": b"old"})
    before = content(other)
    for name in ("folder", "mixed", "turned"):
        refuses("exists", disk, carry(kind, "file", name, conflict="replace"))
    assert content(other) == before
    do(disk, carry(kind, "file", conflict="replace"))
    assert content(other) == before | {"file": b"new"}


@pytest.mark.parametrize("kind", ["move", "copy"])
def test_a_folder_does_not_go_into_itself(setup: Setup, kind: ChangeKind) -> None:
    disk, home, _ = setup
    fill(home, {"a/b/c": None, "ab": None, "file": b""})
    before = content(home)
    disk.before = pytest.fail
    for target in (HOME.below("a"), HOME.below("a", "b"), HOME.below("a", "b", "c")):
        refuses("place", disk, carry(kind, "file", "a", to=target))
    assert content(home) == before
    disk.before = lambda step: None
    do(disk, carry(kind, "a", to=HOME.below("ab")))
    assert (home / "ab" / "a" / "b" / "c").is_dir()


def test_one_folder_is_inside_another_by_whole_names() -> None:
    assert inside("C:\\a", "c:\\A")
    assert inside("C:\\a", "C:\\A\\b")
    assert not inside("C:\\a", "C:\\ab")
    assert not inside("C:\\a\\b", "C:\\a")


@pytest.mark.parametrize("conflict", ["rename", "replace", "refuse"])
def test_moving_to_the_same_folder_changes_nothing(setup: Setup, conflict: Conflict) -> None:
    disk, home, _ = setup
    fill(home, {"a": b"a", "f/x": b"x"})
    before = content(home)
    disk.before = pytest.fail
    do(disk, carry("move", "a", "f", to=HOME, conflict=conflict))
    refuses("missing", disk, carry("move", "a", "gone", to=HOME))
    assert content(home) == before


def test_copying_to_the_same_folder_makes_a_numbered_copy_or_refuses(setup: Setup) -> None:
    disk, home, _ = setup
    fill(home, {"a": b"a"})
    for conflict in ("replace", "refuse"):
        change = carry("copy", "a", to=HOME, conflict=conflict)
        refuses("exists", disk, change)
    do(disk, carry("copy", "a", to=HOME))
    assert content(home) == {"a": b"a", "a (2)": b"a"}


def test_the_limits_of_a_copy_refuse_before_anything_is_written(setup: Setup) -> None:
    disk, home, other = setup
    fill(home, {"f/a": b"123", "f/b": b"45", "g": b"6"})
    disk.before = pytest.fail
    # The folder counts too: `f`, `a`, `b` and `g`.
    refuses("too_big", disk, carry("copy", "f", "g"), entries=3)
    refuses("too_big", disk, carry("copy", "f", "g"), size=5)
    disk.room = 5
    refuses("no_space", disk, carry("copy", "f", "g"))
    disk.room, disk.cloud = 6, {"b"}
    refuses("cloud", disk, carry("copy", "g", "f"))
    assert content(other) == {}
    disk.cloud, disk.before = set(), lambda step: None
    do(disk, carry("copy", "f", "g"), entries=4, size=6)
    assert content(other) == content(home)


def test_the_limits_are_the_agreed_ones() -> None:
    assert (MAX_COPY_ENTRIES, MAX_COPY_BYTES) == (10_000, 20 * 1024**3)
    assert ChangeLimits() == ChangeLimits(MAX_COPY_ENTRIES, MAX_COPY_BYTES)


def test_the_whole_path_of_the_content_is_checked_before_the_copy(setup: Setup) -> None:
    disk, home, other = setup
    long = "x" * 100
    fill(home, {f"f/{long}/file": b"x"})
    fill(other, {f"{long}": None})
    (other / long / ("y" * 25)).mkdir()
    refuses("too_long", disk, carry("copy", "f", to=OTHER.below(long, "y" * 25)))
    assert content(other / long) == {"y" * 25: None}


@pytest.mark.parametrize("kind", ["move", "copy", "recycle"])
def test_every_name_is_checked_before_the_first_one_is_touched(
    setup: Setup, kind: ChangeKind
) -> None:
    disk, home, _ = setup
    fill(home, {"a": b"a", "b": b"b"})
    disk.before = pytest.fail
    to = None if kind == "recycle" else OTHER
    refuses("missing", disk, Change(kind, HOME, ("a", "gone"), to=to))
    refuses("name", disk, Change(kind, HOME, ("a", ".."), to=to))
    refuses("name", disk, Change(kind, HOME, ("a", "A"), to=to))
    refuses("missing", disk, Change(kind, Place("other"), ("a",), to=to))
    if to is not None:
        refuses("missing", disk, carry(kind, "a", to=Place("other")))
        refuses("missing", disk, carry(kind, "a", to=OTHER.below("gone")))
    assert content(home) == {"a": b"a", "b": b"b"}


def test_what_the_bin_does_not_keep_stops_everything_before_the_first_item(setup: Setup) -> None:
    disk, home, _ = setup
    fill(home, {"a": b"a", "b": b"b"})
    disk.unkept = {"b"}
    refuses("denied", disk, Change("recycle", HOME, ("a", "b")))
    disk.elsewhere = {"desktop"}
    refuses("denied", disk, carry("move", "a", "b"))
    assert content(home) == {"a": b"a", "b": b"b"}
    assert content(disk.recycled) == {}
    do(disk, Change("recycle", HOME, ("a",)))
    assert content(disk.recycled) == {"a": b"a"}


def test_a_failure_in_the_middle_keeps_what_is_done(setup: Setup) -> None:
    disk, home, _ = setup
    fill(home, {"a": b"a", "b": b"b", "c": b"c"})
    disk.stuck = {"b"}
    refuses("denied", disk, Change("recycle", HOME, ("a", "b", "c")))
    assert content(home) == {"b": b"b", "c": b"c"}


def test_between_volumes_the_source_goes_to_the_bin_after_the_copy(setup: Setup) -> None:
    disk, home, other = setup
    fill(home, {"a": b"a", "f/x": b"x"})
    disk.elsewhere = {"desktop"}
    steps: list[str] = []
    disk.before = steps.append
    do(disk, carry("move", "a", "f"))
    assert steps == ["copy", "recycle", "folder", "copy", "recycle"]
    assert content(other) == content(disk.recycled) == {"a": b"a", "f": None, "f/x": b"x"}
    assert content(home) == {}


def test_between_volumes_a_source_that_changed_stays(setup: Setup) -> None:
    disk, home, other = setup
    fill(home, {"f/x": b"x"})
    disk.elsewhere = {"desktop"}

    def meanwhile(step: str) -> None:
        if step == "copy":
            (home / "f" / "late").write_bytes(b"late")

    disk.before = meanwhile
    refuses("changed", disk, carry("move", "f"))
    assert content(home) == {"f": None, "f/x": b"x", "f/late": b"late"}
    assert content(other) == {"f": None, "f/x": b"x"}
    assert content(disk.recycled) == {}


def leave_out(disk: FolderDisk, why: str, name: str) -> None:
    (disk.hidden if why == "hidden" else disk.links).add(name)


@pytest.mark.parametrize("why", ["hidden", "link"])
@pytest.mark.parametrize("where", ["f/apart", "f/apart/inner", "f/a/b/apart", "f/a/b/apart/inner"])
def test_between_volumes_a_folder_with_something_left_out_does_not_move(
    setup: Setup, why: str, where: str
) -> None:
    disk, home, other = setup
    fill(home, {"first": b"1", "f/x": b"x", where: b"kept"})
    before = content(home)
    leave_out(disk, why, "apart")
    disk.elsewhere = {"desktop"}
    disk.before = pytest.fail
    refuses(why, disk, carry("move", "first", "f"))
    assert content(home) == before
    assert (content(other), content(disk.recycled)) == ({}, {})


@pytest.mark.parametrize("why", ["hidden", "link"])
def test_what_is_left_out_stops_neither_a_copy_nor_a_move_in_the_same_volume(
    setup: Setup, why: str
) -> None:
    disk, home, other = setup
    fill(home, {"f/x": b"x", "f/a/apart/inner": b"kept"})
    before = content(home)
    leave_out(disk, why, "apart")
    for elsewhere in (set(), {"desktop"}):
        disk.elsewhere = elsewhere
        do(disk, carry("copy", "f"))
    assert content(home) == before
    copied = {"f": None, "f/a": None, "f/x": b"x"}
    assert content(other) == copied | {"f (2)": None, "f (2)/a": None, "f (2)/x": b"x"}
    disk.elsewhere = set()
    do(disk, carry("move", "f"))
    assert (other / "f (3)" / "a" / "apart" / "inner").read_bytes() == b"kept"
    assert content(home) == {}


def test_between_volumes_only_the_view_files_of_windows_are_left_behind(setup: Setup) -> None:
    assert VIEW_FILES == {"desktop.ini", "thumbs.db"}
    disk, home, other = setup
    fill(home, {"f/Desktop.ini": b"view", "f/a/Thumbs.db": b"view", "f/x": b"x"})
    fill(home, {"g/desktop.ini/inner": b"kept", "h/thumbs.db": b"kept"})
    disk.elsewhere = {"desktop"}
    disk.hidden = {"Desktop.ini", "Thumbs.db", "desktop.ini"}
    disk.links = {"thumbs.db"}
    # Only the names of files: a folder or a link that has one of them still stops the move.
    refuses("hidden", disk, carry("move", "g"))
    refuses("link", disk, carry("move", "h"))
    do(disk, carry("move", "f"))
    assert content(other) == {"f": None, "f/a": None, "f/x": b"x"}
    assert content(disk.recycled)["f/a/Thumbs.db"] == b"view"


@pytest.mark.parametrize("why", ["hidden", "link"])
def test_between_volumes_something_left_out_that_appears_meanwhile_keeps_the_source(
    setup: Setup, why: str
) -> None:
    disk, home, other = setup
    fill(home, {"f/x": b"x"})
    leave_out(disk, why, "late")
    disk.elsewhere = {"desktop"}

    def meanwhile(step: str) -> None:
        if step == "copy":
            (home / "f" / "late").write_bytes(b"late")

    disk.before = meanwhile
    refuses(why, disk, carry("move", "f"))
    assert content(home) == {"f": None, "f/x": b"x", "f/late": b"late"}
    assert content(other) == {"f": None, "f/x": b"x"}
    assert content(disk.recycled) == {}


def test_a_name_taken_during_the_change_is_not_replaced(setup: Setup) -> None:
    disk, home, other = setup
    fill(home, {"a": b"new"})

    def meanwhile(_: str) -> None:
        (other / "a").write_bytes(b"other")

    disk.before = meanwhile
    refuses("exists", disk, carry("copy", "a", conflict="refuse"))
    assert content(other) == {"a": b"other"}
    (other / "a").unlink()
    do(disk, carry("copy", "a"))
    assert content(other) == {"a": b"other", "a (2)": b"new"}


@pytest.mark.parametrize("kind", ["move", "copy"])
def test_a_file_the_bin_does_not_keep_is_not_replaced(setup: Setup, kind: ChangeKind) -> None:
    disk, home, other = setup
    fill(home, {"a": b"new", "b": b"new"})
    fill(other, {"b": b"old"})
    disk.unkept.add("b")
    refuses("denied", disk, carry(kind, "a", "b", conflict="replace"))
    # Judged before the first item is touched.
    assert content(home) == {"a": b"new", "b": b"new"}
    assert content(other) == {"b": b"old"}
    assert no_parts(disk)


def test_cancelling_stops_between_two_blocks_and_keeps_whole_files(setup: Setup) -> None:
    disk, home, other = setup
    whole = os.urandom(BLOCK_BYTES + 1)
    fill(home, {"f/a": whole, "f/b": whole})
    parts = disk.stores["desktop"].parts

    def stopped() -> bool:
        written = [part.stat().st_size for part in parts.iterdir()]
        return (other / "f" / "a").exists() and bool(written)

    refuses("changed", disk, carry("copy", "f"), stopped)
    assert content(other) == {"f": None, "f/a": whole}
    assert content(home) == {"f": None, "f/a": whole, "f/b": whole}
    assert no_parts(disk)


def test_a_change_cancelled_before_it_starts_does_nothing(setup: Setup) -> None:
    disk, home, _ = setup
    fill(home, {"a": b"a"})
    for change in (
        Change("folder", HOME, new_name="new"),
        Change("rename", HOME, ("a",), "b"),
        Change("recycle", HOME, ("a",)),
        carry("move", "a"),
    ):
        refuses("changed", disk, change, lambda: True)
    assert content(home) == {"a": b"a"}


# Replacing a file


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
        # The inbox is elsewhere, so that the documents are a root of their own.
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


@windows_only
@pytest.mark.parametrize("data", [b"", b"new"])
def test_a_received_file_sends_the_replaced_one_to_the_bin(
    desk: Desk, kept: Path, put: Send, data: bytes
) -> None:
    fill(desk.home, {"a.txt": b"old"})
    put(data)
    assert content(desk.home) == {"a.txt": data}
    assert content(kept) == {"a.txt": b"old"}
    assert desk.parts() == []


@windows_only
@pytest.mark.parametrize("data", [b"", b"new"])
def test_a_received_file_waits_when_the_bin_refuses_the_replaced_one(
    desk: Desk, put: Send, monkeypatch: pytest.MonkeyPatch, data: bytes
) -> None:
    fill(desk.home, {"a.txt": b"old"})
    monkeypatch.setattr(pc_files_changes, "_send_to_bin", refused_by_the_bin)
    with pytest.raises(FileRefusedError) as error:
        put(data)
    assert error.value.reason == "denied"
    assert content(desk.home) == {"a.txt": b"old"}
    assert (desk.home / ".uniover-partes" / f"{TRANSFER}.part").read_bytes() == data


def refused_by_the_bin(*_: object) -> None:
    raise FileRefusedError("denied")


@windows_only
@pytest.mark.parametrize("kind", ["move", "copy"])
def test_a_change_sends_the_replaced_file_to_the_bin(
    desk: Desk, kept: Path, kind: ChangeKind
) -> None:
    fill(desk.home, {"a.txt": b"new"})
    fill(desk.other, {"a.txt": b"old"})
    do(desk.disk, carry(kind, "a.txt", conflict="replace"))
    assert content(desk.other) == {"a.txt": b"new"}
    assert content(kept) == {"a.txt": b"old"}
    assert content(desk.home) == ({} if kind == "move" else {"a.txt": b"new"})


@windows_only
@pytest.mark.parametrize("kind", ["move", "copy"])
def test_a_change_keeps_both_files_when_the_bin_refuses_the_replaced_one(
    desk: Desk, monkeypatch: pytest.MonkeyPatch, kind: ChangeKind
) -> None:
    fill(desk.home, {"a.txt": b"new"})
    fill(desk.other, {"a.txt": b"old"})
    monkeypatch.setattr(pc_files_changes, "_bin_room", lambda _: 10**9)
    monkeypatch.setattr(pc_files_changes, "_send_to_bin", refused_by_the_bin)
    refuses("denied", desk.disk, carry(kind, "a.txt", conflict="replace"))
    assert content(desk.home) == {"a.txt": b"new"}
    assert content(desk.other) == {"a.txt": b"old"}
    assert desk.parts() == []


@windows_only
@pytest.mark.parametrize("kind", ["move", "copy"])
def test_a_file_that_takes_the_name_after_the_recycling_is_not_replaced(
    desk: Desk, kept: Path, monkeypatch: pytest.MonkeyPatch, kind: ChangeKind
) -> None:
    fill(desk.home, {"a.txt": b"new"})
    fill(desk.other, {"a.txt": b"old"})
    send = pc_files_changes._send_to_bin

    def then_another(path: str, allowed: Callable[[], bool]) -> None:
        send(path, allowed)
        Path(path).write_bytes(b"another")

    monkeypatch.setattr(pc_files_changes, "_send_to_bin", then_another)
    refuses("exists", desk.disk, carry(kind, "a.txt", conflict="replace"))
    assert content(desk.home) == {"a.txt": b"new"}
    assert content(desk.other) == {"a.txt": b"another"}
    assert content(kept) == {"a.txt": b"old"}


# The Recycle Bin of Windows


class Bin:
    """What the tests put in the bin; only that is removed at the end."""

    def __init__(self) -> None:
        self.sent: list[Path] = []

    @staticmethod
    def _read(note: Path) -> bytes:
        """Windows may hold a note for a moment right after writing it."""
        end = time.monotonic() + WAIT
        while True:
            try:
                return note.read_bytes()
            except PermissionError:
                if time.monotonic() > end:
                    raise
                time.sleep(0.05)

    def found(self, path: Path) -> Path | None:
        """The item that was at `path`, by the note that Windows keeps beside it."""
        for user in Path(f"{path.anchor}$Recycle.Bin").iterdir():
            try:
                notes = list(user.glob("$I*"))
            except OSError:
                continue
            for note in notes:
                # Header, size, date, length of the path and the path.
                text = self._read(note)[28:].decode("utf-16-le", "replace").rstrip("\0")
                if text.casefold() == str(path).casefold():
                    self.sent += [note, note.with_name(f"$R{note.name[2:]}")]
                    return self.sent[-1]
        return None


@pytest.fixture
def recycled(desk: Desk) -> Iterator[Bin]:
    if pc_files_changes._bin_room(str(desk.home)) == 0:
        pytest.skip("this machine keeps nothing in the Recycle Bin")
    found = Bin()
    yield found
    for path in reversed(found.sent):
        if path.is_dir():
            for inner in path.iterdir():
                inner.unlink()
            path.rmdir()
        else:
            path.unlink(missing_ok=True)


@windows_only
def test_a_recycled_item_is_in_the_bin(desk: Desk, recycled: Bin) -> None:
    fill(desk.home, {"a.txt": b"a", "f/x": b"x", "stays": b"s"})
    # In another thread, as in the agent, where COM was never started.
    change = Change("recycle", HOME, ("a.txt", "f"))
    errors: list[Exception] = []

    def work() -> None:
        try:
            do(desk.disk, change)
        except Exception as error:
            errors.append(error)

    thread = threading.Thread(target=work)
    thread.start()
    thread.join(60)
    assert (errors, thread.is_alive()) == ([], False)
    assert content(desk.home) == {"stays": b"s"}
    file, folder = recycled.found(desk.home / "a.txt"), recycled.found(desk.home / "f")
    assert file is not None
    assert file.read_bytes() == b"a"
    assert folder is not None
    assert (folder / "x").read_bytes() == b"x"


@windows_only
def test_an_empty_file_received_leaves_the_replaced_one_in_the_real_bin(
    desk: Desk, recycled: Bin, put: Send
) -> None:
    fill(desk.home, {"a.txt": b"old"})
    put(b"")
    assert content(desk.home) == {"a.txt": b""}
    old = recycled.found(desk.home / "a.txt")
    assert old is not None
    assert old.read_bytes() == b"old"


@windows_only
def test_between_volumes_the_source_is_in_the_bin_and_the_copy_is_whole(
    far: Desk, recycled: Bin
) -> None:
    data = os.urandom(BLOCK_BYTES + 7)
    fill(far.home, {"a.bin": data, "f/x": b"x"})
    do(far.disk, carry("move", "a.bin", "f"))
    assert content(far.other) == {"a.bin": data, "f": None, "f/x": b"x"}
    assert content(far.home) == {}
    assert recycled.found(far.home / "a.bin") is not None
    assert recycled.found(far.home / "f") is not None


@windows_only
def test_between_volumes_a_copy_that_does_not_match_keeps_the_source(
    far: Desk, monkeypatch: pytest.MonkeyPatch
) -> None:
    fill(far.home, {"a": b"right"})

    def spoil(descriptor: int) -> None:
        os.lseek(descriptor, 0, os.SEEK_SET)
        os.write(descriptor, b"wrong")

    monkeypatch.setattr(os, "fsync", spoil)
    monkeypatch.setattr(pc_files_changes, "_send_to_bin", lambda *_: pytest.fail("bin"))
    refuses("corrupt", far.disk, carry("move", "a"))
    assert content(far.home) == {"a": b"right"}
    assert (content(far.other), far.parts()) == ({}, [])


@windows_only
def test_what_the_bin_does_not_surely_keep_stays_where_it_is(
    desk: Desk, monkeypatch: pytest.MonkeyPatch
) -> None:
    fill(desk.home, {"a": b"12345", "f/x": b"123", "f/sub/y": b"45"})
    before = content(desk.home)
    monkeypatch.setattr(pc_files_changes, "_send_to_bin", lambda *_: pytest.fail("bin"))
    monkeypatch.setattr(pc_files_changes, "_cluster", lambda _: 10)
    for name, weight in (("a", 15), ("f", 35)):
        for room in (0, weight):
            monkeypatch.setattr(pc_files_changes, "_bin_room", lambda _, r=room: r)
            refuses("denied", desk.disk, Change("recycle", HOME, (name,)))
        monkeypatch.setattr(pc_files_changes, "_bin_room", lambda _, r=weight: r + 1)
        desk.disk.check_bin(HOME.below(name))
    assert content(desk.home) == before


@windows_only
def test_a_folder_too_deep_for_the_bin_stays(desk: Desk, monkeypatch: pytest.MonkeyPatch) -> None:
    deep = desk.home / "f"
    while len(str(deep)) < 270:
        deep = deep / ("d" * 40)
    os.makedirs(f"\\\\?\\{deep}")
    monkeypatch.setattr(pc_files_changes, "_bin_room", lambda _: 10**9)
    monkeypatch.setattr(pc_files_changes, "_send_to_bin", lambda *_: pytest.fail("bin"))
    refuses("denied", desk.disk, Change("recycle", HOME, ("f",)))


@windows_only
def test_a_file_cannot_grow_on_its_way_to_the_bin(
    desk: Desk, monkeypatch: pytest.MonkeyPatch
) -> None:
    fill(desk.home, {"a": b"a"})
    monkeypatch.setattr(pc_files_changes, "_bin_room", lambda _: 10**9)

    def send(path: str, allowed: Callable[[], bool]) -> None:
        with pytest.raises(PermissionError):
            open(path, "ab").close()
        assert allowed()
        monkeypatch.setattr(pc_files_changes, "_bin_room", lambda _: 1)
        assert not allowed()

    monkeypatch.setattr(pc_files_changes, "_send_to_bin", send)
    do(desk.disk, Change("recycle", HOME, ("a",)))


@windows_only
def test_moving_a_folder_into_itself_is_refused_on_the_real_disk(desk: Desk) -> None:
    fill(desk.home, {"a/b/c": None})
    for to in (HOME.below("a"), HOME.below("a", "b")):
        refuses("place", desk.disk, carry("move", "a", to=to))
    assert content(desk.home) == {"a": None, "a/b": None, "a/b/c": None}


@windows_only
@pytest.mark.parametrize("why", ["not_for_the_bin", "another_item", "error"])
def test_windows_is_stopped_at_the_last_question(
    desk: Desk, monkeypatch: pytest.MonkeyPatch, why: str
) -> None:
    fill(desk.home, {"a": b"a", "f/x": b"x"})
    before = content(desk.home)
    asked: list[int] = []

    def identity(_path: str) -> tuple[int, int]:
        asked.append(1)
        if why == "error" and len(asked) % 2 == 0:
            raise FileRefusedError("missing")
        return len(asked), 0

    monkeypatch.setattr(pc_files_changes, "_bin_room", lambda _: 10**9)
    if why == "not_for_the_bin":
        # As when Windows says that this removal would be for good.
        monkeypatch.setattr(pc_files_changes, "_GOES_TO_BIN", 0)
    else:
        monkeypatch.setattr(pc_files_changes, "_identity", identity)
    for name in ("a", "f"):
        refuses("denied", desk.disk, Change("recycle", HOME, (name,)))
    assert len(asked) == (0 if why == "not_for_the_bin" else 4)
    assert content(desk.home) == before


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


@windows_only
@pytest.mark.skipif("GITHUB_ACTIONS" not in os.environ, reason="changes the bin of the machine")
@pytest.mark.parametrize(("setting", "value"), [("NukeOnDelete", 1), ("MaxCapacity", 1)])
@pytest.mark.parametrize("asks_first", [True, False])
def test_a_bin_that_is_off_or_small_keeps_the_item_in_its_place(
    desk: Desk, setting: str, value: int, asks_first: bool
) -> None:
    """Also when only Windows itself is left to say that the bin does not keep the item."""
    import winreg  # noqa: PLC0415 - only exists on Windows

    name = ctypes.create_unicode_buffer(50)
    ctypes.windll.kernel32.GetVolumeNameForVolumeMountPointW(desk.home.anchor, name, 50)
    volume = name.value.rstrip("\\").rpartition("Volume")[2]
    fill(desk.home, {"a": bytes(3 * BLOCK_BYTES)})
    said = ""
    with winreg.CreateKeyEx(
        winreg.HKEY_CURRENT_USER,
        f"{pc_files_changes._BIN_SETTINGS}\\{volume}",
        access=winreg.KEY_READ | winreg.KEY_WRITE,
    ) as key:
        try:
            old = winreg.QueryValueEx(key, setting)[0]
        except FileNotFoundError:
            old = None
        winreg.SetValueEx(key, setting, 0, winreg.REG_DWORD, value)
        try:
            if asks_first:
                refuses("denied", desk.disk, Change("recycle", HOME, ("a",)))
            else:
                said = windows_alone(desk.home / "a")
        finally:
            if old is None:
                winreg.DeleteValue(key, setting)
            else:
                winreg.SetValueEx(key, setting, 0, winreg.REG_DWORD, old)
    assert (desk.home / "a").exists(), (said, old)
    assert (desk.home / "a").stat().st_size == 3 * BLOCK_BYTES
