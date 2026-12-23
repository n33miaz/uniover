"""Where the agent keeps what it remembers about one TV: in that TV's own folder.

`folder` is always `config.tv_cert_dir(tv_name)`, the folder of its pairing, so an address that
changes or another TV on this PC never reaches these files. The TV Livre and light settings files
hold the only way back to what the TV had before, so they also carry the MAC of their TV: one
recorded for another MAC is set aside under that MAC, and comes back with it.

Earlier versions named the TV Livre file after the address and shared one light settings file among
all TVs. Each is adopted once, by a rename. Nothing here raises: a file that cannot be moved is
logged and the agent goes on.
"""

import json
import logging
import re
from collections.abc import Iterable
from pathlib import Path
from typing import Final

from uniover_agent.adapters.file_swap import replace_file
from uniover_agent.core.tv.state_owner import recorded_mac, with_mac

_log = logging.getLogger(__name__)

LIVRE_FILE: Final = "tv-livre.json"
LIGHT_FILE: Final = "light-settings.json"
MACS_FILE: Final = "tv-macs.json"
SHARED_LIGHT_FILE: Final = "tv-light-settings.json"
# The TV configured at the first start that found the shared file: only it may adopt that file.
SHARED_LIGHT_OWNER: Final = "tv-light-settings.owner"


def livre_state_path(base: Path, folder: Path, host: str, macs: Iterable[str]) -> Path:
    safe_host = re.sub(r"[^A-Za-z0-9.-]", "_", host)
    return _settle(folder / LIVRE_FILE, base / f"tv-livre-{safe_host}.json", _same_tv(folder, macs))


def light_state_path(base: Path, folder: Path, tv_name: str, macs: Iterable[str]) -> Path:
    shared = base / SHARED_LIGHT_FILE
    ours = claim_shared_light_file(base, tv_name)
    path = _settle(folder / LIGHT_FILE, shared if ours else None, _same_tv(folder, macs))
    if ours and not shared.exists():
        try:
            (base / SHARED_LIGHT_OWNER).unlink(missing_ok=True)
        except OSError as exc:
            _log.warning("não consegui apagar a marca dos ajustes leves (%s)", type(exc).__name__)
    return path


def has_shared_light_file(base: Path) -> bool:
    return (base / SHARED_LIGHT_FILE).exists()


def claim_shared_light_file(base: Path, tv_name: str) -> bool:
    """Does the shared file belong to this TV? The first one to ask, whatever its kind, gets it."""
    if not has_shared_light_file(base):
        return False
    owner = base / SHARED_LIGHT_OWNER
    try:
        return owner.read_text(encoding="utf-8") == tv_name
    except FileNotFoundError:
        _write(owner, tv_name)
        return True
    except OSError, ValueError:
        return False


def remember_same_tv(folder: Path, before: Iterable[str], now: Iterable[str]) -> None:
    """The agent confirmed that its TV also answers by another MAC (cable and Wi-Fi have one each):
    a state recorded for either is this TV's."""
    known = tuple(dict.fromkeys((*now, *before)))
    group = _same_tv(folder, known)
    if len(group) > 1 and set(group) != set(_read_macs(folder)):
        _write(folder / MACS_FILE, json.dumps(group))


def _same_tv(folder: Path, macs: Iterable[str]) -> tuple[str, ...]:
    known = tuple(macs)
    confirmed = _read_macs(folder)
    return tuple(dict.fromkeys((*known, *confirmed))) if set(known) & set(confirmed) else known


def _read_macs(folder: Path) -> tuple[str, ...]:
    try:
        data = json.loads((folder / MACS_FILE).read_text(encoding="utf-8"))
    except OSError, ValueError:
        return ()
    return tuple(mac for mac in data if isinstance(mac, str)) if isinstance(data, list) else ()


def _settle(path: Path, old: Path | None, macs: tuple[str, ...]) -> Path:
    path = _of_this_tv(path, macs)
    if old is not None and old.exists() and not path.exists() and _may_use(old, macs):
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            replace_file(old, path)
        except OSError as exc:
            _log.warning(
                "não consegui mover %s (%s); sigo com o arquivo antigo",
                old.name,
                type(exc).__name__,
            )
            path = old
    _record_mac(path, macs)
    return path


def _may_use(path: Path, macs: tuple[str, ...]) -> bool:
    """Only two known and different MACs tell two TVs apart."""
    mac = recorded_mac(path)
    return mac is None or not macs or mac in macs


def _aside(path: Path, mac: str) -> Path:
    return path.with_name(f"{path.stem}.{re.sub('[^0-9A-Za-z]', '', mac).lower()}.json")


def _of_this_tv(path: Path, macs: tuple[str, ...]) -> Path:
    if not _may_use(path, macs):
        kept = _aside(path, recorded_mac(path) or "")
        try:
            if kept.exists():
                raise FileExistsError(kept.name)
            replace_file(path, kept)
        except OSError as exc:
            _log.warning("não consegui separar %s, de outra TV (%s)", path.name, type(exc).__name__)
            return _aside(path, macs[0])
    if not path.exists():
        for kept in (_aside(path, mac) for mac in macs):
            if not kept.exists():
                continue
            try:
                replace_file(kept, path)
            except OSError as exc:
                _log.warning("não consegui mover %s (%s)", kept.name, type(exc).__name__)
                return kept
            break
    return path


def _record_mac(path: Path, macs: tuple[str, ...]) -> None:
    if not macs or recorded_mac(path) is not None:
        return
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except OSError, ValueError:
        return
    if isinstance(data, dict):
        _write(path, json.dumps(with_mac(path, data, macs[0]), ensure_ascii=False))


def _write(path: Path, text: str) -> None:
    temporary = path.with_name(path.name + ".tmp")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary.write_text(text, encoding="utf-8")
        replace_file(temporary, path)
    except OSError as exc:
        _log.warning("não consegui gravar %s (%s)", path.name, type(exc).__name__)
