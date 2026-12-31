"""Reads the files of a start several at a time, before Python asks for them one by one.

At sign-in the disk is busy and the import of about a thousand small files waits for each one in
turn. The supervisor gives the first agent of a session the list the last one saved
(`runtime/start-files.txt`); the content is dropped, only the file cache of the system matters.
Nothing here can stop a start: without a list, or with an old one, the imports read as always.
"""

import contextlib
import os
import sys
import threading
from collections.abc import Iterator
from pathlib import Path
from typing import Final

VARIABLE: Final = "UNIOVER_START_FILES"
LIST_FILE: Final = "start-files.txt"
_READERS: Final = 8
_CHUNK: Final = 1 << 18
_loaded: list[tuple[str | None, str | None]] = []


def begin() -> list[threading.Thread]:
    """Starts the readers and returns at once. The variable leaves: it is not for the children."""
    listing = os.environ.pop(VARIABLE, "")
    if not listing:
        return []
    _hurry()
    with contextlib.suppress(OSError, ValueError, RuntimeError):
        names = iter(Path(listing).read_text(encoding="utf-8").splitlines())
        lock = threading.Lock()
        readers = [
            threading.Thread(target=_read, args=(names, lock), name="start-ahead", daemon=True)
            for _ in range(_READERS)
        ]
        for reader in readers:
            reader.start()
        return readers
    return []


def _hurry() -> None:
    """The high class of the start counts from here, not only after `main` is imported."""
    with contextlib.suppress(Exception):
        from uniover_agent.adapters import windows_scheduling  # noqa: PLC0415 - Windows only

        if os.environ.get(windows_scheduling.START_BOOST_VARIABLE) == "1":
            windows_scheduling.set_start_priority(high=True)


def _read(names: Iterator[str], lock: threading.Lock) -> None:
    while True:
        with lock:
            name = next(names, None)
        if name is None:
            return
        read_file(name)


def read_file(name: str) -> None:
    with contextlib.suppress(OSError, ValueError), open(name, "rb", buffering=0) as file:
        while file.read(_CHUNK):
            pass


def remember() -> None:
    """What is loaded now, when the connection is asked, is what a start needs."""
    specs = [getattr(module, "__spec__", None) for module in list(sys.modules.values())]
    _loaded[:] = [(getattr(s, "cached", None), getattr(s, "origin", None)) for s in specs]


def save(runtime: Path) -> None:
    """Writes the list for the next start. Touches the disk: call it off the loop."""
    files = [
        next((path for path in paths if path and os.path.isfile(path)), None) for paths in _loaded
    ]
    text = "\n".join(dict.fromkeys(file for file in files if file))
    if not text:
        return
    path = runtime / LIST_FILE
    temporary = path.with_name(f"{LIST_FILE}.{os.getpid()}.tmp")
    try:
        temporary.write_text(text, encoding="utf-8", newline="\n")
        temporary.replace(path)
    except OSError, ValueError:
        with contextlib.suppress(OSError):
            temporary.unlink(missing_ok=True)
