"""Windows Recycle Bin settings behavior."""

import ctypes
import os

import pytest

from uniover_agent.adapters import pc_files_changes
from uniover_agent.core.pc.files.changes import Change, Place

from .support_files import Desk
from .test_pc_files_changes import BLOCK_BYTES, fill, refuses, windows_alone, windows_only

pytest_plugins = ["tests.support_files"]

HOME = Place("documents")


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
