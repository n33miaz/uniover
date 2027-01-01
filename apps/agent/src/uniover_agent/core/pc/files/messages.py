"""The `pc.files.*` messages: what the API asks and how the agent answers."""

from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any, Final, Protocol

from uniover_agent.core.envelopes import EnvelopeFactory, serialized_size

PC_FILES_CAPABILITY: Final = "pc.files.v1"
SCOPE_FILES: Final = "files"
# Whether the files are on, and turning them off: declared with them on or off.
PC_FILES_ACCESS_CAPABILITY: Final = "pc.files.access.v1"
ACCESS_QUERY: Final = "pc.files.access.query.v1"
ACCESS_OFF: Final = "pc.files.access.off.v1"
ROOTS_QUERY: Final = "pc.files.roots.query.v1"
LIST_QUERY: Final = "pc.files.list.query.v1"
CHANGE: Final = "pc.files.change.v1"
PUT_BEGIN: Final = "pc.files.put.begin.v1"
GET_BEGIN: Final = "pc.files.get.begin.v1"
CANCEL: Final = "pc.files.cancel.v1"
# What needs the permission for the files before it runs (the lane matches the beginning of a type).
# `pc.files.access.*` stays out: it reaches no file and has to work with the files off.
FILES_PREFIX: Final = (ROOTS_QUERY, LIST_QUERY, CHANGE, PUT_BEGIN, GET_BEGIN, CANCEL)
# The API drops a connection that sends a longer message.
MAX_LIST_BYTES: Final = 64 * 1024


class Listed(Protocol):
    """One item of a folder, as the store found it."""

    @property
    def name(self) -> str: ...
    @property
    def folder(self) -> bool: ...
    @property
    def size(self) -> int: ...
    @property
    def modified(self) -> float: ...
    @property
    def on_pc(self) -> bool: ...


def _stamp(seconds: float) -> str:
    try:
        moment = datetime.fromtimestamp(seconds, UTC)
    except OverflowError, OSError, ValueError:
        moment = datetime.fromtimestamp(0, UTC)
    return moment.isoformat(timespec="seconds").replace("+00:00", "Z")


def _item(entry: Listed) -> dict[str, Any]:
    return {
        "name": entry.name,
        "kind": "folder" if entry.folder else "file",
        "size": 0 if entry.folder else entry.size,
        "modifiedAt": _stamp(entry.modified),
        "onPc": entry.on_pc,
    }


class FilesEnvelopes(EnvelopeFactory):
    """The answers about files, checked against the contract like every other message."""

    def _answer(self, message_type: str, body: dict[str, Any], query: str) -> dict[str, Any]:
        return self._build(message_type, {**body, "at": self._utc_now()}, query)

    def files_access(self, on: bool, since: float | None, query: str) -> dict[str, Any]:
        """`since` only with the files on for the whole account."""
        body: dict[str, Any] = {"state": "on" if on else "off"}
        if on and since is not None:
            body["since"] = _stamp(since)
        return self._answer("pc.files.access.v1", body, query)

    def files_roots(self, roots: Sequence[tuple[str, str]], query: str) -> dict[str, Any]:
        items = [{"id": identifier, "label": label} for identifier, label in roots]
        return self._answer("pc.files.roots.v1", {"roots": items}, query)

    def files_list(
        self,
        folder: dict[str, Any],
        entries: Sequence[Listed],
        after: int,
        following: int | None,
        query: str,
    ) -> dict[str, Any]:
        """One page, cut short when its names would make the message too long."""
        items = [_item(entry) for entry in entries]
        while True:
            body: dict[str, Any] = {"folder": folder, "items": items}
            if following is not None:
                body["cursor"] = str(following)
            envelope = self._answer("pc.files.list.v1", body, query)
            size = serialized_size(envelope)
            if size <= MAX_LIST_BYTES or len(items) <= 1:
                return envelope
            items = items[: max(1, min(len(items) - 1, len(items) * MAX_LIST_BYTES // size))]
            following = after + len(items)

    def files_put_ready(
        self, transfer: str, offset: int, query: str, *, missing: int = 0
    ) -> dict[str, Any]:
        body = {"transferId": transfer, "offset": offset}
        if missing > 0:
            body["missingBytes"] = missing
        return self._answer("pc.files.put.ready.v1", body, query)

    def files_get_ready(self, transfer: str, size: int, offset: int, query: str) -> dict[str, Any]:
        body = {"transferId": transfer, "size": size, "offset": offset}
        return self._answer("pc.files.get.ready.v1", body, query)
