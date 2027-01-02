"""One record per TV this PC drove (`tvs.json`, next to `agent.toml`).

`agent.toml` names the TV driven now; this file keeps all of them, that one too (kind, last address,
identifier, MAC and name, never a secret), so a TV paired before is recognised and found again. The
name (`tv_name`) is the id its folder and its keys in the vault go by, so it comes back with the TV.
"""

import json
import os
import tempfile
import tomllib
from pathlib import Path

from uniover_agent.core.tv.locator import normalize_id

TV_FIELDS = ("tv_kind", "tv_host", "tv_id_hint", "tv_mac", "tv_name")
# The name `Settings` gives the TV of a file that has none.
DEFAULT_TV_NAME = "tv"
TvRecord = dict[str, str]


def known_tvs_path(config: Path) -> Path:
    return config.with_name("tvs.json")


def tv_ids(record: TvRecord) -> set[str]:
    """Every identifier of a TV (identifier and MAC, in one form): either one names it."""
    found = (normalize_id(raw) for field in ("tv_id_hint", "tv_mac") if (raw := record.get(field)))
    return {value for value in found if value}


def _same_tv(first: TvRecord, second: TvRecord) -> bool:
    """Do both share an identifier or MAC? Never when each has a kind and the kinds differ."""
    kinds = {kind for record in (first, second) if (kind := record.get("tv_kind"))}
    return len(kinds) < 2 and bool(tv_ids(first) & tv_ids(second))  # noqa: PLR2004 - two kinds


def current_tv(config: Path) -> TvRecord:
    """The `tv_*` slot of `agent.toml` (empty when absent or unreadable)."""
    try:
        values = tomllib.loads(config.read_text(encoding="utf-8"))
    except OSError, ValueError:  # ValueError: invalid TOML or not UTF-8
        return {}
    found = {field: values[field] for field in TV_FIELDS if isinstance(values.get(field), str)}
    if "tv_host" in found:
        found.setdefault("tv_name", DEFAULT_TV_NAME)
    return found


def restart_slot(config: Path) -> dict[str, str | None]:
    """The TV `agent.toml` names, to go over the variables after the agent wrote it there.

    An identifier or MAC the file lacks is `None`: a variable's would be the previous TV's.
    """
    try:
        values = tomllib.loads(config.read_text(encoding="utf-8"))
    except OSError, ValueError:
        return {}
    if not isinstance(values.get("tv_host"), str):
        return {}
    slot: dict[str, str | None] = {
        key: values[key]
        for key in ("tv_kind", "tv_host", "tv_name")
        if isinstance(values.get(key), str)
    }
    for key in ("tv_id_hint", "tv_mac"):
        slot[key] = values[key] if isinstance(values.get(key), str) else None
    return slot


def load_known_tvs(config: Path) -> list[TvRecord]:
    try:
        items = json.loads(known_tvs_path(config).read_text(encoding="utf-8"))["tvs"]
    except OSError, ValueError, KeyError, TypeError:
        return []
    if not isinstance(items, list):
        return []
    return [
        {field: item[field] for field in TV_FIELDS if isinstance(item.get(field), str)}
        for item in items
        if isinstance(item, dict)
    ]


def parked_tvs(config: Path) -> list[TvRecord]:
    """The TVs this PC knows and is not driving now, each with a kind, an address and an id."""
    driven = current_tv(config)
    return [
        tv
        for tv in load_known_tvs(config)
        if tv.get("tv_kind") in {"android", "samsung", "roku"}
        and tv.get("tv_host")
        and tv_ids(tv)
        and not _same_tv(tv, driven)
    ]


def name_of(config: Path, chosen: TvRecord) -> str | None:
    """The name `chosen` had when this PC drove it; `None` when no record says it."""
    known = (current_tv(config), *reversed(load_known_tvs(config)))
    return next((tv["tv_name"] for tv in known if tv.get("tv_name") and _same_tv(tv, chosen)), None)


def remember_tvs(config: Path, *records: TvRecord) -> None:
    """Adds or refreshes each record; one that is the same TV (`_same_tv`) is replaced.

    Records without either are skipped. Two `tv-find` at once may each keep only its own TV.
    """
    known = load_known_tvs(config)
    for record in records:
        if not tv_ids(record):
            continue
        merged = {field: record[field] for field in TV_FIELDS if record.get(field)}
        # A partial refresh keeps what it lacks (identifiers, name), the most recent record's first.
        for item in reversed([item for item in known if _same_tv(item, record)]):
            for field in ("tv_id_hint", "tv_mac", "tv_name"):
                if item.get(field):
                    merged.setdefault(field, item[field])
        known = [item for item in known if not _same_tv(item, record)]
        known.append(merged)
    path = known_tvs_path(config)
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary = tempfile.mkstemp(prefix=path.name, suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as stream:
            stream.write(json.dumps({"tvs": known}, indent=2) + "\n")
        os.replace(temporary, path)
    except OSError:
        Path(temporary).unlink(missing_ok=True)
        raise
