"""Enumeração dos monitores físicos para a tela ao vivo."""

import ctypes
import re
import sys
from ctypes import wintypes
from dataclasses import dataclass, replace

from uniover_agent.core.pc.absolute import MAX_MONITOR_ID

MONITORINFOF_PRIMARY = 1
# O teto de `monitors` em `pc.screen.mon.v1.schema.json`.
MAX_MONITORS = 16
# `CCHDEVICENAME`: o tamanho do nome do dispositivo em `MONITORINFOEXW`.
DEVICE_NAME_LENGTH = 32
DEVICE_NAME = re.compile(r"\\\\\.\\DISPLAY([1-9][0-9]*)", re.ASCII)


@dataclass(frozen=True)
class Monitor:
    """Um monitor no retângulo virtual do desktop; `left`/`top` podem ser negativos."""

    id: int
    left: int
    top: int
    width: int
    height: int
    primary: bool

    @property
    def area(self) -> tuple[int, int, int, int]:
        return self.left, self.top, self.left + self.width, self.top + self.height


class _MonitorInfoEx(ctypes.Structure):
    _fields_ = [
        ("size", wintypes.DWORD),
        ("monitor", wintypes.RECT),
        ("work", wintypes.RECT),
        ("flags", wintypes.DWORD),
        ("device", wintypes.WCHAR * DEVICE_NAME_LENGTH),
    ]


def _device_number(name: str) -> int | None:
    """O número de `\\\\.\\DISPLAYn`; `None` se o nome é outro ou o número não cabe no contrato."""
    match = DEVICE_NAME.fullmatch(name)
    number = int(match[1]) if match else None
    return number if number is not None and number <= MAX_MONITOR_ID else None


def _with_device_ids(monitors: list[Monitor], names: list[str]) -> list[Monitor]:
    """Troca os ids pela ordem pelos números do Windows, que não mudam quando outro monitor sai.

    Um nome sem número utilizável, ou repetido, deixa a leitura inteira pela ordem: misturar as
    duas numerações poderia dar o mesmo id a dois monitores.
    """
    numbers = [number for number in map(_device_number, names) if number is not None]
    if len(set(numbers)) != len(monitors):
        return monitors
    return [replace(monitor, id=number) for monitor, number in zip(monitors, numbers, strict=True)]


def list_monitors() -> list[Monitor]:
    """Monitores ativos, em pixels físicos, com o número que o Windows dá a cada um."""
    if sys.platform != "win32":
        raise OSError("A enumeração de monitores só existe no Windows.")
    user = ctypes.windll.user32
    user.GetMonitorInfoW.argtypes = (wintypes.HANDLE, ctypes.POINTER(_MonitorInfoEx))
    user.GetMonitorInfoW.restype = wintypes.BOOL
    found: list[Monitor] = []
    names: list[str] = []

    def visit(handle: int, _dc: int, _rect: int, _data: int) -> bool:
        info = _MonitorInfoEx()
        info.size = ctypes.sizeof(info)
        if user.GetMonitorInfoW(handle, ctypes.byref(info)):
            rect = info.monitor
            names.append(info.device)
            found.append(
                Monitor(
                    len(found),
                    rect.left,
                    rect.top,
                    rect.right - rect.left,
                    rect.bottom - rect.top,
                    bool(info.flags & MONITORINFOF_PRIMARY),
                )
            )
        return True

    callback_type = ctypes.WINFUNCTYPE(
        wintypes.BOOL, wintypes.HANDLE, wintypes.HDC, ctypes.POINTER(wintypes.RECT), wintypes.LPARAM
    )
    callback = callback_type(visit)
    user.EnumDisplayMonitors.argtypes = (
        wintypes.HDC,
        ctypes.POINTER(wintypes.RECT),
        callback_type,
        wintypes.LPARAM,
    )
    user.EnumDisplayMonitors.restype = wintypes.BOOL
    if not user.EnumDisplayMonitors(None, None, callback, 0):
        raise OSError("Falha ao enumerar os monitores.")
    return cap_monitors(_with_device_ids(found, names))


def cap_monitors(monitors: list[Monitor]) -> list[Monitor]:
    """No máximo `MAX_MONITORS` (o teto do contrato), com o principal sempre dentro.

    Os ids e a ordem da enumeração são mantidos.
    """
    if len(monitors) <= MAX_MONITORS:
        return monitors
    kept = {m.id for m in sorted(monitors, key=lambda m: not m.primary)[:MAX_MONITORS]}
    return [m for m in monitors if m.id in kept]
