"""Recycle and cross-volume behavior for PC file changes."""

import os
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest

from uniover_agent.adapters import pc_files_changes
from uniover_agent.core.pc.files.changes import Change
from uniover_agent.core.pc.files.paths import FileRefusedError

from .support_files import Desk
from .test_pc_files_changes import (
    BLOCK_BYTES,
    HOME,
    WAIT,
    Send,
    carry,
    content,
    do,
    fill,
    refuses,
    windows_only,
)

pytest_plugins = ["tests.support_files", "tests.test_pc_files_changes"]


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
