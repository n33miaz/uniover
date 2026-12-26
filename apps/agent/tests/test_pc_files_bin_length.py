"""The depth the Recycle Bin takes, in UTF-16 units: a character outside the basic plane is two."""

import os
import stat
import sys
from collections.abc import Iterator
from contextlib import contextmanager, nullcontext
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters import pc_files_changes
from uniover_agent.adapters.pc_files_store import LONG_PREFIX

windows_only = pytest.mark.skipif(sys.platform != "win32", reason="precisa do Windows")
WIDE = "\U0001f600"
LIMIT = pc_files_changes._MAX_PATH
# What is left for the item inside, with its separator, after what the bin puts before it.
BELOW = LIMIT - pc_files_changes._BIN_PATH


def units(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2


def named(size: int, *, wide: bool) -> str:
    """A name of `size` units, almost all of them in pairs if `wide`."""
    return WIDE * ((size - 1) // 2) + "x" * (2 - size % 2) if wide else "x" * size


def keeps(monkeypatch: pytest.MonkeyPatch, folder: str, name: str) -> bool:
    """The answer for a folder with one empty file inside, on a disk that only exists here."""
    path = LONG_PREFIX + folder
    top = SimpleNamespace(st_mode=stat.S_IFDIR, st_size=0)
    file = SimpleNamespace(st_size=0, st_file_attributes=stat.FILE_ATTRIBUTE_NORMAL)
    entry = SimpleNamespace(name=name, stat=lambda *, follow_symlinks: file)

    @contextmanager
    def confined(opened: str, *_: Any, **__: Any) -> Iterator[int]:
        assert opened == path
        yield 0

    disk = SimpleNamespace(fstat=lambda _: top, scandir=lambda _: nullcontext([entry]))
    with monkeypatch.context() as patch:
        patch.setattr(pc_files_changes, "os", disk)
        patch.setattr(pc_files_changes, "confined", confined)
        patch.setattr(pc_files_changes, "_bin_room", lambda _: 10**9)
        patch.setattr(pc_files_changes, "_cluster", lambda _: 10)
        return pc_files_changes._bin_keeps(path)


@pytest.mark.parametrize("wide", [False, True], ids=["basic", "wide"])
def test_the_whole_path_is_measured_in_utf16_units(
    monkeypatch: pytest.MonkeyPatch, wide: bool
) -> None:
    folder = "C:\\" + "d" * 197
    for size, kept in ((LIMIT - 1, True), (LIMIT, False)):
        name = named(size - len(folder) - 1, wide=wide)
        whole = f"{folder}\\{name}"
        assert units(whole) == size
        assert (len(whole) < LIMIT) is (wide or kept)
        # Far from the other limit, which has no say here.
        assert units(name) + 1 < BELOW
        assert keeps(monkeypatch, folder, name) is kept


@pytest.mark.parametrize("wide", [False, True], ids=["basic", "wide"])
def test_what_is_below_the_folder_is_measured_in_utf16_units(
    monkeypatch: pytest.MonkeyPatch, wide: bool
) -> None:
    folder = "C:\\f"
    for size, kept in ((BELOW - 1, True), (BELOW, False)):
        name = named(size - 1, wide=wide)
        assert units(name) + 1 == size
        assert (len(name) + 1 < BELOW) is (wide or kept)
        # Far from the other limit, which has no say here.
        assert units(f"{folder}\\{name}") < LIMIT
        assert keeps(monkeypatch, folder, name) is kept


def test_the_name_of_the_folder_itself_does_not_count_below_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The bin gives the folder another name.
    assert keeps(monkeypatch, "C:\\" + WIDE * 20, "x" * (BELOW - 2))


@windows_only
def test_a_real_folder_is_measured_in_utf16_units(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(pc_files_changes, "_bin_room", lambda _: 10**9)
    base = os.path.realpath(tmp_path)
    for size, kept in ((LIMIT - 1, True), (LIMIT, False)):
        # Another letter for each folder, both with 200 units in the whole path.
        folder = f"{base}\\".ljust(200, "k" if kept else "d")
        path = LONG_PREFIX + folder
        os.mkdir(path)
        inner = f"{path}\\{named(size - len(folder) - 1, wide=True)}"
        with open(inner, "wb"):
            pass
        assert units(inner.removeprefix(LONG_PREFIX)) == size
        assert pc_files_changes._bin_keeps(path) is kept
