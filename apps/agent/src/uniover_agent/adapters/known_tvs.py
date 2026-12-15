"""One record per TV this PC drove (`tvs.json`, next to `agent.toml`).

`agent.toml` names the TV driven now; this file keeps all of them, that one too (kind, last address,
identifier and MAC, never a secret), so a TV paired before is recognised and found again.
"""

import json
import os
import tempfile
import tomllib
from pathlib import Path

TV_FIELDS = ("tv_kind", "tv_host", "tv_id_hint", "tv_mac")
TvRecord = dict[str, str]


def known_tvs_path(config: Path) -> Path:
    return config.with_name("tvs.json")


def tv_key(record: TvRecord) -> str | None:
    """A TV's stable key: its identifier, else its MAC (an address alone is not a TV)."""
    raw = record.get("tv_id_hint") or record.get("tv_mac")
    return raw.strip().lower() if raw else None


def tv_ids(record: TvRecord) -> set[str]:
    """Every identifier of a TV (identifier and MAC): either one names it."""
    return {raw.strip().lower() for field in ("tv_id_hint", "tv_mac") if (raw := record.get(field))}


def current_tv(config: Path) -> TvRecord:
    """The `tv_*` slot of `agent.toml` (empty when absent or unreadable)."""
    try:
        values = tomllib.loads(config.read_text(encoding="utf-8"))
    except OSError, ValueError:  # ValueError: invalid TOML or not UTF-8
        return {}
    return {field: values[field] for field in TV_FIELDS if isinstance(values.get(field), str)}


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


def remember_tvs(config: Path, *records: TvRecord) -> None:
    """Adds or refreshes each record; one sharing an identifier or MAC with it is the same TV.

    Records without either are skipped. Two `tv-find` at once may each keep only its own TV.
    """
    known = load_known_tvs(config)
    for record in records:
        ids = tv_ids(record)
        if not ids:
            continue
        known = [item for item in known if not tv_ids(item) & ids]
        known.append({field: record[field] for field in TV_FIELDS if record.get(field)})
    path = known_tvs_path(config)
    path.parent.mkdir(parents=True, exist_ok=True)
    # A temporary file of its own: a leftover or another `tv-find` never blocks the write.
    handle, temporary = tempfile.mkstemp(prefix=path.name, suffix=".tmp", dir=path.parent)
    with os.fdopen(handle, "w", encoding="utf-8") as stream:
        stream.write(json.dumps({"tvs": known}, indent=2) + "\n")
    os.replace(temporary, path)
