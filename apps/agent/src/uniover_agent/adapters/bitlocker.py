"""Which BitLocker secret, if any, the OS volume asks for before Windows starts.

Only the status summary is read: it names the methods, never a key, a password or a protector ID.
"""

import logging
import os
import subprocess
import threading
import time
from pathlib import Path
from typing import Final, Literal, cast, get_args

type StartupProtector = Literal["none", "pin", "password", "usb", "unknown"]

_log = logging.getLogger("uniover_agent")

POLL_SECONDS: Final = 300.0
_SERVICE_KEY = r"SYSTEM\CurrentControlSet\Services\UniOverDesktop"
_VALUE = "StartupProtector"
_TYPES: dict[str, StartupProtector] = {
    "tpm and pin": "pin",
    "tpm e pin": "pin",
    # The PIN is what the person types; the screen of the PC asks for the USB key too.
    "tpm and pin and startup key": "pin",
    "tpm e pin e chave de inicialização": "pin",
    "password": "password",
    "senha": "password",
    "external key": "usb",
    "chave externa": "usb",
    "tpm and startup key": "usb",
    "tpm e chave de inicialização": "usb",
}


def classify(summary: str) -> StartupProtector:
    """The startup method in the text of `manage-bde -status`, in English or Portuguese."""
    active = False
    protectors: set[str] = set()
    listing = False
    for line in summary.casefold().splitlines():
        label, _, value = line.strip().partition(":")
        if label in {"protection status", "status de proteção"}:
            state = value.strip().split(" (", 1)[0]
            if state in {"protection off", "proteção desativada"}:
                return "none"
            active = state in {"protection on", "proteção ativada"}
        elif label in {"key protectors", "protetores de chave"}:
            listing = True
        elif listing and line.strip():
            protectors.add(line.strip())
    if not active:
        return "unknown"
    if "tpm" in protectors:
        return "none"
    startup = protectors - {"numerical password", "senha numérica"}
    methods = {_TYPES.get(protector, "unknown") for protector in startup}
    # Different methods on one volume cannot be described by one notice.
    return methods.pop() if len(methods) == 1 else "unknown"


def detect() -> StartupProtector:
    if os.name != "nt":
        return "unknown"
    root = Path(os.environ["SystemRoot"])
    try:
        result = subprocess.run(  # noqa: S603 - fixed system executable, status only
            [root / "System32" / "manage-bde.exe", "-status", root.drive],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW,
            timeout=10,
            check=False,
        )
    except OSError, subprocess.TimeoutExpired:
        return "unknown"
    if result.returncode == 0:
        for encoding in ("utf-8-sig", "oem", "mbcs", "utf-16le"):
            value = classify(result.stdout.decode(encoding, errors="replace"))
            if value != "unknown":
                return value
    return "unknown"


def monitor(stop: threading.Event, interval: float = POLL_SECONDS) -> None:
    """In the service: leaves the method, with its time, where the agent of the user reads it."""
    if os.name != "nt":
        return
    import winreg  # noqa: PLC0415

    known: StartupProtector | None = None
    while not stop.is_set():
        value = detect()
        if value != known:
            _log.info("BitLocker startup method: %s", value)
            known = value
        try:
            with winreg.OpenKey(
                winreg.HKEY_LOCAL_MACHINE, _SERVICE_KEY, 0, winreg.KEY_SET_VALUE
            ) as key:
                winreg.SetValueEx(key, _VALUE, 0, winreg.REG_SZ, f"{int(time.time())} {value}")
        except OSError:
            pass
        stop.wait(interval)


def reported() -> StartupProtector:
    """What the service last found; `unknown` without the service or once it stopped reporting."""
    if os.name != "nt":
        return "unknown"
    import winreg  # noqa: PLC0415

    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, _SERVICE_KEY) as key:
            raw, kind = winreg.QueryValueEx(key, _VALUE)
        if kind == winreg.REG_SZ and isinstance(raw, str):
            timestamp, _, value = raw.partition(" ")
            fresh = 0 <= time.time() - int(timestamp) < 2 * POLL_SECONDS
            if fresh and value in get_args(StartupProtector.__value__):
                return cast("StartupProtector", value)
    except OSError, ValueError:
        pass
    return "unknown"
