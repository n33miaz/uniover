"""Rules for PC file changes."""

import pytest

from uniover_agent.core.pc.files.changes import (
    MAX_COPY_BYTES,
    MAX_COPY_ENTRIES,
    Change,
    ChangeKind,
    ChangeLimits,
    Place,
    inside,
)
from uniover_agent.core.pc.files.transfer import Conflict

from .test_pc_files_changes import (
    HOME,
    OTHER,
    Setup,
    carry,
    content,
    do,
    fill,
    no_parts,
    refuses,
)

pytest_plugins = ["tests.support_files", "tests.test_pc_files_changes"]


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
