"""The permission the owner gave once for the files of this PC, in small files of `runtime`.

`pc-files-grant.json` is the one record: the state, since when, how it was given and the pairing it
belongs to. It is also the mark that an update must never give it again: a file that is there, even
unreadable, counts as used. The command, the installer, the tray and the agent share it, so a
change reaches the running agent without a restart.
"""

import json
import math
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final, Literal

from uniover_agent.adapters.current_pointer import replace_text
from uniover_agent.ports.pc_devices import ORIGIN_GRANT

GRANT_FILE: Final = "pc-files-grant.json"
DEVICES_FILE: Final = "pc-files-devices.json"
MANAGER_DEVICES_FILE: Final = "pc-files-manager-devices.json"
# The devices the grant approved lately, for the notices of the tray.
APPROVED_FILE: Final = "pc-files-approved.json"
# The tray asks the agent to show the window that turns the files on: only the process that puts
# the mouse and the keyboard of the app on the screen can keep them away from the answer.
ASK_FILE: Final = "pc-files-ask"
ASK_FRESH_SECONDS: Final = 60.0
MAX_APPROVED: Final = 20
VERSION: Final = 1
# The year 3000: Windows shows no local date past it.
MAX_AT: Final = 32_503_680_000
_READ_DELAYS: Final = (0.02, 0.05, 0.1)

# `on`: every device of the account. `ask`: each device is asked about. `off`: nobody.
GrantState = Literal["on", "ask", "off"]
GrantSource = Literal["installation", "update", "pc", "pairing", "phone", "lost"]
_STATES: Final[dict[str, GrantState]] = {"on": "on", "ask": "ask", "off": "off"}


@dataclass(frozen=True, slots=True)
class FilesGrant:
    state: GrantState
    at: float
    how: str
    api_url: str
    agent_id: str

    def belongs_to(self, api_url: str | None, agent_id: str | None) -> bool:
        """Whether it was given for this pairing; without a pairing it is never."""
        if not api_url or not agent_id:
            return False
        return (self.api_url, self.agent_id) == (_plain(api_url), agent_id)


def _plain(api_url: str) -> str:
    return api_url.rstrip("/")


def _read(path: Path) -> str:
    """The text of a small file; waits an instant for a program that is holding it."""
    for delay in _READ_DELAYS:
        try:
            return path.read_text(encoding="utf-8")
        except PermissionError:
            time.sleep(delay)
    return path.read_text(encoding="utf-8")


def _loaded(path: Path) -> Any:
    """The JSON of a file; `FileNotFoundError` without it, `ValueError` when it makes no sense."""
    try:
        return json.loads(_read(path))
    except RecursionError as error:
        raise ValueError("unreadable") from error


class FilesGrantFile:
    def __init__(self, base: Path) -> None:
        self._runtime = base / "runtime"
        self._path = self._runtime / GRANT_FILE

    def stamp(self) -> tuple[int, int] | None:
        """Changes when the record changes."""
        try:
            found = self._path.stat()
        except OSError:
            return None
        return found.st_mtime_ns, found.st_size

    def used(self) -> bool:
        """Whether there is a record, readable or not; in doubt, there is."""
        try:
            self._path.lstat()
        except FileNotFoundError:
            return False
        except OSError:
            return True
        return True

    def read(self) -> FilesGrant | None:
        """The record; `None` without one or when it cannot be read whole."""
        try:
            data = _loaded(self._path)
        except OSError, ValueError:
            return None
        if not isinstance(data, dict):
            return None
        state, at = _STATES.get(str(data.get("state"))), data.get("at")
        texts = [data.get(name) for name in ("how", "apiUrl", "agentId")]
        if (
            state is None
            or isinstance(at, bool)
            or not isinstance(at, int | float)
            or not 0 <= at < MAX_AT  # also refuses NaN
            or not all(isinstance(text, str) for text in texts)
        ):
            return None
        how, api_url, agent_id = map(str, texts)
        return FilesGrant(state, float(at), how, api_url, agent_id)

    def write(
        self,
        state: GrantState,
        how: GrantSource,
        *,
        api_url: str | None,
        agent_id: str | None,
        at: float | None = None,
    ) -> FilesGrant:
        grant = FilesGrant(
            state,
            time.time() if at is None else at,
            how,
            _plain(api_url or ""),
            agent_id or "",
        )
        body = {
            "version": VERSION,
            "state": grant.state,
            "at": grant.at,
            "how": grant.how,
            "apiUrl": grant.api_url,
            "agentId": grant.agent_id,
        }
        replace_text(self._path, json.dumps(body, indent=1))
        return grant

    def forget_devices(self) -> None:
        """Takes the devices that the grant approved out of the two lists, and nothing else: what
        cannot be understood stays there to be seen. `OSError` when a list cannot be read now."""
        for name in (DEVICES_FILE, MANAGER_DEVICES_FILE):
            path = self._runtime / name
            try:
                data = _loaded(path)
            except FileNotFoundError, ValueError:
                continue
            devices = data.get("devices") if isinstance(data, dict) else None
            if not isinstance(devices, dict):
                continue
            kept = {
                key: item
                for key, item in devices.items()
                if not (isinstance(item, dict) and item.get("origin") == ORIGIN_GRANT)
            }
            if len(kept) != len(devices):
                text = json.dumps(data | {"devices": kept}, ensure_ascii=False, indent=1)
                replace_text(path, text)

    # ---- what the tray tells --------------------------------------------------------------------

    def note_approved(
        self, device: str, name: str, *, api_url: str | None, agent_id: str | None
    ) -> None:
        """Another device approved by the grant; each one counts once."""
        known = self.approved(api_url, agent_id)
        if any(one == device for one, _ in known):
            return
        listed = [*known, (device, name)][-MAX_APPROVED:]
        self._write_approved(listed, api_url, agent_id)

    def forget_approved(self, *, api_url: str | None, agent_id: str | None) -> None:
        self._write_approved([], api_url, agent_id)

    def _write_approved(
        self, listed: list[tuple[str, str]], api_url: str | None, agent_id: str | None
    ) -> None:
        body = {
            "apiUrl": _plain(api_url or ""),
            "agentId": agent_id or "",
            "devices": [{"id": one, "name": shown} for one, shown in listed],
        }
        replace_text(self._runtime / APPROVED_FILE, json.dumps(body, ensure_ascii=False))

    def approved(self, api_url: str | None, agent_id: str | None) -> list[tuple[str, str]]:
        """The devices noted under this pairing; those of any other are never shown."""
        try:
            data = _loaded(self._runtime / APPROVED_FILE)
        except OSError, ValueError:
            return []
        if not api_url or not agent_id or not isinstance(data, dict):
            return []
        if (data.get("apiUrl"), data.get("agentId")) != (_plain(api_url), agent_id):
            return []
        items = data.get("devices")
        return [
            (item["id"], item["name"])
            for item in (items if isinstance(items, list) else ())
            if isinstance(item, dict)
            and isinstance(item.get("id"), str)
            and isinstance(item.get("name"), str)
        ]

    # ---- the request of the tray ----------------------------------------------------------------

    def ask_to_turn_on(self) -> None:
        replace_text(self._runtime / ASK_FILE, uuid.uuid4().hex)

    def take_ask(self) -> bool:
        """Whether the tray asked just now; an old request (the agent was off) is only removed."""
        path = self._runtime / ASK_FILE
        try:
            age = time.time() - path.stat().st_mtime
            path.unlink()
        except OSError:
            return False
        return math.fabs(age) <= ASK_FRESH_SECONDS
