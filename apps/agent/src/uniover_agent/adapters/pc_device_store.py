"""As decisões sobre aparelhos num arquivo JSON da instalação (gravação atômica)."""

import json
import logging
import math
import time
from pathlib import Path
from typing import Final

from uniover_agent.adapters.current_pointer import replace_text
from uniover_agent.ports.pc_devices import ORIGIN_ASKED, ORIGIN_GRANT, DeviceRecord

_log = logging.getLogger(__name__)

VERSION: Final = 1
_STATES: Final = frozenset({"approved", "denied", "retired"})
# An antivirus may hold the file for an instant: a short wait before calling it unreadable.
_READ_DELAYS: Final = (0.02, 0.05, 0.1)


def _as_time(value: object) -> float | None:
    """O instante como float; None se não for número ou se for um inteiro que não cabe num float."""
    if not isinstance(value, int | float):
        return None
    try:
        return float(value)
    except OverflowError:
        return None


class JsonDeviceStore:
    """`runtime\\pc-devices.json`: chave resumida do aparelho, decisão, nome e instante. Um arquivo
    ilegível vale como vazio (o dono é perguntado de novo): nunca derruba o agente."""

    def __init__(self, path: Path) -> None:
        self._path = path
        self._seen = self._read_seen()
        self._intact = True

    def _read_seen(self) -> bool:
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
        except OSError, ValueError, RecursionError:
            return False
        return isinstance(data, dict) and data.get("apiSeen") is True

    def api_seen(self) -> bool:
        self._seen = self._seen or self._read_seen()
        return self._seen

    def mark_api_seen(self) -> None:
        """Grava que a API já listou a aprovação: o modo "API sem aprovação" não volta mais."""
        if self._seen:
            return
        # Só vale como visto DEPOIS de gravar: se a gravação falhar, tenta de novo na próxima vez.
        self._write(self.load(), seen=True)
        self._seen = True

    def intact(self) -> bool:
        return self._intact

    def _read(self) -> str:
        for delay in _READ_DELAYS:
            try:
                return self._path.read_text(encoding="utf-8")
            except PermissionError:
                time.sleep(delay)
        return self._path.read_text(encoding="utf-8")

    def load(self) -> dict[str, DeviceRecord]:
        self._intact = True
        try:
            data = json.loads(self._read())
        except FileNotFoundError:
            return {}
        except OSError, ValueError, RecursionError:
            _log.warning("arquivo dos aparelhos aprovados ilegível; recomeçando sem ele")
            self._intact = False
            return {}
        devices = data.get("devices") if isinstance(data, dict) else None
        records: dict[str, DeviceRecord] = {}
        # A decision that cannot be read may have been a refusal.
        self._intact = isinstance(devices, dict)
        for key, item in devices.items() if isinstance(devices, dict) else ():
            if (
                isinstance(key, str)
                and isinstance(item, dict)
                and item.get("state") in _STATES
                and isinstance(item.get("name"), str)
                and (at := _as_time(item.get("at"))) is not None
                # Uma recusa com instante infinito nunca venceria.
                and (item["state"] != "denied" or math.isfinite(at))
            ):
                # Only what says so came from the grant: a record of an earlier agent was asked.
                origin = ORIGIN_GRANT if item.get("origin") == ORIGIN_GRANT else ORIGIN_ASKED
                records[key] = DeviceRecord(item["state"], item["name"], at, origin)
            else:
                self._intact = False
        return records

    def save(self, records: dict[str, DeviceRecord]) -> None:
        self._write(records)

    def _write(self, records: dict[str, DeviceRecord], *, seen: bool | None = None) -> None:
        body = {
            "version": VERSION,
            "apiSeen": self._seen if seen is None else seen,
            "devices": {
                key: {"state": r.state, "name": r.name, "at": r.at}
                | ({} if r.origin == ORIGIN_ASKED else {"origin": r.origin})
                for key, r in records.items()
            },
        }
        replace_text(self._path, json.dumps(body, ensure_ascii=False, indent=1))
