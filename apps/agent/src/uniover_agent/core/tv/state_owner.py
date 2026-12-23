"""The MAC of the TV a saved state belongs to, kept inside the state itself."""

import json
from pathlib import Path
from typing import Any, Final

_MAC_FIELD: Final = "mac"


def recorded_mac(path: Path) -> str | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except OSError, ValueError:
        return None
    mac = data.get(_MAC_FIELD) if isinstance(data, dict) else None
    return mac if isinstance(mac, str) and mac else None


def with_mac(path: Path, data: dict[str, Any], mac: str | None) -> dict[str, Any]:
    """`data` with the MAC already recorded in `path`, or else `mac` when it is known."""
    owner = recorded_mac(path) or mac
    return {**data, _MAC_FIELD: owner} if owner else data
