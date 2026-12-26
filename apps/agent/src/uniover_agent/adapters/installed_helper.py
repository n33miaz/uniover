"""Is the installed lock screen helper older than this agent?

The service runs a protected copy of the code that the agent's update never renews (ADR 0036), so a
fix in it only arrives when the user installs it again. Both copies are read, nothing is changed.
"""

import hashlib
from pathlib import Path
from typing import Final

# What the service and the helper run, and the scripts that later run elevated from the same copy.
HELPER_CODE: Final = (
    "uniover_agent/adapters/file_guard_windows.py",
    "uniover_agent/adapters/secure_desktop_windows.py",
    "uniover_agent/adapters/secure_desktop_worker.py",
    "uniover_agent/adapters/windows_service.py",
    "uniover_agent/composition/secure_desktop.py",
    "uniover_agent/core/pc/prelogon.py",
    "uniover_agent/core/pc/secure_desktop.py",
    "uniover_agent/core/pc/unlock_gate.py",
)
HELPER_SCRIPTS: Final = ("install-desktop.ps1", "install-presence.ps1", "unlock-trust.ps1")
# In `runtime`, from the agent to the tray icon: the digest of the code still to be installed.
# Without the file, the helper is up to date or not installed.
HELPER_CHANGE_FILE: Final = "helper-change"
HELPER_MESSAGE: Final = (
    "O controle na tela de bloqueio ficou numa versão anterior à do agente, sem as correções "
    "novas. Para atualizar, rode de novo: uniover-agent secure-desktop install"
)


def _digest(code: Path, tools: Path) -> str:
    whole = hashlib.sha256()
    for path in (
        *(code / name for name in HELPER_CODE),
        *(tools / name for name in HELPER_SCRIPTS),
    ):
        whole.update(hashlib.sha256(path.read_bytes()).digest())
    return whole.hexdigest()


def newer_code(source: Path, app: Path) -> str | None:
    """The digest of the agent's code when the installed copy (`app`) has another; `None` when they
    are the same, nothing is installed or the agent's own files cannot be read."""
    try:
        if not app.is_dir():
            return None
        current = _digest(source / "src", source / "tools")
    except OSError:
        return None
    try:
        return None if _digest(app, app / "tools") == current else current
    except FileNotFoundError:  # a copy from before that file existed
        return current
    except OSError:
        return None
