"""Changes on the real disk of Windows."""

import os
import sys
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import pc_files_changes, pc_files_store
from uniover_agent.adapters.pc_files_changes import PcFilesChanges
from uniover_agent.adapters.pc_files_store import BLOCK_BYTES, Limits, PcFilesStore
from uniover_agent.core.pc.files.changes import (
    Change,
    ChangeKind,
    ChangeLimits,
    Place,
    Stopped,
    run_change,
)
from uniover_agent.core.pc.files.paths import FileRefusedError, Places
from uniover_agent.core.pc.files.transfer import Conflict, Root

from .support_files import (
    HIDDEN,
    OFFLINE,
    SYSTEM,
    Desk,
    everything,
    set_attributes,
    symlink,
)
from .support_files import desk as fixture_desk  # noqa: F401
from .support_files import far as fixture_far  # noqa: F401
from .support_files import kept as fixture_kept  # noqa: F401

pytest_plugins = ["tests.support_files"]

windows_only = pytest.mark.skipif(sys.platform != "win32", reason="precisa do Windows")
WAIT = 10
HOME, OTHER = Place("documents"), Place("desktop")


def content(folder: Path) -> dict[str, bytes | None]:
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


def do(disk: Any, change: Change, stopped: Stopped = lambda: False, **limits: int) -> None:
    run_change(change, disk, stopped, ChangeLimits(**limits))


def refuses(
    why: str, disk: Any, change: Change, stopped: Stopped = lambda: False, **limits: int
) -> None:
    with pytest.raises(FileRefusedError) as error:
        do(disk, change, stopped, **limits)
    assert error.value.reason == why


# The disk of Windows
@windows_only
def test_a_link_is_never_changed_nor_followed(desk: Desk) -> None:
    desk.junction(desk.home / "junction", desk.outside)
    os.link(desk.outside / "file.txt", desk.home / "hard.txt")
    for name in ("junction", "hard.txt"):
        for change in everything(name):
            refuses("link", desk.disk, change)
    inner = HOME.below("junction")
    for change in (*everything("file.txt", folder=inner), Change("folder", inner, new_name="x")):
        refuses("link", desk.disk, change)
    (desk.home / "a.txt").write_bytes(b"a")
    for kind in ("move", "copy"):
        refuses("link", desk.disk, carry(kind, "a.txt", to=inner))
    refuses("link", desk.disk, carry("copy", "a.txt", to=inner.below("deeper")))
    assert desk.untouched()
    assert content(desk.other) == {}


@windows_only
def test_a_symbolic_link_is_never_changed_nor_followed(desk: Desk) -> None:
    symlink(desk.home / "file", desk.outside / "file.txt", folder=False)
    symlink(desk.home / "folder", desk.outside, folder=True)
    for name in ("file", "folder"):
        for change in everything(name):
            refuses("link", desk.disk, change)
    (desk.home / "a.txt").write_bytes(b"a")
    refuses("link", desk.disk, carry("move", "a.txt", to=HOME.below("folder")))
    symlink(desk.other / "a.txt", desk.outside / "file.txt", folder=False)
    refuses("link", desk.disk, carry("copy", "a.txt", conflict="replace"))
    assert desk.untouched()


@windows_only
def test_no_folder_can_be_swapped_while_an_item_moves(
    desk: Desk, monkeypatch: pytest.MonkeyPatch
) -> None:
    fill(desk.home, {"a/x": b"x"})
    fill(desk.other, {"b": None})
    real, tried = pc_files_store.rename_handle, []

    def swap_first(descriptor: int, target: str) -> bool:
        for folder in (desk.home / "a", desk.other / "b", desk.home, desk.other):
            with pytest.raises(PermissionError):
                folder.rename(folder.with_name("moved"))
            tried.append(folder.name)
        # The judged item cannot be swapped either.
        with pytest.raises(PermissionError):
            (desk.home / "a" / "x").rename(desk.home / "a" / "y")
        return real(descriptor, target)

    monkeypatch.setattr(pc_files_changes, "rename_handle", swap_first)
    do(desk.disk, carry("move", "x", folder=HOME.below("a"), to=OTHER.below("b")))
    assert tried == ["a", "b", "Documents", "Desktop"]
    assert content(desk.other) == {"b": None, "b/x": b"x"}


