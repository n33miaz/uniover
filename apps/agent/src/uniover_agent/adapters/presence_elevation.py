"""Roda o script do PowerShell do serviço de presença com elevação (UAC), sem janela.

`ShellExecuteExW` com o verbo `runas` mostra o pedido do UAC; o PowerShell sobe oculto e o processo
do usuário espera ele terminar. Recusar o UAC dá `ERROR_CANCELLED` (1223): nada rodou e nada mudou.
"""

import ctypes
import os
import subprocess
import sys
from ctypes import wintypes
from pathlib import Path
from typing import Any, Final

from uniover_agent.ports.presence import ElevationResult

_SEE_MASK_NOCLOSEPROCESS: Final = 0x00000040
_SEE_MASK_NOASYNC: Final = 0x00000100
_SW_HIDE: Final = 0
_ERROR_CANCELLED: Final = 1223
# O passo elevado baixa o Python e instala as dependências: pode levar minutos numa rede lenta.
_WAIT_MS: Final = 30 * 60 * 1000
_WAIT_TIMEOUT: Final = 0x00000102


class _ShellExecuteInfo(ctypes.Structure):
    _fields_ = (
        ("cbSize", wintypes.DWORD),
        ("fMask", wintypes.ULONG),
        ("hwnd", wintypes.HWND),
        ("lpVerb", wintypes.LPCWSTR),
        ("lpFile", wintypes.LPCWSTR),
        ("lpParameters", wintypes.LPCWSTR),
        ("lpDirectory", wintypes.LPCWSTR),
        ("nShow", ctypes.c_int),
        ("hInstApp", wintypes.HINSTANCE),
        ("lpIDList", ctypes.c_void_p),
        ("lpClass", wintypes.LPCWSTR),
        ("hkeyClass", wintypes.HKEY),
        ("dwHotKey", wintypes.DWORD),
        ("hIconOrMonitor", wintypes.HANDLE),
        ("hProcess", wintypes.HANDLE),
    )


def powershell_path() -> Path:
    """O PowerShell do próprio Windows, por caminho absoluto (nunca o do `PATH`)."""
    root = os.environ.get("SystemRoot") or r"C:\Windows"
    return Path(root) / "System32" / "WindowsPowerShell" / "v1.0" / "powershell.exe"


def build_parameters(script: Path, arguments: list[str]) -> str:
    """A linha de parâmetros do PowerShell: sem perfil, sem pergunta, oculto, só este script."""
    head = [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-WindowStyle",
        "Hidden",
        "-File",
        str(script),
    ]
    return subprocess.list2cmdline([*head, *arguments])


class ShellElevator:
    """Implementa `Elevator` no Windows."""

    def run(self, script: Path, arguments: list[str]) -> ElevationResult:
        if sys.platform != "win32":
            return ElevationResult("failed")
        shell = ctypes.WinDLL("shell32", use_last_error=True)
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        shell.ShellExecuteExW.argtypes = (ctypes.POINTER(_ShellExecuteInfo),)
        shell.ShellExecuteExW.restype = wintypes.BOOL
        kernel.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
        kernel.WaitForSingleObject.restype = wintypes.DWORD
        kernel.GetExitCodeProcess.argtypes = (wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD))
        kernel.GetExitCodeProcess.restype = wintypes.BOOL
        kernel.CloseHandle.argtypes = (wintypes.HANDLE,)

        info = _ShellExecuteInfo()
        info.cbSize = ctypes.sizeof(_ShellExecuteInfo)
        info.fMask = _SEE_MASK_NOCLOSEPROCESS | _SEE_MASK_NOASYNC
        info.lpVerb = "runas"
        info.lpFile = str(powershell_path())
        info.lpParameters = build_parameters(script, arguments)
        info.lpDirectory = str(script.parent)
        info.nShow = _SW_HIDE
        if not shell.ShellExecuteExW(ctypes.byref(info)):
            error = ctypes.get_last_error()
            if error == _ERROR_CANCELLED:
                return ElevationResult("cancelled")
            return ElevationResult("failed", error)
        if not info.hProcess:
            return ElevationResult("failed")
        try:
            return _wait(kernel, info.hProcess)
        finally:
            kernel.CloseHandle(info.hProcess)


def _wait(kernel: Any, process: int) -> ElevationResult:
    """Espera o passo elevado terminar e lê o código de saída dele."""
    if kernel.WaitForSingleObject(process, _WAIT_MS) == _WAIT_TIMEOUT:
        return ElevationResult("failed")
    code = wintypes.DWORD()
    if not kernel.GetExitCodeProcess(process, ctypes.byref(code)):
        return ElevationResult("failed")
    return ElevationResult("ok" if code.value == 0 else "failed", code.value)
