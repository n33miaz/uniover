"""The copies the agent placed in the exchange folder for the phone, and when they leave.

A copy is known by a record the agent makes when it places it; the name of the record is the
identity of that very file (the item on the disk, its size and its time of change). A file without
a record is of the user and never leaves. A copy that was edited, replaced, renamed or moved no
longer matches: it is now of the user, and the record goes instead. The records survive a restart
and stay in the folder of the agent, like the ones of the unfinished parts.
"""

import json
import logging
import time
from collections.abc import Callable, Sequence
from contextlib import suppress
from pathlib import Path
from typing import Any, Final

from uniover_agent.core.pc.files.paths import FileRefusedError
from uniover_agent.core.pc.files.transfer import FileStore

_log = logging.getLogger(__name__)

SENT_FOLDER: Final = "pc-files-sent"
_SUFFIX: Final = ".json"
# What says that the file there is not the copy any more; any other refusal is tried again.
_GONE: Final = frozenset({"missing", "link", "hidden", "name"})


class SentCopies:
    def __init__(
        self,
        records: Path,
        open_inbox: Callable[[], FileStore],
        delay_seconds: float,
        *,
        now: Callable[[], float] = time.time,
    ) -> None:
        self._records: Final = records
        self._open_inbox: Final = open_inbox
        self._delay: Final = delay_seconds
        self._now: Final = now

    def note(self, path: Sequence[str]) -> None:
        """Records a copy the agent has just placed in the inbox, whole and with its mark: a later
        write makes it a file of the user."""
        identity = self._open_inbox().identity(path)
        self._records.mkdir(parents=True, exist_ok=True)
        self._write(self._records / f"{identity}{_SUFFIX}", path, None)

    def downloaded(self, store: FileStore, path: Sequence[str]) -> None:
        """The phone confirmed that it has the whole file: if it is a copy, its delay begins."""
        if not self._found():
            return
        record = self._records / f"{store.identity(path)}{_SUFFIX}"
        known = self._read(record) if record.exists() else None
        if known is not None:
            self._write(record, known[0], self._now())

    def expire(self) -> int:
        """Removes the copies downloaded for longer than the delay; gives how many."""
        records = self._found()
        if not records:
            return 0
        store, removed = self._open_inbox(), 0
        for record in records:
            try:
                removed += self._expire(store, record)
            except (FileRefusedError, OSError) as error:
                reason = getattr(error, "reason", type(error).__name__)
                _log.info("cópia entregue ao celular continua na pasta (%s)", reason)
        return removed

    def _expire(self, store: FileStore, record: Path) -> bool:
        known, identity = self._read(record), record.name.removesuffix(_SUFFIX)
        if known is None or not self._still_copy(store, known[0], identity):
            record.unlink(missing_ok=True)
            return False
        path, since = known
        if since is None or self._now() - since < self._delay:
            return False
        removed = store.discard(path, identity)
        record.unlink(missing_ok=True)
        return removed

    @staticmethod
    def _still_copy(store: FileStore, path: Sequence[str], identity: str) -> bool:
        try:
            return store.identity(path) == identity
        except FileRefusedError as refusal:
            if refusal.reason in _GONE:
                return False
            raise

    def _found(self) -> list[Path]:
        try:
            return sorted(self._records.glob(f"*{_SUFFIX}"))
        except FileNotFoundError:
            return []

    @staticmethod
    def _read(record: Path) -> tuple[tuple[str, ...], float | None] | None:
        """The place of a copy and when the phone confirmed it; `None` for a damaged record."""
        try:
            data: Any = json.loads(record.read_text(encoding="utf-8"))
        except ValueError:
            return None
        if not isinstance(data, dict):
            return None
        path, at = data.get("path"), data.get("at")
        if not isinstance(path, list) or not path or not all(isinstance(n, str) for n in path):
            return None
        if at is not None and (isinstance(at, bool) or not isinstance(at, int | float)):
            return None
        return tuple(path), at

    @staticmethod
    def _write(record: Path, path: Sequence[str], at: float | None) -> None:
        """In one step: a cut leaves the record as it was."""
        partial = record.with_suffix(".tmp")
        try:
            partial.write_text(json.dumps({"path": list(path), "at": at}), encoding="utf-8")
            partial.replace(record)
        finally:
            with suppress(OSError):
                partial.unlink(missing_ok=True)