@windows_only
@pytest.mark.parametrize("side", ["source", "target"])
def test_a_folder_swapped_by_a_junction_in_the_middle_of_a_copy_is_refused(
    desk: Desk, side: str
) -> None:
    fill(desk.home, {"f/a.txt": b"a", "f/sub/file.txt": b"b"})
    swapped: list[Path] = []

    def stopped() -> bool:
        made = desk.other / "f" / "sub"
        if made.exists() and not swapped:
            victim = made if side == "target" else desk.home / "f" / "sub"
            victim.rename(desk.user / "kept")
            desk.junction(victim, desk.outside)
            swapped.append(victim)
        return False

    refuses("link", desk.disk, carry("copy", "f"), stopped)
    assert swapped
    assert desk.untouched()
    assert desk.parts() == []


@windows_only
@pytest.mark.parametrize("attributes", [HIDDEN, SYSTEM, HIDDEN | SYSTEM])
def test_a_hidden_or_system_item_is_never_changed(desk: Desk, attributes: int) -> None:
    fill(desk.home, {"file": b"x", "folder/inner": b"x", "open/in": b"in", "open/skip": b"x"})
    fill(desk.other, {"new": b"old"})
    for path in (desk.home / "file", desk.home / "folder", desk.home / "open" / "skip"):
        set_attributes(path, attributes)
    for name in ("file", "folder"):
        for change in everything(name):
            refuses("hidden", desk.disk, change)
    do(desk.disk, carry("copy", "open"))
    assert content(desk.other / "open") == {"in": b"in"}
    set_attributes(desk.other / "new", attributes)
    fill(desk.home, {"new": b"new"})
    refuses("hidden", desk.disk, carry("move", "new", conflict="replace"))
    refuses("exists", desk.disk, carry("move", "new", conflict="refuse"))
    do(desk.disk, carry("move", "new"))
    assert (desk.other / "new (2)").read_bytes() == b"new"


@windows_only
def test_an_item_only_in_the_cloud_is_never_copied_nor_moved(desk: Desk) -> None:
    fill(desk.home, {"photo": b"x", "f/near": b"x", "f/photo": b"x"})
    set_attributes(desk.home / "photo", OFFLINE)
    set_attributes(desk.home / "f" / "photo", OFFLINE)
    for change in everything("photo"):
        refuses("cloud", desk.disk, change)
    refuses("cloud", desk.disk, carry("copy", "f"))
    assert content(desk.other) == {}


@windows_only
def test_a_hard_link_inside_a_folder_refuses_the_copy_before_it_begins(desk: Desk) -> None:
    fill(desk.home, {"f/a": b"a"})
    os.link(desk.outside / "file.txt", desk.home / "f" / "hard")
    refuses("link", desk.disk, carry("copy", "f"))
    assert content(desk.other) == {}


@windows_only
def test_only_the_case_of_a_name_can_change(desk: Desk) -> None:
    fill(desk.home, {"file.txt": b"x", "folder/x": b"x", "taken": b"t"})
    do(desk.disk, Change("rename", HOME, ("file.txt",), "FILE.txt"))
    do(desk.disk, Change("rename", HOME, ("folder",), "Folder"))
    refuses("exists", desk.disk, Change("rename", HOME, ("FILE.txt",), "TAKEN"))
    assert sorted(os.listdir(desk.home)) == ["FILE.txt", "Folder", "taken"]


@windows_only
def test_a_new_folder_on_the_real_disk(desk: Desk) -> None:
    fill(desk.home, {"a": b"a"})
    do(desk.disk, Change("folder", HOME, new_name="Relatórios"))
    for name in ("relatórios", "A"):
        refuses("exists", desk.disk, Change("folder", HOME, new_name=name))
    refuses("place", desk.disk, Change("folder", HOME, new_name=".uniover-partes"))
    assert content(desk.home) == {"Relatórios": None, "a": b"a"}


