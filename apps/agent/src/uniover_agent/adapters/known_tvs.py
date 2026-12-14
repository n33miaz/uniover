"""One record per TV this PC drove (`tvs.json`, next to `agent.toml`).

`agent.toml` names only the TV the agent drives now; this file keeps the others (kind, last
address, identifier and MAC, never a secret) so a TV paired before is recognised and found again.
"""

import json
import os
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


def current_tv(config: Path) -> TvRecord:
    """The `tv_*` slot of `agent.toml` (empty when absent or unreadable)."""
    try:
        values = tomllib.loads(config.read_text(encoding="utf-8"))
    except OSError, tomllib.TOMLDecodeError:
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
    """Adds or refreshes each record (by `tv_key`); records without one are skipped."""
    known = load_known_tvs(config)
    for record in records:
        key = tv_key(record)
        if key is None:
            continue
        known = [item for item in known if tv_key(item) != key]
        known.append({field: record[field] for field in TV_FIELDS if record.get(field)})
    path = known_tvs_path(config)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps({"tvs": known}, indent=2) + "\n", encoding="utf-8")
    os.replace(temporary, path)
