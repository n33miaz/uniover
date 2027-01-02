"""What the program holds down on the PC, written where the next program finds it.

`runtime/pc-held.json` names the modifier keys and the mouse buttons that this program pressed and
did not release yet, and nothing else: no letter and no typed text. A program ended by force leaves
it there, and the next one takes it, once.

Writing happens in a thread of its own, only when what is held changes (and once a minute while it
stays the same), so no key waits for the disk. Nothing here raises: without the record a key only
stays as it is.
"""

import json
import logging
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any, Final

from uniover_agent.adapters.absence_diary import windows_uptime_seconds
from uniover_agent.adapters.file_swap import replace_file
from uniover_agent.adapters.pc_inputs import BUTTON_PROBE_KEYS, HOLDABLE_KEYS

_log = logging.getLogger(__name__)

RECORD_FILE: Final = "pc-held.json"
# An older record says nothing about the keys of now.
MAX_AGE_SECONDS: Final = 300.0
# A long drag renews its record, or it would be too old when the program is ended.
RENEW_SECONDS: Final = 60.0
# The clock may be set back a little between the two programs.
CLOCK_SLACK_SECONDS: Final = 5.0
_MAX_BYTES: Final = 1024
_NAMES: Final = HOLDABLE_KEYS | frozenset(BUTTON_PROBE_KEYS)


def _windows_session() -> int | None:
    if sys.platform != "win32":
        return None
    from uniover_agent.adapters import secure_desktop_windows as win  # noqa: PLC0415

    try:
        return win.own_session()
    except OSError:
        return None


class HeldRecord:
    def __init__(  # noqa: PLR0913 - the clocks, the session and the swap are replaceable in tests
        self,
        runtime: Path,
        *,
        session: Callable[[], int | None] = _windows_session,
        uptime: Callable[[], float | None] = windows_uptime_seconds,
        now: Callable[[], float] = time.time,
        monotonic: Callable[[], float] = time.monotonic,
        replace: Callable[[Path, Path], None] = replace_file,
    ) -> None:
        self._path = runtime / RECORD_FILE
        self._session = session
        self._uptime = uptime
        self._now = now
        self._monotonic = monotonic
        self._replace = replace
        self._lock = threading.Lock()
        self._noted: frozenset[str] = frozenset()
        self._noted_at = 0.0
        self._pending: tuple[frozenset[str], float] | None = None
        self._writer: threading.Thread | None = None

    def note(self, held: frozenset[str]) -> None:
        """Keeps `held` as what is pressed now. Returns at once; the disk is written by a thread."""
        if not held and not self._noted:
            return  # the usual key: nothing was held and nothing is
        with self._lock:
            moment = self._monotonic()
            if held == self._noted and (not held or moment - self._noted_at < RENEW_SECONDS):
                return
            self._noted, self._noted_at = held, moment
            self._pending = (held, self._now())
            if self._writer is not None:
                return  # the one that is writing writes this next
            # Not a daemon: an orderly exit waits for the last write, which has few, short attempts.
            writer = threading.Thread(target=self._write_pending, name="pc-held", daemon=False)
            try:
                writer.start()
            except RuntimeError:  # the interpreter is ending, or there is no thread left
                _log.warning("não consegui anotar o que está apertado no PC", exc_info=True)
                return
            self._writer = writer

    def settle(self) -> None:
        """Waits for what was noted to be on the disk."""
        writer = self._writer
        if writer is not None:
            writer.join()

    def _write_pending(self) -> None:
        while True:
            with self._lock:
                pending, self._pending = self._pending, None
                if pending is None:
                    self._writer = None
                    return
            try:
                self._write(*pending)
            except Exception as exc:
                _log.warning("não consegui anotar o que está apertado no PC: %s", exc)

    def _write(self, held: frozenset[str], at: float) -> None:
        data = {"at": at, "held": sorted(held), "session": self._session()}
        self._path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self._path.with_name(f"{RECORD_FILE}.tmp")
        temporary.write_text(json.dumps(data), encoding="utf-8")
        self._replace(temporary, self._path)

    def take(self) -> frozenset[str]:
        """What the previous program left pressed, by its record. The record is moved away before it
        is read, so it is used once; damaged, old or of another Windows session, it says nothing."""
        taken = self._path.with_name(f"{RECORD_FILE}.taken")
        try:
            self._replace(self._path, taken)
            with taken.open("rb") as file:
                content = file.read(_MAX_BYTES + 1)
            taken.unlink()
        except FileNotFoundError:
            return frozenset()
        except OSError as exc:
            _log.warning("não consegui ler o que a execução anterior segurava: %s", exc)
            return frozenset()
        try:
            if len(content) > _MAX_BYTES:
                raise ValueError("too long")
            return self._valid(json.loads(content))
        except ValueError:  # includes text that is not UTF-8
            _log.warning("a anotação do que a execução anterior segurava está danificada")
            return frozenset()

    def _valid(self, data: Any) -> frozenset[str]:
        if not isinstance(data, dict):
            raise ValueError("not an object")
        held, at, session = data.get("held"), data.get("at"), data.get("session")
        if (
            not isinstance(held, list)
            or not all(isinstance(name, str) and name in _NAMES for name in held)
            or not isinstance(at, int | float)
        ):
            raise ValueError("unknown content")
        if not held:
            return frozenset()
        age = self._now() - at
        uptime = self._uptime()
        if (
            not -CLOCK_SLACK_SECONDS <= age <= MAX_AGE_SECONDS
            or (uptime is not None and age > uptime)  # Windows started again since then
            or session is None
            or session != self._session()
        ):
            _log.info("a anotação do que a execução anterior segurava não vale mais")
            return frozenset()
        return frozenset(held)
