"""Does the installed lock screen helper have other code than this agent, and is it older?

The service runs a protected copy of the code that the agent's update never renews (ADR 0036), so a
fix in it only arrives when the user installs it again. Both copies are read, nothing is changed.
The copy is older only when the versions of the two `pyproject.toml` prove it: the agent may have
gone back, and installing it again would then put older code over newer.
"""

import hashlib
import re
import tomllib
from dataclasses import dataclass
from pathlib import Path
from typing import Final

# What the service and the helper run, and the scripts that later run elevated from the same copy.
# Tests follow the calls from `run_service` and `run_helper`, and the imports of the listed modules,
# and fail when a module is missing.
HELPER_CODE: Final = (
    "uniover_agent/adapters/bitlocker.py",
    "uniover_agent/adapters/file_guard_windows.py",
    "uniover_agent/adapters/log_offload.py",
    "uniover_agent/adapters/log_rotation.py",
    "uniover_agent/adapters/pc_input_refusal.py",
    "uniover_agent/adapters/pc_inputs.py",
    "uniover_agent/adapters/pc_native_inputs.py",
    "uniover_agent/adapters/pc_window_probes.py",
    "uniover_agent/adapters/pc_window_targets.py",
    "uniover_agent/adapters/pc_windows.py",
    "uniover_agent/adapters/presence_elevation.py",
    "uniover_agent/adapters/process.py",
    "uniover_agent/adapters/secure_desktop_win32.py",
    "uniover_agent/adapters/secure_desktop_windows.py",
    "uniover_agent/adapters/secure_desktop_worker.py",
    "uniover_agent/adapters/session_notices_windows.py",
    "uniover_agent/adapters/windows_service.py",
    "uniover_agent/composition/secure_desktop.py",
    "uniover_agent/composition/system.py",
    "uniover_agent/core/pc/prelogon.py",
    "uniover_agent/core/pc/secure_desktop.py",
    "uniover_agent/core/pc/unlock_gate.py",
    "uniover_agent/ports/file_guard.py",
    "uniover_agent/ports/pc.py",
)
HELPER_SCRIPTS: Final = (
    *("install-desktop.ps1", "install-presence.ps1", "install-prelogon.ps1", "unlock-trust.ps1"),
)
# In `runtime`, from the agent to the tray icon: `HelperChange.note`. Without the
# file, the helper is up to date or not installed.
HELPER_CHANGE_FILE: Final = "helper-change"
HELPER_MESSAGE: Final = (
    "O controle na tela de bloqueio ficou numa versão anterior à do agente, sem as correções "
    "novas. Para atualizar, rode de novo: uniover-agent secure-desktop install"
)
HELPER_DIFFERENT_MESSAGE: Final = (
    "O controle na tela de bloqueio tem um código diferente do deste agente, e nada prova que "
    "seja anterior. Não o instale de novo por este aviso: um código mais novo poderia ser trocado "
    "por um mais antigo."
)
# Before the digest in the note of a copy not proven older. A bare digest means older, so a tray
# from before this prefix stays silent instead of telling to install.
_DIFFERENT: Final = "different:"
_NOTE: Final = re.compile(rf"({_DIFFERENT})?([0-9a-f]{{64}})")
_VERSION: Final = re.compile(r"([0-9]{1,9})\.([0-9]{1,9})\.([0-9]{1,9})")


@dataclass(frozen=True, slots=True)
class HelperChange:
    """The installed copy has other code: the digest of the agent's, and if the copy is older."""

    digest: str
    older: bool

    @property
    def note(self) -> str:
        return self.digest if self.older else _DIFFERENT + self.digest

    @property
    def message(self) -> str:
        return HELPER_MESSAGE if self.older else HELPER_DIFFERENT_MESSAGE

    @classmethod
    def from_note(cls, note: str) -> HelperChange | None:
        found = _NOTE.fullmatch(note)
        return None if found is None else cls(found[2], older=found[1] is None)


def _digest(code: Path, tools: Path) -> str:
    whole = hashlib.sha256()
    for path in (
        *(code / name for name in HELPER_CODE),
        *(tools / name for name in HELPER_SCRIPTS),
    ):
        whole.update(hashlib.sha256(path.read_bytes()).digest())
    return whole.hexdigest()


def _version(folder: Path) -> tuple[int, ...] | None:
    """The version in the `pyproject.toml` of a copy; `None` when it is missing or not `x.y.z`."""
    try:
        with (folder / "pyproject.toml").open("rb") as file:
            text = tomllib.load(file)["project"]["version"]
        found = _VERSION.fullmatch(text)
    except OSError, ValueError, KeyError, TypeError:
        return None
    return None if found is None else tuple(int(part) for part in found.groups())


def _is_older(source: Path, app: Path) -> bool:
    current, installed = _version(source), _version(app)
    return current is not None and installed is not None and installed < current


def helper_change(source: Path, app: Path) -> HelperChange | None:
    """What to tell when the installed copy (`app`) has other code than the agent (`source`); `None`
    when they are the same, nothing is installed or the files cannot be read."""
    try:
        if not app.is_dir():
            return None
        current = _digest(source / "src", source / "tools")
    except OSError:
        return None
    try:
        if _digest(app, app / "tools") == current:
            return None
    except FileNotFoundError:  # a copy from when that file did not exist
        pass
    except OSError:
        return None
    return HelperChange(current, older=_is_older(source, app))
