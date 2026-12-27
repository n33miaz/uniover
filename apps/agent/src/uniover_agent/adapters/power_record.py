"""Power values the PC had before the agent changed them, kept for the uninstaller."""

import contextlib
import json
import re
import subprocess
from pathlib import Path

from uniover_agent.adapters.process import run_hidden


def _power_now(powercfg: str, setting: str) -> tuple[str, int] | None:
    """O plano ativo e os segundos de agora, na tomada; `None` se o `powercfg` não contar."""
    name = "STANDBYIDLE" if setting.startswith("standby") else "HIBERNATEIDLE"
    try:
        result = run_hidden(
            [powercfg, "/qh", "SCHEME_CURRENT", "SUB_SLEEP", name], capture_output=True, timeout=20
        )
    except OSError, subprocess.TimeoutExpired:
        return None
    text = (result.stdout or b"").decode("ascii", "ignore")
    plan = re.search(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}", text)
    values = re.findall(r"0x[0-9a-fA-F]{8}", text)
    if result.returncode != 0 or plan is None or not values[1:]:
        return None
    return plan.group(), int(values[-2], 16)


def _save_power(anchor: Path, setting: str, scheme: str, seconds: int) -> None:
    """Guarda o valor de antes para o desinstalador devolver (o mesmo arquivo do instalador)."""
    record = _power_record(anchor)
    record[setting] = {"scheme": scheme, "seconds": seconds}
    _write_power_record(anchor, record)


def save_lid_power(anchor: Path, scheme: str, side: str, before: int, new: int) -> None:
    """Guarda a tampa de antes da primeira troca pedida pelo app, para o desinstalador devolver.

    Se o valor de agora não é o último que o UniOver pôs, a pessoa mudou no Windows: é ele que
    passa a ser devolvido.
    """
    record = _power_record(anchor)
    saved = record.get("lid")
    lid = saved if isinstance(saved, dict) else {}
    key = f"{scheme}/{side}"
    old = lid.get(key)
    if isinstance(old, dict) and old.get("set") == before:
        before = old.get("before", before)
    if before != new:
        lid[key] = {"before": before, "set": new}
    elif lid.pop(key, None) is None:
        return
    record["lid"] = lid
    _write_power_record(anchor, record)


def _power_record(anchor: Path) -> dict[str, object]:
    try:
        record = json.loads((anchor / "power-previous.json").read_text(encoding="utf-8-sig"))
    except OSError, ValueError:
        record = None
    return record if isinstance(record, dict) else {"adapters": {}}


def _write_power_record(anchor: Path, record: dict[str, object]) -> None:
    with contextlib.suppress(OSError):
        (anchor / "power-previous.json").write_text(json.dumps(record), encoding="utf-8")
