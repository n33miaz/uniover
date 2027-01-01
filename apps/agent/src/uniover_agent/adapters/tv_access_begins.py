"""How many deliveries of `tv.access.begin.v1` this PC began in the last hour, kept in a file.

The server can make the agent restart, so the count cannot live only in memory. The times are of
the monotonic clock, which the processes of one boot share. After a boot it starts again: a time
ahead of it counts as now, and any other is older than it looks, so the count never falls early.
"""

import json
import os
from collections.abc import Callable
from pathlib import Path
from typing import Final

BEGINS_FILE: Final = "tv-access-begins.json"
WINDOW_SECONDS: Final = 3600.0


class AccessBegins:
    def __init__(self, runtime: Path, per_hour: int, monotonic: Callable[[], float]) -> None:
        self._path, self._per_hour = runtime / BEGINS_FILE, per_hour
        self._monotonic = monotonic

    def take(self) -> bool:
        """Counts one more, or `False` at the limit. Not being able to write it raises."""
        now = self._monotonic()
        try:
            stored = [float(at) for at in json.loads(self._path.read_text(encoding="utf-8"))]
        except FileNotFoundError:
            stored = []
        except OSError, ValueError, TypeError:
            stored = [now] * self._per_hour  # unreadable: full, for an hour
        recent = [min(at, now) for at in stored if now - at < WINDOW_SECONDS]
        allowed = len(recent) < self._per_hour
        self._path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self._path.with_suffix(".tmp")
        temporary.write_text(json.dumps([*recent, now] if allowed else recent), encoding="utf-8")
        os.replace(temporary, self._path)
        return allowed