@windows_only
@pytest.mark.parametrize("kind", ["move", "copy"])
def test_each_conflict_on_the_real_disk(desk: Desk, kept: Path, kind: ChangeKind) -> None:
    fill(desk.home, {"a.txt": b"new", "f/x": b"new"})
    fill(desk.other, {"a.txt": b"old", "F/y": b"old"})
    before = content(desk.other)
    refuses("exists", desk.disk, carry(kind, "a.txt", conflict="refuse"))
    refuses("exists", desk.disk, carry(kind, "f", conflict="refuse"))
    refuses("exists", desk.disk, carry(kind, "f", conflict="replace"))
    assert content(desk.other) == before
    do(desk.disk, carry(kind, "f"))
    do(desk.disk, carry(kind, "a.txt", conflict="replace"))
    assert content(desk.other) == before | {"a.txt": b"new", "f (2)": None, "f (2)/x": b"new"}
    assert content(kept) == {"a.txt": b"old"}
    fill(desk.home, {"a.txt": b"newer"})
    do(desk.disk, carry(kind, "a.txt"))
    assert (desk.other / "a (2).txt").read_bytes() == b"newer"
    assert desk.parts() == []


@windows_only
@pytest.mark.parametrize("size", [0, 1, BLOCK_BYTES, 2 * BLOCK_BYTES + 5])
def test_a_copy_keeps_the_bytes_and_the_date(desk: Desk, size: int) -> None:
    data = os.urandom(size)
    (desk.home / "a.bin").write_bytes(data)
    os.utime(desk.home / "a.bin", (1_000_000, 1_000_000))
    do(desk.disk, carry("copy", "a.bin"))
    assert (desk.other / "a.bin").read_bytes() == data
    assert (desk.other / "a.bin").stat().st_mtime == 1_000_000


@windows_only
def test_only_a_marked_source_leaves_the_mark_in_the_copy(desk: Desk) -> None:
    fill(desk.home, {"own.exe": b"x", "came.exe": b"x"})
    with open(f"{desk.home / 'came.exe'}:Zone.Identifier", "wb") as mark:
        mark.write(pc_files_store.MARK)
    do(desk.disk, carry("copy", "own.exe", "came.exe"))
    with open(f"{desk.other / 'came.exe'}:Zone.Identifier", "rb") as mark:
        assert mark.read() == pc_files_store.MARK
    with pytest.raises(FileNotFoundError):
        open(f"{desk.other / 'own.exe'}:Zone.Identifier", "rb").close()


@windows_only
def test_a_copy_cut_in_the_middle_leaves_no_part_and_no_half_file(desk: Desk) -> None:
    whole = os.urandom(2 * BLOCK_BYTES)
    fill(desk.home, {"f/a": whole, "f/b": whole})
    done: list[Path] = []

    def stopped() -> bool:
        done[:] = [path for path in (desk.other / "f").glob("*") if path.is_file()]
        # A part of the second file is being written.
        return bool(done) and desk.parts() != []

    refuses("changed", desk.disk, carry("copy", "f"), stopped)
    assert len(done) == 1
    assert content(desk.other) == {"f": None, f"f/{done[0].name}": whole}
    assert desk.parts() == []


@windows_only
def test_a_source_that_changes_during_the_copy_leaves_nothing(desk: Desk) -> None:
    (desk.home / "a").write_bytes(bytes(2 * BLOCK_BYTES))

    def stopped() -> bool:
        if desk.parts():
            os.utime(desk.home / "a", (1, 1))
        return False

    refuses("changed", desk.disk, carry("copy", "a"), stopped)
    assert (content(desk.other), desk.parts()) == ({}, [])


@windows_only
def test_a_folder_with_a_junction_is_copied_without_it_and_moved_with_it(desk: Desk) -> None:
    fill(desk.home, {"f/a": b"a"})
    desk.junction(desk.home / "f" / "link", desk.outside)
    do(desk.disk, carry("copy", "f"))
    assert sorted(os.listdir(desk.other / "f")) == ["a"]
    do(desk.disk, carry("move", "f"))
    desk.links.append(desk.other / "f (2)" / "link")
    assert (desk.other / "f (2)" / "link").is_junction()
    assert not (desk.home / "f").exists()
    assert desk.untouched()


