"""The name and the icon Task Manager shows for the agent's own program.

`uv` writes `Scripts/uniover-agent.exe` with no description, so Windows shows the file name. The
version and icon resources of the packaged `tools/uniover.exe` are copied into it. The file keeps
its name and its place: the supervisor finds the agents of this installation by them. The Python
programs stay as they are: they are signed, and the base one is not ours.
"""

import contextlib
import ctypes
import logging
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any, Final

from uniover_agent.adapters.file_swap import replace_file
from uniover_agent.adapters.process import run_hidden

_log = logging.getLogger(__name__)

RT_ICON: Final = 3
RT_GROUP_ICON: Final = 14
RT_VERSION: Final = 16
# LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE: the file is read, never run.
AS_DATA: Final = 0x22
RUN_TIMEOUT_SECONDS: Final = 20


def _kernel32() -> Any:
    library = ctypes.WinDLL("kernel32", use_last_error=True)  # type: ignore[attr-defined,unused-ignore]
    pointer, text, number = ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_ulong
    for name, result, arguments in (
        ("LoadLibraryExW", pointer, (text, pointer, number)),
        ("FreeLibrary", ctypes.c_int, (pointer,)),
        ("EnumResourceNamesW", ctypes.c_int, (pointer, pointer, pointer, pointer)),
        ("FindResourceW", pointer, (pointer, pointer, pointer)),
        ("LoadResource", pointer, (pointer, pointer)),
        ("LockResource", pointer, (pointer,)),
        ("SizeofResource", number, (pointer, pointer)),
        ("BeginUpdateResourceW", pointer, (text, ctypes.c_int)),
        (
            "UpdateResourceW",
            ctypes.c_int,
            (pointer, pointer, pointer, ctypes.c_ushort, pointer, number),
        ),
        ("EndUpdateResourceW", ctypes.c_int, (pointer, ctypes.c_int)),
    ):
        function = getattr(library, name)
        function.restype, function.argtypes = result, arguments
    return library


def _read(kernel32: Any, program: Path, kinds: tuple[int, ...]) -> list[tuple[int, int, bytes]]:
    """The numbered resources of these kinds, as (kind, number, content)."""
    module = kernel32.LoadLibraryExW(str(program), None, AS_DATA)
    if not module:
        raise OSError(f"cannot read {program.name}")
    found: list[tuple[int, int, bytes]] = []

    def keep(_module: int, kind: int, number: int, _extra: int | None) -> int:
        entry = kernel32.FindResourceW(module, number, kind)
        data = kernel32.LockResource(kernel32.LoadResource(module, entry))
        found.append((kind, number, ctypes.string_at(data, kernel32.SizeofResource(module, entry))))
        return 1

    pointer = ctypes.c_void_p
    callback = ctypes.WINFUNCTYPE(ctypes.c_int, pointer, pointer, pointer, pointer)  # type: ignore[attr-defined,unused-ignore]
    try:
        for kind in kinds:
            kernel32.EnumResourceNamesW(module, kind, callback(keep), None)
    finally:
        kernel32.FreeLibrary(module)
    return found


def _write(kernel32: Any, program: Path, resources: list[tuple[int, int, bytes]]) -> None:
    update = kernel32.BeginUpdateResourceW(str(program), False)
    if not update:
        raise OSError(f"cannot change {program.name}")
    written = all(
        kernel32.UpdateResourceW(update, kind, number, 0, content, len(content))
        for kind, number, content in resources
    )
    if not kernel32.EndUpdateResourceW(update, not written) or not written:
        raise OSError(f"cannot change {program.name}")


def _runs(program: Path) -> bool:
    done = run_hidden(
        [str(program), "--help"], check=False, capture_output=True, timeout=RUN_TIMEOUT_SECONDS
    )
    return done.returncode == 0


def name_agent_program(venv: Path, app: Path) -> bool:
    """Whether the agent program of `venv` shows the product name; on any failure it stays as is.

    It cannot be in use. A copy is changed and has to run before it takes the place of the program.
    """
    if os.name != "nt":
        return False
    program = venv / "Scripts" / "uniover-agent.exe"
    packaged = app / "tools" / "uniover.exe"
    if not program.is_file() or not packaged.is_file():
        return False
    named = program.with_name("uniover-agent.named.exe")
    try:
        kernel32 = _kernel32()
        if _read(kernel32, program, (RT_VERSION,)):
            return True
        shutil.copyfile(program, named)
        _write(kernel32, named, _read(kernel32, packaged, (RT_ICON, RT_GROUP_ICON, RT_VERSION)))
        if not _runs(named):
            raise OSError("the named copy does not run")
        replace_file(named, program)
    except (OSError, subprocess.SubprocessError) as exc:
        _log.warning("agent program kept without the product name (%s)", type(exc).__name__)
        return False
    finally:
        with contextlib.suppress(OSError):
            named.unlink(missing_ok=True)
    return True


if __name__ == "__main__":
    sys.exit(0 if name_agent_program(Path(sys.prefix), Path(sys.argv[1])) else 1)
