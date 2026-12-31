"""Read-only Windows lookups of what an input would reach: the foreground program, the window under
a pixel and the physical monitor layout.

Only importable on Windows; `pc_windows.py` is the caller and keeps the names the others use.
"""

import sys

from uniover_agent.adapters.pc_input_refusal import INTEGRITY_HIGH
from uniover_agent.adapters.pc_readings import PER_MONITOR_AWARE_V2, read_physical_layout
from uniover_agent.core.pc.absolute import MonitorArea

if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes

    from uniover_agent.adapters.pc_window_probes import (
        ERROR_ACCESS_DENIED,
        PROCESS_QUERY_LIMITED_INFORMATION,
        process_integrity,
    )

    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _user32.GetForegroundWindow.restype = wintypes.HWND
    _user32.GetWindowThreadProcessId.argtypes = (wintypes.HWND, ctypes.POINTER(wintypes.DWORD))
    _kernel32.GetCurrentProcess.restype = wintypes.HANDLE
    _kernel32.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    _kernel32.OpenProcess.restype = wintypes.HANDLE
    _kernel32.CloseHandle.argtypes = (wintypes.HANDLE,)

    _kernel32.QueryFullProcessImageNameW.argtypes = (
        wintypes.HANDLE,
        wintypes.DWORD,
        wintypes.LPWSTR,
        ctypes.POINTER(wintypes.DWORD),
    )

    def foreground_image() -> str | None:
        """Caminho do executável da janela em primeiro plano (nunca o título dela); `None` se não
        há janela ou o processo não abre (uma janela de administrador)."""
        window = _user32.GetForegroundWindow()
        if not window:
            return None
        pid = wintypes.DWORD(0)
        _user32.GetWindowThreadProcessId(window, ctypes.byref(pid))
        if not pid.value:
            return None
        process = _kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid.value)
        if not process:
            return None
        try:
            buffer = ctypes.create_unicode_buffer(1024)
            length = wintypes.DWORD(len(buffer))
            if not _kernel32.QueryFullProcessImageNameW(process, 0, buffer, ctypes.byref(length)):
                return None
            return buffer.value or None
        finally:
            _kernel32.CloseHandle(process)

    _user32.SetThreadDpiAwarenessContext.argtypes = (ctypes.c_void_p,)
    _user32.SetThreadDpiAwarenessContext.restype = ctypes.c_void_p
    _user32.WindowFromPoint.argtypes = (wintypes.POINT,)
    _user32.WindowFromPoint.restype = wintypes.HWND
    _user32.GetAncestor.argtypes = (wintypes.HWND, wintypes.UINT)
    _user32.GetAncestor.restype = wintypes.HWND
    _GA_ROOT = 2

    def _set_thread_dpi_context(context: int) -> int:
        return int(_user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(context)) or 0)

    def read_layout() -> list[MonitorArea]:
        # A mesma enumeração da tela ao vivo (os números de `s.mon`), lida aqui na hora do envio.
        from uniover_agent.adapters.pc_screen_monitors import list_monitors  # noqa: PLC0415

        return read_physical_layout(_set_thread_dpi_context, list_monitors)

    def elevated_at(x: int, y: int) -> bool:
        """A janela sob o pixel físico `(x, y)` é de um processo com integridade acima da deste (o
        Windows descarta o clique nela de propósito, UIPI). Nunca lê o título nem o programa."""
        previous = _set_thread_dpi_context(PER_MONITOR_AWARE_V2)
        try:
            window = _user32.WindowFromPoint(wintypes.POINT(x, y))
            root = _user32.GetAncestor(window, _GA_ROOT) if window else None
        finally:
            if previous:
                _set_thread_dpi_context(previous)
        if not root:
            return False
        pid = wintypes.DWORD(0)
        _user32.GetWindowThreadProcessId(root, ctypes.byref(pid))
        if not pid.value:
            return False
        process = _kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid.value)
        if not process:
            target = INTEGRITY_HIGH if ctypes.get_last_error() == ERROR_ACCESS_DENIED else None
        else:
            try:
                target = process_integrity(process)
            finally:
                _kernel32.CloseHandle(process)
        own = process_integrity(_kernel32.GetCurrentProcess())
        return target is not None and own is not None and target > own
