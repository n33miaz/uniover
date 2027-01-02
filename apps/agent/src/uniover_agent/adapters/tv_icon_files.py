"""The icons a TV sent, kept on disk by TV brand and app id, next to the ones read from APKs."""

import hashlib
import logging
from pathlib import Path
from typing import Final

from uniover_agent.adapters.file_swap import replace_file
from uniover_agent.ports import AppIcon

_log = logging.getLogger(__name__)

# Of each brand. An icon has at most 32 KB, so this is under 10 MB.
MAX_ICON_FILES: Final = 300


class TvIconFiles:
    def __init__(self, directory: Path, brand: str) -> None:
        self._dir = directory
        # No Android package has a name like this, so the cleaning of that cache never takes it.
        self._prefix = f"tv-{brand}-"

    def _path(self, app_id: str) -> Path:
        # The id comes from the TV: as a digest it cannot leave the folder.
        digest = hashlib.sha256(app_id.encode("utf-8", "surrogatepass")).hexdigest()
        return self._dir / f"{self._prefix}{digest[:32]}.icon"

    def load(self, app_id: str) -> bytes | None:
        try:
            return self._path(app_id).read_bytes()
        except FileNotFoundError:
            return None
        except OSError as exc:
            _log.warning("ícone guardado ilegível (%s)", type(exc).__name__)
            return None

    def store(self, app_id: str, icon: AppIcon) -> None:
        target = self._path(app_id)
        temporary = target.with_suffix(".tmp")
        try:
            self._dir.mkdir(parents=True, exist_ok=True)
            temporary.write_bytes(icon.data)
            replace_file(temporary, target)
            kept = sorted(
                self._dir.glob(f"{self._prefix}*"), key=lambda path: path.stat().st_mtime_ns
            )
            for old in kept[:-MAX_ICON_FILES]:
                old.unlink(missing_ok=True)
        except OSError as exc:
            # The icon is still shown; without the file it is only asked again after a restart.
            _log.warning("não foi possível guardar o ícone (%s)", type(exc).__name__)
