"""Atomic file swap that survives a short lock held by another process."""

import asyncio
import os
import time
from pathlib import Path
from typing import Final

REPLACE_ATTEMPTS: Final = 5
REPLACE_PAUSE_SECONDS: Final = 0.02


def _in_event_loop() -> bool:
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return False
    return True


def replace_file(
    source: Path,
    target: Path,
    *,
    attempts: int = REPLACE_ATTEMPTS,
    pause_seconds: float = REPLACE_PAUSE_SECONDS,
) -> None:
    """`os.replace` with a few attempts: on Windows an antivirus or the indexer holding the file
    for a moment makes the swap fail with `PermissionError`, and it passes right after.

    Inside an event loop it **never sleeps** (that would freeze the whole agent), so the attempts
    run back to back. Outside it there is a short, growing pause between them."""
    pause = not _in_event_loop()
    for attempt in range(attempts):
        try:
            os.replace(source, target)
        except PermissionError:
            if attempt == attempts - 1:
                raise
            if pause:
                time.sleep(pause_seconds * (attempt + 1))
        else:
            return
