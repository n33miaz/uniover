"""Transfer behavior for PC file changes."""

import pytest

from uniover_agent.core.pc.files.changes import VIEW_FILES, Change

from .support_files import FolderDisk
from .test_pc_files_changes import (
    HOME,
    Setup,
    carry,
    content,
    do,
    fill,
    refuses,
)

pytest_plugins = ["tests.support_files", "tests.test_pc_files_changes"]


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
