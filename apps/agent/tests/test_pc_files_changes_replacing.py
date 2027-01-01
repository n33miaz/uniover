"""Replacing files through PC file changes."""

import os
from collections.abc import Callable
from pathlib import Path

import pytest

from uniover_agent.adapters import pc_files_changes
from uniover_agent.core.pc.files.changes import Change, ChangeKind
from uniover_agent.core.pc.files.paths import FileRefusedError

from .support_files import Desk
from .test_pc_files_changes import (
    BLOCK_BYTES,
    HOME,
    TRANSFER,
    Send,
    Setup,
    carry,
    content,
    do,
    fill,
    no_parts,
    refused_by_the_bin,
    refuses,
    windows_only,
)

pytest_plugins = ["tests.support_files", "tests.test_pc_files_changes"]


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
