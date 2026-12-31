"""Win32 declarations of the secure desktop bridge: DLLs, structures and signatures."""

import ctypes
import sys
from ctypes import wintypes
from typing import Any, Final

if sys.platform == "win32":
    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
    _advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)
    _wtsapi32 = ctypes.WinDLL("wtsapi32", use_last_error=True)

    HANDLE = wintypes.HANDLE
    DWORD = wintypes.DWORD
    BOOL = wintypes.BOOL
    INVALID_HANDLE: Final = HANDLE(-1).value

    class _SecurityAttributes(ctypes.Structure):
        _fields_ = (
            ("nLength", DWORD),
            ("lpSecurityDescriptor", ctypes.c_void_p),
            ("bInheritHandle", BOOL),
        )

    class _SessionInfo(ctypes.Structure):
        _fields_ = (("SessionId", DWORD), ("Name", wintypes.LPWSTR), ("State", ctypes.c_int))

    class _StartupInfo(ctypes.Structure):
        _fields_ = (
            ("cb", DWORD),
            ("lpReserved", wintypes.LPWSTR),
            ("lpDesktop", wintypes.LPWSTR),
            ("lpTitle", wintypes.LPWSTR),
            *((field, DWORD) for field in ("dwX", "dwY", "dwXSize", "dwYSize", "dwXCountChars")),
            *((field, DWORD) for field in ("dwYCountChars", "dwFillAttribute", "dwFlags")),
            ("wShowWindow", wintypes.WORD),
            ("cbReserved2", wintypes.WORD),
            ("lpReserved2", ctypes.c_void_p),
            ("hStdInput", HANDLE),
            ("hStdOutput", HANDLE),
            ("hStdError", HANDLE),
        )

    class _ProcessInformation(ctypes.Structure):
        _fields_ = (
            ("hProcess", HANDLE),
            ("hThread", HANDLE),
            ("dwProcessId", DWORD),
            ("dwThreadId", DWORD),
        )

    class _BasicLimit(ctypes.Structure):
        _fields_ = (
            ("PerProcessUserTimeLimit", ctypes.c_int64),
            ("PerJobUserTimeLimit", ctypes.c_int64),
            ("LimitFlags", DWORD),
            ("MinimumWorkingSetSize", ctypes.c_size_t),
            ("MaximumWorkingSetSize", ctypes.c_size_t),
            ("ActiveProcessLimit", DWORD),
            ("Affinity", ctypes.c_size_t),
            ("PriorityClass", DWORD),
            ("SchedulingClass", DWORD),
        )

    class _ExtendedLimit(ctypes.Structure):
        # IO_COUNTERS (6 x 64 bits) e os quatro tamanhos de memória: nada aqui os usa.
        _rest = ctypes.c_uint64 * 6, ctypes.c_size_t * 4
        _fields_ = (("BasicLimitInformation", _BasicLimit), ("Io", _rest[0]), ("Memory", _rest[1]))

    class _BitmapHeader(ctypes.Structure):
        _fields_ = (
            ("biSize", DWORD),
            ("biWidth", wintypes.LONG),
            ("biHeight", wintypes.LONG),
            ("biPlanes", wintypes.WORD),
            ("biBitCount", wintypes.WORD),
            *((field, DWORD) for field in ("biCompression", "biSizeImage")),
            *((field, wintypes.LONG) for field in ("biXPelsPerMeter", "biYPelsPerMeter")),
            *((field, DWORD) for field in ("biClrUsed", "biClrImportant")),
        )

    class _Luid(ctypes.Structure):
        _fields_ = (("LowPart", DWORD), ("HighPart", wintypes.LONG))

    class _LuidAttributes(ctypes.Structure):
        _fields_ = (("Luid", _Luid), ("Attributes", DWORD))

    _RW = (HANDLE, ctypes.c_void_p, DWORD, ctypes.POINTER(DWORD), ctypes.c_void_p)
    _V, _W = ctypes.c_void_p, wintypes.LPCWSTR
    _INT = ctypes.c_int
    _sigs: list[tuple[Any, tuple[Any, ...], Any]] = [
        (_kernel32.WTSGetActiveConsoleSessionId, (), DWORD),
        (_kernel32.ProcessIdToSessionId, (DWORD, ctypes.POINTER(DWORD)), BOOL),
        (_kernel32.GetCurrentProcess, (), HANDLE),
        (_kernel32.WaitForSingleObject, (HANDLE, DWORD), DWORD),
        (_kernel32.TerminateProcess, (HANDLE, wintypes.UINT), BOOL),
        (_kernel32.ResumeThread, (HANDLE,), DWORD),
        (_kernel32.CreateJobObjectW, (ctypes.c_void_p, wintypes.LPCWSTR), HANDLE),
        (_kernel32.SetInformationJobObject, (HANDLE, ctypes.c_int, ctypes.c_void_p, DWORD), BOOL),
        (_kernel32.AssignProcessToJobObject, (HANDLE, HANDLE), BOOL),
        (_wtsapi32.WTSQueryUserToken, (wintypes.ULONG, ctypes.POINTER(HANDLE)), BOOL),
        (_wtsapi32.WTSEnumerateSessionsW, (HANDLE, DWORD, DWORD, _V, _V), BOOL),
        (_wtsapi32.WTSQuerySessionInformationW, (HANDLE, DWORD, _INT, _V, _V), BOOL),
        (_wtsapi32.WTSFreeMemory, (_V,), None),
        (
            _advapi32.DuplicateTokenEx,
            (HANDLE, DWORD, ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.POINTER(HANDLE)),
            BOOL,
        ),
        (_advapi32.SetTokenInformation, (HANDLE, ctypes.c_int, ctypes.c_void_p, DWORD), BOOL),
        (_advapi32.LookupPrivilegeValueW, (_W, _W, _V), BOOL),
        (_advapi32.AdjustTokenPrivileges, (HANDLE, BOOL, _V, DWORD, _V, _V), BOOL),
        (
            _advapi32.CreateProcessAsUserW,
            (HANDLE, _W, wintypes.LPWSTR, _V, _V, BOOL, DWORD, _V, _W, _V, _V),
            BOOL,
        ),
        (_kernel32.CloseHandle, (HANDLE,), BOOL),
        (_kernel32.OpenProcess, (DWORD, BOOL, DWORD), HANDLE),
        (_kernel32.LocalFree, (ctypes.c_void_p,), ctypes.c_void_p),
        (
            _kernel32.CreateNamedPipeW,
            (wintypes.LPCWSTR, DWORD, DWORD, DWORD, DWORD, DWORD, DWORD, ctypes.c_void_p),
            HANDLE,
        ),
        (_kernel32.ConnectNamedPipe, (HANDLE, ctypes.c_void_p), BOOL),
        (_kernel32.GetNamedPipeClientProcessId, (HANDLE, ctypes.POINTER(DWORD)), BOOL),
        (_kernel32.GetNamedPipeClientSessionId, (HANDLE, ctypes.POINTER(DWORD)), BOOL),
        (_kernel32.PeekNamedPipe, (HANDLE, _V, DWORD, _V, _V, _V), BOOL),
        (_kernel32.ReadFile, _RW, BOOL),
        (_kernel32.WriteFile, _RW, BOOL),
        (_advapi32.OpenProcessToken, (HANDLE, DWORD, ctypes.POINTER(HANDLE)), BOOL),
        (
            _advapi32.GetTokenInformation,
            (HANDLE, ctypes.c_int, ctypes.c_void_p, DWORD, ctypes.POINTER(DWORD)),
            BOOL,
        ),
        (
            _advapi32.ConvertSidToStringSidW,
            (ctypes.c_void_p, ctypes.POINTER(wintypes.LPWSTR)),
            BOOL,
        ),
        (
            _advapi32.ConvertStringSecurityDescriptorToSecurityDescriptorW,
            (wintypes.LPCWSTR, DWORD, ctypes.POINTER(ctypes.c_void_p), ctypes.c_void_p),
            BOOL,
        ),
        (_kernel32.GetCurrentProcessId, (), DWORD),
        (_kernel32.CreateFileW, (_W, DWORD, DWORD, _V, DWORD, DWORD, HANDLE), HANDLE),
        (_kernel32.WaitNamedPipeW, (_W, DWORD), BOOL),
        (_kernel32.CancelIoEx, (HANDLE, _V), BOOL),
        (_kernel32.GetNamedPipeServerSessionId, (HANDLE, ctypes.POINTER(DWORD)), BOOL),
        (
            _advapi32.GetSecurityInfo,
            (HANDLE, ctypes.c_int, DWORD, ctypes.POINTER(_V), _V, _V, _V, ctypes.POINTER(_V)),
            DWORD,
        ),
        (_user32.OpenInputDesktop, (DWORD, BOOL, DWORD), HANDLE),
        (_user32.SetThreadDesktop, (HANDLE,), BOOL),
        (_user32.CloseDesktop, (HANDLE,), BOOL),
        (
            _user32.GetUserObjectInformationW,
            (HANDLE, ctypes.c_int, _V, DWORD, ctypes.POINTER(DWORD)),
            BOOL,
        ),
        (_gdi32.CreateDCW, (_W, _W, _W, _V), HANDLE),
        (_gdi32.CreateCompatibleDC, (HANDLE,), HANDLE),
        (_gdi32.CreateCompatibleBitmap, (HANDLE, _INT, _INT), HANDLE),
        (_gdi32.SelectObject, (HANDLE, HANDLE), HANDLE),
        (_gdi32.PatBlt, (HANDLE, _INT, _INT, _INT, _INT, DWORD), BOOL),
        (_gdi32.BitBlt, (HANDLE, *[_INT] * 4, HANDLE, _INT, _INT, DWORD), BOOL),
        (
            _gdi32.GetDIBits,
            (HANDLE, HANDLE, DWORD, DWORD, _V, ctypes.POINTER(_BitmapHeader), DWORD),
            _INT,
        ),
        (_gdi32.DeleteObject, (HANDLE,), BOOL),
        (_gdi32.DeleteDC, (HANDLE,), BOOL),
    ]
    for _fn, _args, _res in _sigs:
        _fn.argtypes, _fn.restype = _args, _res
