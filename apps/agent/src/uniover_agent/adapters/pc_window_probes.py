"""Sondagens só de leitura do Windows: o desktop de entrada e o nível de integridade dos processos.

Dizem por que o Windows recusaria a entrada (tela de bloqueio ou janela de administrador), sem
ler título nem nome de programa. Quem classifica e usa o resultado é `pc_windows.py`.
"""

import sys

from uniover_agent.adapters.pc_input_refusal import INTEGRITY_HIGH

if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes

    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)
    _user32.OpenInputDesktop.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    _user32.OpenInputDesktop.restype = wintypes.HANDLE
    _user32.CloseDesktop.argtypes = (wintypes.HANDLE,)
    _user32.GetUserObjectInformationW.argtypes = (
        wintypes.HANDLE,
        ctypes.c_int,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
    )
    _user32.GetForegroundWindow.restype = wintypes.HWND
    _user32.GetWindowThreadProcessId.argtypes = (wintypes.HWND, ctypes.POINTER(wintypes.DWORD))
    _kernel32.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    _kernel32.OpenProcess.restype = wintypes.HANDLE
    _kernel32.CloseHandle.argtypes = (wintypes.HANDLE,)
    _advapi32.OpenProcessToken.argtypes = (
        wintypes.HANDLE,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.HANDLE),
    )
    _advapi32.GetTokenInformation.argtypes = (
        wintypes.HANDLE,
        ctypes.c_int,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
    )
    _advapi32.GetSidSubAuthorityCount.argtypes = (ctypes.c_void_p,)
    _advapi32.GetSidSubAuthorityCount.restype = ctypes.POINTER(ctypes.c_ubyte)
    _advapi32.GetSidSubAuthority.argtypes = (ctypes.c_void_p, wintypes.DWORD)
    _advapi32.GetSidSubAuthority.restype = ctypes.POINTER(wintypes.DWORD)

    _UOI_NAME = 2
    _DESKTOP_SWITCHDESKTOP = 0x0100
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    _TOKEN_QUERY = 0x0008
    _TOKEN_INTEGRITY_LEVEL = 25
    ERROR_ACCESS_DENIED = 5

    def input_desktop_name() -> str | None:
        """Nome do desktop que recebe a entrada agora; `None` se não dá nem para abri-lo."""
        desktop = _user32.OpenInputDesktop(0, False, _DESKTOP_SWITCHDESKTOP)
        if not desktop:
            return None
        try:
            needed = wintypes.DWORD(0)
            buffer = ctypes.create_unicode_buffer(256)
            ok = _user32.GetUserObjectInformationW(
                desktop, _UOI_NAME, buffer, ctypes.sizeof(buffer), ctypes.byref(needed)
            )
            return buffer.value if ok else ""
        finally:
            _user32.CloseDesktop(desktop)

    def _token_integrity(token: wintypes.HANDLE) -> int | None:
        size = wintypes.DWORD(0)
        _advapi32.GetTokenInformation(token, _TOKEN_INTEGRITY_LEVEL, None, 0, ctypes.byref(size))
        if not size.value:
            return None
        buffer = ctypes.create_string_buffer(size.value)
        if not _advapi32.GetTokenInformation(
            token, _TOKEN_INTEGRITY_LEVEL, buffer, size, ctypes.byref(size)
        ):
            return None
        # TOKEN_MANDATORY_LABEL começa com o ponteiro do SID; o último subautoridade é o nível.
        sid = ctypes.c_void_p.from_buffer(buffer).value
        if not sid:
            return None
        count = _advapi32.GetSidSubAuthorityCount(sid).contents.value
        return int(_advapi32.GetSidSubAuthority(sid, count - 1).contents.value)

    def process_integrity(process: wintypes.HANDLE) -> int | None:
        token = wintypes.HANDLE()
        if not _advapi32.OpenProcessToken(process, _TOKEN_QUERY, ctypes.byref(token)):
            # Um processo comum não abre o token de outro de nível mais alto: negado vale "alto".
            return INTEGRITY_HIGH if ctypes.get_last_error() == ERROR_ACCESS_DENIED else None
        try:
            return _token_integrity(token)
        finally:
            _kernel32.CloseHandle(token)

    def foreground_integrity() -> int | None:
        """Integridade do processo da janela em primeiro plano (nunca lê o título dela)."""
        window = _user32.GetForegroundWindow()
        if not window:
            return None
        pid = wintypes.DWORD(0)
        _user32.GetWindowThreadProcessId(window, ctypes.byref(pid))
        if not pid.value:
            return None
        process = _kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid.value)
        if not process:
            return INTEGRITY_HIGH if ctypes.get_last_error() == ERROR_ACCESS_DENIED else None
        try:
            return process_integrity(process)
        finally:
            _kernel32.CloseHandle(process)

else:

    def input_desktop_name() -> str | None:
        return None
