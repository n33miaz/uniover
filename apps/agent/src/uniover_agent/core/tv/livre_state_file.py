"""The on-disk state of the free TV: what must survive an agent crash."""

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

from uniover_agent.core.tv.state_owner import with_mac


class LivreStateFile:
    """O que precisa sobreviver a uma queda do agente: o original e o que foi desativado."""

    def __init__(
        self, path: Path | Callable[[], Path], tv_mac: Callable[[], str | None] = lambda: None
    ) -> None:
        # A callable is resolved at the first use: only then is this run the one that owns the file.
        self._where = path
        self._tv_mac = tv_mac

    @property
    def _path(self) -> Path:
        if not isinstance(self._where, Path):
            self._where = self._where()
        return self._where

    def load(self) -> dict[str, Any]:
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
        except OSError, ValueError:
            return {}
        return data if isinstance(data, dict) else {}

    def save(self, data: dict[str, Any]) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self._path.with_suffix(".tmp")
        data = with_mac(self._path, data, self._tv_mac())
        temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        temporary.replace(self._path)

    def delete(self) -> None:
        self._path.unlink(missing_ok=True)