@pytest.fixture
def into_the_bin(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The names that would go to the bin, which takes anything and is never touched."""
    sent: list[str] = []
    monkeypatch.setattr(pc_files_changes, "_bin_room", lambda _: 10**9)
    monkeypatch.setattr(
        pc_files_changes, "_send_to_bin", lambda path, _: sent.append(Path(path).name)
    )
    return sent


@windows_only
@pytest.mark.parametrize("what", ["hidden", "system", "hidden folder", "junction", "both"])
@pytest.mark.parametrize("folder", ["f", "f/a/b"])
def test_between_volumes_a_real_folder_with_something_left_out_stays(
    far: Desk, into_the_bin: list[str], what: str, folder: str
) -> None:
    fill(far.home, {"first": b"1", "f/x": b"x", "f/a/b/y": b"y"})
    apart = far.home / folder / ".apart"
    if what in {"junction", "both"}:
        far.junction(apart, far.outside)
    elif what == "hidden folder":
        fill(apart, {"inner": b"kept"})
    else:
        apart.write_bytes(b"kept")
    if what != "junction":
        set_attributes(apart, SYSTEM if what == "system" else HIDDEN)
    why = "link" if what in {"junction", "both"} else "hidden"
    refuses(why, far.disk, carry("move", "first", "f"))
    assert os.path.lexists(apart)
    assert (far.home / "first").exists()
    assert (content(far.other), into_the_bin) == ({}, [])
    assert far.untouched()


@windows_only
def test_between_volumes_the_real_view_files_do_not_stop_a_move(
    far: Desk, into_the_bin: list[str]
) -> None:
    fill(far.home, {"f/desktop.ini": b"view", "f/a/Thumbs.db": b"view", "f/x": b"x"})
    set_attributes(far.home / "f" / "desktop.ini", HIDDEN | SYSTEM)
    set_attributes(far.home / "f" / "a" / "Thumbs.db", HIDDEN)
    do(far.disk, carry("move", "f"))
    assert content(far.other) == {"f": None, "f/a": None, "f/x": b"x"}
    assert into_the_bin == ["f"]


@windows_only
def test_between_volumes_a_real_hidden_item_that_appears_meanwhile_keeps_the_source(
    far: Desk, into_the_bin: list[str]
) -> None:
    fill(far.home, {"f/x": b"x"})
    late = far.home / "f" / "late"

    def stopped() -> bool:
        if far.parts() and not late.exists():
            late.write_bytes(b"late")
            set_attributes(late, HIDDEN)
        return False

    refuses("hidden", far.disk, carry("move", "f"), stopped)
    assert content(far.home) == {"f": None, "f/x": b"x", "f/late": b"late"}
    assert into_the_bin == []


def add_stream(path: Path, name: str, data: bytes = b"data") -> None:
    with open(f"{path}:{name}", "wb") as stream:
        stream.write(data)


@windows_only
@pytest.mark.parametrize(
    ("where", "name", "size"),
    [
        ("last", "notes", 4),
        ("f/x", "notes", 0),
        ("f/a", "notes", 4),
        ("f/a", "Zone.Identifier", 4),
        ("last", "Zone.Identifier", 64 * 1024 + 1),
    ],
)
def test_between_volumes_an_item_with_data_a_copy_would_lose_stays(
    far: Desk, into_the_bin: list[str], where: str, name: str, size: int
) -> None:
    fill(far.home, {"first": b"1", "f/x": b"x", "f/a/y": b"y", "last": b"9"})
    add_stream(far.home / where, name, bytes(size))
    before = content(far.home)
    refuses("denied", far.disk, carry("move", "first", "f", "last"))
    assert (content(far.home), content(far.other)) == (before, {})
    assert (far.parts(), into_the_bin) == ([], [])
    do(far.disk, carry("copy", "first", "f", "last"))
    assert content(far.other) == before


@windows_only
def test_between_volumes_extra_data_that_appears_meanwhile_keeps_the_source(
    far: Desk, into_the_bin: list[str]
) -> None:
    fill(far.home, {"a": b"a"})

    def stopped() -> bool:
        if far.parts():
            add_stream(far.home / "a", "late")
            os.utime(far.home / "a", (1000, 1000))
        return False

    os.utime(far.home / "a", (1000, 1000))
    refuses("denied", far.disk, carry("move", "a"), stopped)
    assert (content(far.home), into_the_bin) == ({"a": b"a"}, [])


@windows_only
def test_between_volumes_the_mark_moves_only_when_it_is_kept(
    far: Desk, into_the_bin: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    fill(far.home, {"a": b"a"})
    add_stream(far.home / "a", "Zone.Identifier", pc_files_store.MARK)
    with monkeypatch.context() as patch:
        patch.setattr(pc_files_changes, "write_mark", lambda *_: None)
        refuses("corrupt", far.disk, carry("move", "a"))
        patch.setattr(pc_files_changes, "mark_room", lambda _: 0)
        refuses("denied", far.disk, carry("move", "a"))
    assert (content(far.other), into_the_bin) == ({}, [])
    do(far.disk, carry("move", "a"))
    assert pc_files_store.read_mark(str(far.other / "a")) == pc_files_store.MARK
    assert into_the_bin == ["a"]


@windows_only
def test_in_the_same_volume_a_folder_moves_with_its_hidden_items(desk: Desk) -> None:
    fill(desk.home, {"f/.git/config": b"kept"})
    set_attributes(desk.home / "f" / ".git", HIDDEN)
    do(desk.disk, carry("move", "f"))
    assert (desk.other / "f" / ".git" / "config").read_bytes() == b"kept"
    assert content(desk.home) == {}


@windows_only
def test_the_reserve_of_the_disk_is_kept_in_a_copy(
    desk: Desk, monkeypatch: pytest.MonkeyPatch
) -> None:
    fill(desk.home, {"a": b"0123456789"})
    disk = desk.open(Limits(keep_free=100))
    monkeypatch.setattr(pc_files_store, "_free_bytes", lambda _: 109)
    refuses("no_space", disk, carry("copy", "a"))
    assert not (desk.other / ".uniover-partes").exists()
    monkeypatch.setattr(pc_files_store, "_free_bytes", lambda _: 110)
    do(disk, carry("copy", "a"))
    assert content(desk.other) == {"a": b"0123456789"}


@windows_only
def test_a_folder_that_holds_a_root_does_not_leave_its_place(desk: Desk) -> None:
    inner = desk.home / "Inner" / "Music"
    inner.mkdir(parents=True)
    places = Places(str(desk.user.parent), str(desk.user), (str(desk.user.parent / "win"),))
    roots = [
        Root(name, name, PcFilesStore(path, places, Limits()))
        for name, path in (("documents", desk.home), ("music", inner), ("desktop", desk.other))
    ]
    disk = PcFilesChanges(roots)
    for change in everything("Inner"):
        if change.kind != "copy":
            refuses("place", disk, change)
    into = carry("move", "Music", folder=HOME.below("Inner"), to=Place("music"))
    refuses("place", disk, into)
    assert inner.is_dir()


@windows_only
def test_an_item_in_use_is_refused_before_anything_changes(desk: Desk) -> None:
    import _winapi  # noqa: PLC0415 - only exists on Windows

    fill(desk.home, {"a": b"a", "b": b"b"})
    handle = _winapi.CreateFile(str(desk.home / "b"), 0xC0000000, 0, 0, 3, 0, 0)
    try:
        for change in (carry("move", "a", "b"), Change("recycle", HOME, ("a", "b"))):
            refuses("busy", desk.disk, change)
        refuses("busy", desk.disk, carry("copy", "a", "b"))
    finally:
        _winapi.CloseHandle(handle)
    assert content(desk.home) == {"a": b"a", "b": b"b"}
    assert content(desk.other) == {}


@windows_only
def test_no_handle_stays_open_after_a_change(desk: Desk) -> None:
    fill(desk.home, {"f/sub/x": b"x", "f/y": b"y"})
    refuses("too_big", desk.disk, carry("copy", "f"), entries=2)
    refuses("exists", desk.disk, Change("folder", HOME, new_name="f"))
    do(desk.disk, carry("copy", "f"))
    for folder in (desk.home / "f" / "sub", desk.home / "f", desk.home, desk.other):
        folder.rename(folder.with_name(f"{folder.name}-free"))
