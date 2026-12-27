"""Calls of Windows on items already open, and what their attributes and error codes mean."""

import ctypes
import errno
import stat
import struct
import sys
from ctypes import wintypes
from typing import Any, Final, Literal

from uniover_agent.core.pc.files.paths import FileRefusedError, RefusalReason

_RENAME_INFO: Final = 3
_DISPOSITION_INFO: Final = 4
_ALREADY_EXISTS: Final = frozenset({80, 183})
_HIDDEN: Final = stat.FILE_ATTRIBUTE_HIDDEN | stat.FILE_ATTRIBUTE_SYSTEM
# OFFLINE, RECALL_ON_OPEN and RECALL_ON_DATA_ACCESS: the content is not on this disk.
_AWAY: Final = 0x1000 | 0x40000 | 0x400000
_CLOUD_TAG: Final = 0x9000001A
_CLOUD_TAG_MASK: Final = 0xFFFF0FFF
_ERRORS: Final[dict[int, RefusalReason]] = {
    2: "missing",
    3: "missing",
    32: "busy",
    33: "busy",
    39: "no_space",
    80: "exists",
    112: "no_space",
}


def _kernel() -> Any:
    if sys.platform != "win32":
        raise OSError("the file store only exists on Windows")
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateFileW.argtypes = (
        wintypes.LPCWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
        ctypes.c_void_p,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.HANDLE,
    )
    kernel.CreateFileW.restype = wintypes.HANDLE
    kernel.GetFinalPathNameByHandleW.argtypes = (
        wintypes.HANDLE,
        wintypes.LPWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
    )
    kernel.GetFileInformationByHandleEx.argtypes = (
        wintypes.HANDLE,
        ctypes.c_int,
        ctypes.c_void_p,
        wintypes.DWORD,
    )
    kernel.SetFileInformationByHandle.argtypes = kernel.GetFileInformationByHandleEx.argtypes
    kernel.SetFileAttributesW.argtypes = (wintypes.LPCWSTR, wintypes.DWORD)
    return kernel


def apart(attributes: int, tag: int) -> Literal["hidden", "cloud", "link"] | None:
    """Why an item is not a plain one, if it is not."""
    if attributes & _HIDDEN:
        return "hidden"
    if attributes & _AWAY or tag & _CLOUD_TAG_MASK == _CLOUD_TAG:
        return "cloud"
    return "link" if attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT else None


def is_link(attributes: int, tag: int) -> bool:
    """Whether an item leads somewhere else; a folder of the cloud has a tag, but does not."""
    return bool(
        attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT and tag & _CLOUD_TAG_MASK != _CLOUD_TAG
    )


def _discard(descriptor: int) -> bool:
    """Removes the open file itself once it is closed, whatever its name is now."""
    import msvcrt  # noqa: PLC0415 - only exists on Windows

    info = struct.pack("?", True)
    handle = msvcrt.get_osfhandle(descriptor)
    return bool(_kernel().SetFileInformationByHandle(handle, _DISPOSITION_INFO, info, len(info)))


def rename_handle(descriptor: int, target: str) -> bool:
    """Moves the open file itself, whatever its name is now; `False` if `target` is taken: a
    renaming never destroys the file there."""
    import msvcrt  # noqa: PLC0415 - only exists on Windows

    name = target.encode("utf-16-le")
    # FILE_RENAME_INFO: replace, no root handle, length in bytes and the name.
    info = struct.pack("@iPI", False, 0, len(name)) + name + bytes(4)
    handle = msvcrt.get_osfhandle(descriptor)
    if _kernel().SetFileInformationByHandle(handle, _RENAME_INFO, info, len(info)):
        return True
    error = ctypes.get_last_error()
    if error in _ALREADY_EXISTS:
        return False
    raise FileRefusedError(_ERRORS.get(error, "denied"))


def refusal_of(error: OSError) -> FileRefusedError:
    """The fixed reason of a failure of Windows, whose text may hold a path."""
    if error.errno == errno.ENOSPC:
        return FileRefusedError("no_space")
    return FileRefusedError(_ERRORS.get(getattr(error, "winerror", None) or 0, "denied"))
