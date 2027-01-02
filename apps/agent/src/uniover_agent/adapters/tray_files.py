"""The files from the phone in the tray: the item of the menu and its two notices.

The notices are each given once, also after the icon opens again: one when the files are on for the
whole account, with the date and the time, and one the first time each new device uses that
permission. What was told is kept in `pc-files-told.json`.
"""

import json
import logging
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Final

from uniover_agent.adapters.pc_files_grant import FilesGrant, FilesGrantFile
from uniover_agent.core.tray_model import FilesItem

_log = logging.getLogger(__name__)

TOLD_FILE: Final = "pc-files-told.json"


def on_message(at: float) -> str:
    when = datetime.fromtimestamp(at, UTC).astimezone()
    return (
        f"Os arquivos deste PC estão ativos nos celulares da sua conta desde {when:%d/%m/%Y} às "
        f'{when:%H:%M}. Para desligar, use "Arquivos pelo celular" neste ícone.'
    )


def device_message(name: str) -> str:
    return (
        f"{name} agora usa os arquivos deste PC, pela permissão da sua conta. Não foi você? "
        'Desligue em "Arquivos pelo celular", neste ícone.'
    )


class FilesTray:
    def __init__(self, base: Path) -> None:
        self._file = FilesGrantFile(base)
        self._path = base / "runtime" / TOLD_FILE
        self._told: dict[str, Any] | None = None

    def item(self) -> FilesItem | None:
        """`None` while the agent has not written the record: it may not know about it."""
        grant = self._file.read()
        if grant is None:
            return None
        if grant.state == "off":
            return FilesItem("on")
        since = f"{datetime.fromtimestamp(grant.at, UTC).astimezone():%d/%m/%Y}"
        return FilesItem("off", since if grant.state == "on" else "")

    def ask_to_turn_on(self) -> None:
        self._file.ask_to_turn_on()

    def tell(self, notify: Callable[[str], bool]) -> None:
        """One balloon at most for each reading; what was not delivered is tried again."""
        grant = self._file.read()
        if grant is None or grant.state != "on":
            return
        told = self._known()
        if told is None:
            return
        if told["on"] != grant.at:
            if notify(on_message(grant.at)):
                self._remember({**told, "on": grant.at})
            return
        self._tell_device(grant, told, notify)

    def _tell_device(
        self, grant: FilesGrant, told: dict[str, Any], notify: Callable[[str], bool]
    ) -> None:
        listed = self._file.approved(grant.api_url, grant.agent_id)
        for device, name in listed:
            if device not in told["devices"]:
                if notify(device_message(name)):
                    # Only the ones still listed can come back: the memory stays as small as it.
                    kept = [one for one, _ in listed if one in told["devices"]]
                    self._remember({"on": grant.at, "devices": [*kept, device]})
                return

    def _known(self) -> dict[str, Any] | None:
        """`None` when what was told cannot be read now: better late than twice."""
        if self._told is None:
            try:
                data = json.loads(self._path.read_text(encoding="utf-8"))
            except FileNotFoundError, ValueError:
                data = None
            except OSError:
                return None
            devices = data.get("devices") if isinstance(data, dict) else None
            self._told = {
                "on": data.get("on") if isinstance(data, dict) else None,
                "devices": devices if isinstance(devices, list) else [],
            }
        return self._told

    def _remember(self, told: dict[str, Any]) -> None:
        self._told = told
        try:
            self._path.write_text(json.dumps(told), encoding="utf-8")
        except OSError:
            _log.warning("não consegui lembrar do aviso dos arquivos")
