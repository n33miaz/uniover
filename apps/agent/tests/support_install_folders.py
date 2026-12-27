"""The folders an install may use and the ones the uninstaller may delete from, in one table.

The installer and the uninstaller have different rules on purpose: a person may install on any
fixed disk, and the uninstaller deletes only inside the profile. Both test files read this table.
"""

import ctypes
import os
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class FolderCase:
    name: str
    template: str
    installs: bool
    """`install-windows.ps1` accepts the folder."""
    deletes: bool
    """`uninstall-windows.ps1` may delete UniOver items from the folder."""

    def path(self, *, profile: Path, local: Path, other: Path) -> str:
        return self.template.format(
            profile=profile,
            local=local,
            other=other,
            programs=os.environ.get("ProgramFiles", r"C:\Program Files"),
            windows=os.environ.get("SystemRoot", r"C:\Windows"),
        )


class _SyncRegistration(ctypes.Structure):
    """`CF_SYNC_REGISTRATION` of the Windows cloud files API."""

    _fields_ = (
        ("size", ctypes.c_uint32),
        ("provider_name", ctypes.c_wchar_p),
        ("provider_version", ctypes.c_wchar_p),
        ("root_identity", ctypes.c_void_p),
        ("root_identity_length", ctypes.c_uint32),
        ("file_identity", ctypes.c_void_p),
        ("file_identity_length", ctypes.c_uint32),
        ("provider_id", ctypes.c_byte * 16),
    )


class _SyncPolicies(ctypes.Structure):
    """`CF_SYNC_POLICIES`: 3 in both primary fields asks nothing from a provider that is absent."""

    _fields_ = (
        ("size", ctypes.c_uint32),
        ("hydration", ctypes.c_uint16),
        ("hydration_modifier", ctypes.c_uint16),
        ("population", ctypes.c_uint16),
        ("population_modifier", ctypes.c_uint16),
        ("in_sync", ctypes.c_uint32),
        ("hard_link", ctypes.c_uint32),
        ("placeholder_management", ctypes.c_uint32),
    )


@contextmanager
def cloud_folder(folder: Path) -> Iterator[None]:
    """Make `folder` one of a cloud client: it gets the attribute of a link and is none.

    Its parent is registered as the root of the client, and `folder` becomes a placeholder in it.
    """
    folder.mkdir(parents=True)
    api = ctypes.OleDLL("cldapi.dll")
    registration = _SyncRegistration(provider_name="UniOver test", provider_version="1")
    registration.size = ctypes.sizeof(registration)
    policies = _SyncPolicies(hydration=3, population=3)
    policies.size = ctypes.sizeof(policies)
    root = ctypes.c_wchar_p(str(folder.parent))
    api.CfRegisterSyncRoot(root, ctypes.byref(registration), ctypes.byref(policies), 0)
    try:
        handle = ctypes.c_void_p()
        # 3: exclusive, with write access.
        api.CfOpenFileWithOplock(ctypes.c_wchar_p(str(folder)), 3, ctypes.byref(handle))
        try:
            api.CfConvertToPlaceholder(handle, b"test", 4, 0, None, None)
        finally:
            ctypes.WinDLL("cldapi.dll").CfCloseHandle(handle)
        yield
    finally:
        api.CfUnregisterSyncRoot(root)


def write_mark(folder: Path) -> None:
    """What only the installer leaves in a folder: the commit of the installed version."""
    (folder / "app").mkdir(parents=True, exist_ok=True)
    (folder / "app" / ".version").write_text("a" * 40 + "\n", encoding="ascii")


FOLDER_CASES = (
    FolderCase("fixed", r"{local}\UniOver", installs=True, deletes=True),
    FolderCase("profile", r"{profile}\Docs\UniOver", installs=True, deletes=True),
    # A folder outside the profile stands for another disk: the rule compares only the path.
    FolderCase("other-disk", r"{other}\UniOver", installs=True, deletes=False),
    FolderCase("app-data", r"{local}\Other\UniOver", installs=True, deletes=False),
    FolderCase("program-files", r"{programs}\UniOver", installs=False, deletes=False),
    FolderCase("windows", r"{windows}\UniOver", installs=False, deletes=False),
    FolderCase("network", r"\\server\share\UniOver", installs=False, deletes=False),
)
