r"""Win32 da ponte do desktop seguro (ADR 0033), por `ctypes`: o lado do serviço e do ajudante.

- serviço (LocalSystem): acha a sessão do console e o usuário dela, lança o ajudante nessa sessão
  com uma cópia do próprio token (só a sessão muda) no desktop `winsta0\winlogon`, preso a um job
  que o mata se o serviço cair;
- ajudante: uma thread dedicada segue o desktop de entrada (`OpenInputDesktop` +
  `SetThreadDesktop`) e ali envia a entrada e captura a tela; o pipe aceita só o usuário da sessão.

Nada aqui abre porta de rede, janela ou console. O módulo importa fora do Windows (os testes usam
as partes puras); as chamadas ao sistema só existem no Windows.
"""

import contextlib
import ctypes
import logging
import os
import secrets
import sys
import threading
from collections.abc import Callable, Sequence
from concurrent.futures import Future
from ctypes import wintypes
from dataclasses import dataclass
from pathlib import Path
from queue import Queue
from typing import Any, Final

from uniover_agent.core.pc.secure_desktop import (
    SECRET_BYTES,
    USER_DESKTOP,
    CaptureRequest,
    DesktopTracker,
    InputEvent,
    UserDesktopError,
)

_log = logging.getLogger(__name__)

SERVICE_NAME: Final = "UniOverDesktop"
PIPE_PREFIX: Final = r"\\.\pipe\UniOverDesktop-"
SYSTEM_SID: Final = "S-1-5-18"
LOG_DIR: Final = "logs"
SERVICE_LOG: Final = "desktop.log"
HELPER_LOG: Final = "desktop-helper.log"
# Direitos do usuário no pipe: ler, escrever dados, ler atributos e a ACL, esperar. Sem
# `FILE_APPEND_DATA` (= criar outra instância do pipe) nem trocar atributos.
PIPE_CLIENT_RIGHTS: Final = 0x0012008B
PIPE_CLIENT_ACCESS: Final = 0x80000000 | 0x2  # GENERIC_READ | FILE_WRITE_DATA
PIPE_INSTANCES: Final = 4
# Instâncias do pipe: sem teto no Windows; o ajudante atende no máximo `PIPE_INSTANCES`.
PIPE_UNLIMITED: Final = 255
INTEGRITY_MEDIUM: Final = 0x2000


def data_dir() -> Path:
    root = os.environ.get("ProgramData") or r"C:\ProgramData"
    return Path(root) / "UniOver" / "desktop"


def pipe_name(session: int) -> str:
    return f"{PIPE_PREFIX}{int(session)}"


def secret_path(session: int, folder: Path | None = None) -> Path:
    return (folder or data_dir()) / f"session-{int(session)}.key"


def _is_sid(text: str) -> bool:
    parts = text.split("-")
    return len(parts) >= 3 and parts[0] == "S" and all(p.isdigit() for p in parts[1:])  # noqa: PLR2004


def pipe_sddl(user_sid: str) -> str:
    """Dono SYSTEM (o cliente confere: quem criou antes o pipe não é SYSTEM), só SYSTEM e o usuário
    da sessão no DACL protegido, e rótulo médio: processo de integridade baixa nem abre."""
    if not _is_sid(user_sid):
        raise ValueError("SID inválido")
    return f"O:SYG:SYD:P(A;;GA;;;SY)(A;;0x{PIPE_CLIENT_RIGHTS:08X};;;{user_sid})S:(ML;;NWNR;;;ME)"


def secret_sddl(user_sid: str) -> str:
    if not _is_sid(user_sid):
        raise ValueError("SID inválido")
    return f"O:SYG:SYD:P(A;;FA;;;SY)(A;;FR;;;{user_sid})"


def helper_command(python: str, session: int, user_sid: str) -> str:
    if not _is_sid(user_sid):
        raise ValueError("SID inválido")
    return (
        f'"{python}" -I -m uniover_agent.main desktop-helper '
        f"--session {int(session)} --user-sid {user_sid}"
    )


def helper_python(executable: str | None = None) -> str:
    """O `pythonw.exe` ao lado do Python do serviço (nenhum console), ou o próprio."""
    current = Path(executable or sys.executable)
    windowless = current.with_name("pythonw.exe")
    return str(windowless if windowless.is_file() else current)


def to_raw(event: InputEvent) -> Any:
    from uniover_agent.adapters.pc_inputs import RawInput  # noqa: PLC0415

    return RawInput(event.kind, event.flags, event.dx, event.dy, event.data, event.vk, event.scan)


# ---------------------------------------------------------------------------------------------
# A thread do desktop de entrada (ajudante)
# ---------------------------------------------------------------------------------------------


class DesktopWorker:
    """Tudo o que toca o desktop roda numa thread só, sem janelas, presa ao desktop de entrada."""

    def __init__(
        self,
        tracker: DesktopTracker,
        send: Callable[[Sequence[InputEvent]], int],
        grab: Callable[[CaptureRequest], tuple[int, int, bytes]],
    ) -> None:
        self._tracker = tracker
        self._send = send
        self._grab = grab
        self._jobs: Queue[tuple[Callable[[], Any], Future[Any]] | None] = Queue()
        self._thread = threading.Thread(target=self._run, name="desktop-input", daemon=True)
        self._thread.start()

    def _run(self) -> None:
        while (job := self._jobs.get()) is not None:
            work, future = job
            try:
                future.set_result(work())
            except BaseException as exc:
                future.set_exception(exc)
        self._tracker.release()

    def _call(self, work: Callable[[], Any]) -> Any:
        future: Future[Any] = Future()
        self._jobs.put((work, future))
        return future.result(timeout=10)

    def current(self) -> str | None:
        return self._call(self._tracker.follow)  # type: ignore[no-any-return]

    def _follow_secure(self) -> None:
        # Conferido de novo na própria thread: o desktop pode ter mudado com o pedido na fila.
        name = self._tracker.follow()
        if name is None:
            raise OSError("desktop de entrada inacessível")
        if name.lower() == USER_DESKTOP:
            raise UserDesktopError

    def send(self, events: Sequence[InputEvent]) -> int:
        def work() -> int:
            self._follow_secure()
            return self._send(events)

        return self._call(work)  # type: ignore[no-any-return]

    def grab(self, request: CaptureRequest) -> tuple[int, int, bytes]:
        def work() -> tuple[int, int, bytes]:
            self._follow_secure()
            return self._grab(request)

        return self._call(work)  # type: ignore[no-any-return]

    def close(self) -> None:
        self._jobs.put(None)


def send_events(events: Sequence[InputEvent]) -> int:
    from uniover_agent.adapters.pc_windows import PartialSendError, _send_input  # noqa: PLC0415

    try:
        _send_input([to_raw(event) for event in events])
    except PartialSendError as exc:
        return exc.sent
    return len(events)


def grab_rgb(request: CaptureRequest) -> tuple[int, int, bytes]:
    from PIL import ImageGrab  # noqa: PLC0415

    bbox = (request.left, request.top, request.right, request.bottom)
    with ImageGrab.grab(bbox=bbox, all_screens=True) as image:
        rgb = image.convert("RGB")
        return rgb.width, rgb.height, rgb.tobytes()


# ---------------------------------------------------------------------------------------------
# Win32
# ---------------------------------------------------------------------------------------------

if sys.platform == "win32":
    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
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

    class _StartupInfo(ctypes.Structure):
        _fields_ = (
            ("cb", DWORD),
            ("lpReserved", wintypes.LPWSTR),
            ("lpDesktop", wintypes.LPWSTR),
            ("lpTitle", wintypes.LPWSTR),
            ("dwX", DWORD),
            ("dwY", DWORD),
            ("dwXSize", DWORD),
            ("dwYSize", DWORD),
            ("dwXCountChars", DWORD),
            ("dwYCountChars", DWORD),
            ("dwFillAttribute", DWORD),
            ("dwFlags", DWORD),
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
        _fields_ = (
            ("BasicLimitInformation", _BasicLimit),
            ("IoInfo", ctypes.c_uint64 * 6),
            ("ProcessMemoryLimit", ctypes.c_size_t),
            ("JobMemoryLimit", ctypes.c_size_t),
            ("PeakProcessMemoryUsed", ctypes.c_size_t),
            ("PeakJobMemoryUsed", ctypes.c_size_t),
        )

    class _Luid(ctypes.Structure):
        _fields_ = (("LowPart", DWORD), ("HighPart", wintypes.LONG))

    class _TokenPrivileges(ctypes.Structure):
        _fields_ = (("PrivilegeCount", DWORD), ("Luid", _Luid), ("Attributes", DWORD))

    _sigs: list[tuple[Any, tuple[Any, ...], Any]] = [
        (_kernel32.WTSGetActiveConsoleSessionId, (), DWORD),
        (_kernel32.ProcessIdToSessionId, (DWORD, ctypes.POINTER(DWORD)), BOOL),
        (_kernel32.GetCurrentProcess, (), HANDLE),
        (_kernel32.GetCurrentProcessId, (), DWORD),
        (_kernel32.CloseHandle, (HANDLE,), BOOL),
        (_kernel32.OpenProcess, (DWORD, BOOL, DWORD), HANDLE),
        (_kernel32.WaitForSingleObject, (HANDLE, DWORD), DWORD),
        (_kernel32.TerminateProcess, (HANDLE, wintypes.UINT), BOOL),
        (_kernel32.ResumeThread, (HANDLE,), DWORD),
        (_kernel32.CreateJobObjectW, (ctypes.c_void_p, wintypes.LPCWSTR), HANDLE),
        (_kernel32.SetInformationJobObject, (HANDLE, ctypes.c_int, ctypes.c_void_p, DWORD), BOOL),
        (_kernel32.AssignProcessToJobObject, (HANDLE, HANDLE), BOOL),
        (_kernel32.LocalFree, (ctypes.c_void_p,), ctypes.c_void_p),
        (
            _kernel32.CreateNamedPipeW,
            (wintypes.LPCWSTR, DWORD, DWORD, DWORD, DWORD, DWORD, DWORD, ctypes.c_void_p),
            HANDLE,
        ),
        (_kernel32.ConnectNamedPipe, (HANDLE, ctypes.c_void_p), BOOL),
        (_kernel32.DisconnectNamedPipe, (HANDLE,), BOOL),
        (_kernel32.GetNamedPipeClientProcessId, (HANDLE, ctypes.POINTER(wintypes.ULONG)), BOOL),
        (_kernel32.GetNamedPipeClientSessionId, (HANDLE, ctypes.POINTER(wintypes.ULONG)), BOOL),
        (_kernel32.GetNamedPipeServerSessionId, (HANDLE, ctypes.POINTER(wintypes.ULONG)), BOOL),
        (
            _kernel32.ReadFile,
            (HANDLE, ctypes.c_void_p, DWORD, ctypes.POINTER(DWORD), ctypes.c_void_p),
            BOOL,
        ),
        (
            _kernel32.WriteFile,
            (HANDLE, ctypes.c_void_p, DWORD, ctypes.POINTER(DWORD), ctypes.c_void_p),
            BOOL,
        ),
        (
            _kernel32.CreateFileW,
            (wintypes.LPCWSTR, DWORD, DWORD, ctypes.c_void_p, DWORD, DWORD, HANDLE),
            HANDLE,
        ),
        (_kernel32.WaitNamedPipeW, (wintypes.LPCWSTR, DWORD), BOOL),
        (_kernel32.FlushFileBuffers, (HANDLE,), BOOL),
        (_wtsapi32.WTSQueryUserToken, (wintypes.ULONG, ctypes.POINTER(HANDLE)), BOOL),
        (_advapi32.OpenProcessToken, (HANDLE, DWORD, ctypes.POINTER(HANDLE)), BOOL),
        (
            _advapi32.DuplicateTokenEx,
            (HANDLE, DWORD, ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.POINTER(HANDLE)),
            BOOL,
        ),
        (_advapi32.SetTokenInformation, (HANDLE, ctypes.c_int, ctypes.c_void_p, DWORD), BOOL),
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
        (
            _advapi32.GetSecurityInfo,
            (
                HANDLE,
                ctypes.c_int,
                DWORD,
                ctypes.POINTER(ctypes.c_void_p),
                ctypes.c_void_p,
                ctypes.c_void_p,
                ctypes.c_void_p,
                ctypes.POINTER(ctypes.c_void_p),
            ),
            DWORD,
        ),
        (
            _advapi32.LookupPrivilegeValueW,
            (wintypes.LPCWSTR, wintypes.LPCWSTR, ctypes.POINTER(_Luid)),
            BOOL,
        ),
        (
            _advapi32.AdjustTokenPrivileges,
            (HANDLE, BOOL, ctypes.c_void_p, DWORD, ctypes.c_void_p, ctypes.c_void_p),
            BOOL,
        ),
        (
            _advapi32.CreateProcessAsUserW,
            (
                HANDLE,
                wintypes.LPCWSTR,
                wintypes.LPWSTR,
                ctypes.c_void_p,
                ctypes.c_void_p,
                BOOL,
                DWORD,
                ctypes.c_void_p,
                wintypes.LPCWSTR,
                ctypes.POINTER(_StartupInfo),
                ctypes.POINTER(_ProcessInformation),
            ),
            BOOL,
        ),
        (_user32.OpenInputDesktop, (DWORD, BOOL, DWORD), HANDLE),
        (_user32.SetThreadDesktop, (HANDLE,), BOOL),
        (_user32.CloseDesktop, (HANDLE,), BOOL),
        (
            _user32.GetUserObjectInformationW,
            (HANDLE, ctypes.c_int, ctypes.c_void_p, DWORD, ctypes.POINTER(DWORD)),
            BOOL,
        ),
    ]
    for _fn, _args, _res in _sigs:
        _fn.argtypes, _fn.restype = _args, _res

    _TOKEN_QUERY: Final = 0x0008
    _TOKEN_DUPLICATE: Final = 0x0002
    _TOKEN_ASSIGN_PRIMARY: Final = 0x0001
    _TOKEN_ADJUST_PRIVILEGES: Final = 0x0020
    _TOKEN_ADJUST_DEFAULT: Final = 0x0080
    _TOKEN_ADJUST_SESSIONID: Final = 0x0100
    _MAXIMUM_ALLOWED: Final = 0x02000000
    _TOKEN_USER: Final = 1
    _TOKEN_SESSION_ID: Final = 12
    _TOKEN_INTEGRITY: Final = 25
    _SECURITY_IDENTIFICATION: Final = 1
    _TOKEN_PRIMARY: Final = 1
    _CREATE_SUSPENDED: Final = 0x4
    _CREATE_NO_WINDOW: Final = 0x08000000
    _CREATE_UNICODE_ENVIRONMENT: Final = 0x400
    _JOB_EXTENDED_LIMIT: Final = 9
    _JOB_KILL_ON_CLOSE: Final = 0x2000
    _PROCESS_QUERY_LIMITED: Final = 0x1000
    _WAIT_OBJECT_0: Final = 0
    _GENERIC_ALL: Final = 0x10000000
    _UOI_NAME: Final = 2
    _PIPE_ACCESS_DUPLEX: Final = 0x3
    _FIRST_PIPE_INSTANCE: Final = 0x00080000
    _PIPE_REJECT_REMOTE: Final = 0x8
    _ERROR_PIPE_CONNECTED: Final = 535
    _ERROR_PIPE_BUSY: Final = 231
    _OPEN_EXISTING: Final = 3
    _CREATE_NEW: Final = 1
    _FILE_SHARE_READ: Final = 0x1
    _GENERIC_WRITE: Final = 0x40000000
    _SE_KERNEL_OBJECT: Final = 6
    _OWNER_INFO: Final = 0x1
    _SE_PRIVILEGE_ENABLED: Final = 0x2
    _SE_PRIVILEGE_REMOVED: Final = 0x4

    def _check(ok: object, what: str) -> None:
        if not ok:
            error = ctypes.get_last_error()
            raise OSError(error, f"{what}: {ctypes.FormatError(error)}")

    def _sid_text(sid: int | None) -> str:
        text = wintypes.LPWSTR()
        _check(_advapi32.ConvertSidToStringSidW(sid, ctypes.byref(text)), "ConvertSidToStringSid")
        try:
            return str(text.value)
        finally:
            _kernel32.LocalFree(ctypes.cast(text, ctypes.c_void_p))

    def _token_info(token: Any, kind: int) -> ctypes.Array[ctypes.c_char]:
        size = DWORD(0)
        _advapi32.GetTokenInformation(token, kind, None, 0, ctypes.byref(size))
        buffer = ctypes.create_string_buffer(max(size.value, 4))
        _check(
            _advapi32.GetTokenInformation(token, kind, buffer, size, ctypes.byref(size)),
            "GetTokenInformation",
        )
        return buffer

    def token_user_sid(token: Any) -> str:
        buffer = _token_info(token, _TOKEN_USER)
        return _sid_text(ctypes.cast(buffer, ctypes.POINTER(ctypes.c_void_p))[0])

    def token_integrity(token: Any) -> int:
        buffer = _token_info(token, _TOKEN_INTEGRITY)
        sid = ctypes.cast(buffer, ctypes.POINTER(ctypes.c_void_p))[0]
        return int(_sid_text(sid).rsplit("-", 1)[-1])

    def own_session() -> int:
        session = DWORD(0)
        _check(
            _kernel32.ProcessIdToSessionId(_kernel32.GetCurrentProcessId(), ctypes.byref(session)),
            "ProcessIdToSessionId",
        )
        return int(session.value)

    @contextlib.contextmanager
    def _security_attributes(sddl: str) -> Any:
        descriptor = ctypes.c_void_p()
        _check(
            _advapi32.ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl, 1, ctypes.byref(descriptor), None
            ),
            "ConvertStringSecurityDescriptorToSecurityDescriptor",
        )
        try:
            attributes = _SecurityAttributes(ctypes.sizeof(_SecurityAttributes), descriptor, False)
            yield attributes
        finally:
            _kernel32.LocalFree(descriptor)

    # --- serviço -------------------------------------------------------------------------------

    def active_console_session() -> int:
        return int(_kernel32.WTSGetActiveConsoleSessionId())

    def session_user_sid(session: int) -> str | None:
        """O usuário logado na sessão; `None` sem login (tela de logon) ou sessão inexistente."""
        token = HANDLE()
        if not _wtsapi32.WTSQueryUserToken(session, ctypes.byref(token)):
            return None
        try:
            return token_user_sid(token)
        finally:
            _kernel32.CloseHandle(token)

    def enable_privileges(names: Sequence[str]) -> None:
        token = HANDLE()
        _check(
            _advapi32.OpenProcessToken(
                _kernel32.GetCurrentProcess(),
                _TOKEN_ADJUST_PRIVILEGES | _TOKEN_QUERY,
                ctypes.byref(token),
            ),
            "OpenProcessToken",
        )
        try:
            for name in names:
                privilege = _TokenPrivileges(1, _Luid(), _SE_PRIVILEGE_ENABLED)
                if not _advapi32.LookupPrivilegeValueW(None, name, ctypes.byref(privilege.Luid)):
                    continue
                _advapi32.AdjustTokenPrivileges(
                    token, False, ctypes.byref(privilege), 0, None, None
                )
        finally:
            _kernel32.CloseHandle(token)

    def drop_privileges(names: Sequence[str]) -> list[str]:
        """Tira os privilégios do token deste processo para sempre (não dá para religar)."""
        token = HANDLE()
        _check(
            _advapi32.OpenProcessToken(
                _kernel32.GetCurrentProcess(),
                _TOKEN_ADJUST_PRIVILEGES | _TOKEN_QUERY,
                ctypes.byref(token),
            ),
            "OpenProcessToken",
        )
        removed: list[str] = []
        try:
            for name in names:
                privilege = _TokenPrivileges(1, _Luid(), _SE_PRIVILEGE_REMOVED)
                if not _advapi32.LookupPrivilegeValueW(None, name, ctypes.byref(privilege.Luid)):
                    continue
                ok = _advapi32.AdjustTokenPrivileges(
                    token, False, ctypes.byref(privilege), 0, None, None
                )
                # ERROR_NOT_ALL_ASSIGNED (1300): o token não tinha esse privilégio.
                if ok and ctypes.get_last_error() == 0:
                    removed.append(name)
        finally:
            _kernel32.CloseHandle(token)
        return removed

    @dataclass
    class HelperProcess:
        process: int
        pid: int
        job: int

        def alive(self) -> bool:
            return bool(_kernel32.WaitForSingleObject(self.process, 0) != _WAIT_OBJECT_0)

        def stop(self) -> None:
            if self.alive():
                _kernel32.TerminateProcess(self.process, 0)
                _kernel32.WaitForSingleObject(self.process, 5000)
            _kernel32.CloseHandle(self.process)
            _kernel32.CloseHandle(self.job)

    def _kill_on_close_job() -> int:
        job = _kernel32.CreateJobObjectW(None, None)
        _check(job, "CreateJobObject")
        limit = _ExtendedLimit()
        limit.BasicLimitInformation.LimitFlags = _JOB_KILL_ON_CLOSE
        if not _kernel32.SetInformationJobObject(
            job, _JOB_EXTENDED_LIMIT, ctypes.byref(limit), ctypes.sizeof(limit)
        ):
            _kernel32.CloseHandle(job)
            _check(False, "SetInformationJobObject")
        return int(job)

    def launch_helper(session: int, command: str) -> HelperProcess:
        """O padrão de quem controla a tela de bloqueio: cópia do token SYSTEM do serviço com a
        sessão trocada, processo no `winsta0\\winlogon` (o desktop seguro) e sem janela."""
        own = HANDLE()
        primary = HANDLE()
        _check(
            _advapi32.OpenProcessToken(
                _kernel32.GetCurrentProcess(),
                _TOKEN_DUPLICATE | _TOKEN_QUERY | _TOKEN_ASSIGN_PRIMARY
                | _TOKEN_ADJUST_DEFAULT | _TOKEN_ADJUST_SESSIONID,
                ctypes.byref(own),
            ),
            "OpenProcessToken",
        )  # fmt: skip
        try:
            _check(
                _advapi32.DuplicateTokenEx(
                    own,
                    _MAXIMUM_ALLOWED,
                    None,
                    _SECURITY_IDENTIFICATION,
                    _TOKEN_PRIMARY,
                    ctypes.byref(primary),
                ),
                "DuplicateTokenEx",
            )
        finally:
            _kernel32.CloseHandle(own)
        try:
            value = DWORD(session)
            _check(
                _advapi32.SetTokenInformation(
                    primary, _TOKEN_SESSION_ID, ctypes.byref(value), ctypes.sizeof(value)
                ),
                "SetTokenInformation(TokenSessionId)",
            )
            startup = _StartupInfo()
            startup.cb = ctypes.sizeof(_StartupInfo)
            startup.lpDesktop = "winsta0\\winlogon"
            info = _ProcessInformation()
            line = ctypes.create_unicode_buffer(command)
            job = _kill_on_close_job()
            created = _advapi32.CreateProcessAsUserW(
                primary,
                None,
                line,
                None,
                None,
                False,
                _CREATE_SUSPENDED | _CREATE_NO_WINDOW | _CREATE_UNICODE_ENVIRONMENT,
                None,
                None,
                ctypes.byref(startup),
                ctypes.byref(info),
            )
            if not created:
                error = ctypes.get_last_error()
                _kernel32.CloseHandle(job)
                raise OSError(error, f"CreateProcessAsUser: {ctypes.FormatError(error)}")
            if not _kernel32.AssignProcessToJobObject(job, info.hProcess):
                _kernel32.TerminateProcess(info.hProcess, 1)
                _kernel32.CloseHandle(info.hThread)
                _kernel32.CloseHandle(info.hProcess)
                _kernel32.CloseHandle(job)
                _check(False, "AssignProcessToJobObject")
            _kernel32.ResumeThread(info.hThread)
            _kernel32.CloseHandle(info.hThread)
            return HelperProcess(int(info.hProcess), int(info.dwProcessId), job)
        finally:
            _kernel32.CloseHandle(primary)

    # --- ajudante: desktop e segredo -----------------------------------------------------------

    class Win32DesktopApi:
        def open_input(self) -> int | None:
            handle = _user32.OpenInputDesktop(0, False, _GENERIC_ALL)
            return int(handle) if handle else None

        def name(self, handle: int) -> str | None:
            needed = DWORD(0)
            buffer = ctypes.create_unicode_buffer(256)
            ok = _user32.GetUserObjectInformationW(
                handle, _UOI_NAME, buffer, ctypes.sizeof(buffer), ctypes.byref(needed)
            )
            return buffer.value if ok else None

        def set_thread(self, handle: int) -> bool:
            return bool(_user32.SetThreadDesktop(handle))

        def close(self, handle: int) -> None:
            _user32.CloseDesktop(handle)

    def write_secret(session: int, user_sid: str, folder: Path | None = None) -> bytes:
        """Um segredo novo por início do ajudante: SYSTEM grava, só o usuário da sessão lê."""
        path = secret_path(session, folder)
        path.parent.mkdir(parents=True, exist_ok=True)
        with contextlib.suppress(FileNotFoundError):
            path.unlink()
        value = secrets.token_bytes(SECRET_BYTES)
        with _security_attributes(secret_sddl(user_sid)) as attributes:
            handle = _kernel32.CreateFileW(
                str(path), _GENERIC_WRITE, 0, ctypes.byref(attributes), _CREATE_NEW, 0x80, None
            )
            if handle == INVALID_HANDLE or not handle:
                _check(False, "CreateFile(segredo)")
        try:
            written = DWORD(0)
            data = value.hex().encode("ascii")
            _check(
                _kernel32.WriteFile(handle, data, len(data), ctypes.byref(written), None),
                "WriteFile(segredo)",
            )
        finally:
            _kernel32.CloseHandle(handle)
        return value

    # --- pipe ----------------------------------------------------------------------------------

    class PipeChannel:
        """Uma ponta de pipe em modo de bytes."""

        def __init__(self, handle: int) -> None:
            self.handle = handle

        def read_exact(self, size: int) -> bytes:
            out = bytearray()
            buffer = ctypes.create_string_buffer(min(max(size, 1), 1 << 20))
            while len(out) < size:
                want = min(size - len(out), len(buffer))
                got = DWORD(0)
                if not _kernel32.ReadFile(self.handle, buffer, want, ctypes.byref(got), None):
                    raise EOFError
                if got.value == 0:
                    raise EOFError
                out += buffer.raw[: got.value]
            return bytes(out)

        def write(self, data: bytes) -> None:
            view = memoryview(data)
            while view:
                chunk = bytes(view[: 1 << 20])
                done = DWORD(0)
                if not _kernel32.WriteFile(
                    self.handle, chunk, len(chunk), ctypes.byref(done), None
                ):
                    raise EOFError
                view = view[done.value :]

        def close(self) -> None:
            _kernel32.CloseHandle(self.handle)

    def create_pipe(session: int, user_sid: str, *, first: bool) -> int:
        flags = _PIPE_ACCESS_DUPLEX | (_FIRST_PIPE_INSTANCE if first else 0)
        with _security_attributes(pipe_sddl(user_sid)) as attributes:
            handle = _kernel32.CreateNamedPipeW(
                pipe_name(session),
                flags,
                _PIPE_REJECT_REMOTE,
                PIPE_UNLIMITED,
                1 << 20,
                64 * 1024,
                0,
                ctypes.byref(attributes),
            )
        if handle == INVALID_HANDLE or not handle:
            _check(False, "CreateNamedPipe")
        return int(handle)

    def accept(handle: int) -> None:
        if not _kernel32.ConnectNamedPipe(handle, None):
            if ctypes.get_last_error() != _ERROR_PIPE_CONNECTED:
                _check(False, "ConnectNamedPipe")

    @dataclass(frozen=True)
    class PeerFacts:
        pid: int
        session: int
        user_sid: str | None
        integrity: int | None

    def client_facts(handle: int) -> PeerFacts:
        pid = wintypes.ULONG(0)
        session = wintypes.ULONG(0xFFFFFFFF)
        _kernel32.GetNamedPipeClientProcessId(handle, ctypes.byref(pid))
        _kernel32.GetNamedPipeClientSessionId(handle, ctypes.byref(session))
        user, integrity = None, None
        process = _kernel32.OpenProcess(_PROCESS_QUERY_LIMITED, False, pid.value)
        if process:
            try:
                token = HANDLE()
                if _advapi32.OpenProcessToken(process, _TOKEN_QUERY, ctypes.byref(token)):
                    try:
                        user, integrity = token_user_sid(token), token_integrity(token)
                    finally:
                        _kernel32.CloseHandle(token)
            finally:
                _kernel32.CloseHandle(process)
        return PeerFacts(int(pid.value), int(session.value), user, integrity)

    def open_client(session: int, timeout_ms: int) -> PipeChannel:
        """Abre o pipe do ajudante e confere que é do SYSTEM e da mesma sessão (anti-impostor)."""
        name = pipe_name(session)
        handle = _kernel32.CreateFileW(name, PIPE_CLIENT_ACCESS, 0, None, _OPEN_EXISTING, 0, None)
        if handle == INVALID_HANDLE and ctypes.get_last_error() == _ERROR_PIPE_BUSY:
            _kernel32.WaitNamedPipeW(name, timeout_ms)
            handle = _kernel32.CreateFileW(
                name, PIPE_CLIENT_ACCESS, 0, None, _OPEN_EXISTING, 0, None
            )
        if handle == INVALID_HANDLE or not handle:
            _check(False, "abrir o pipe do ajudante")
        channel = PipeChannel(int(handle))
        try:
            owner = ctypes.c_void_p()
            descriptor = ctypes.c_void_p()
            status = _advapi32.GetSecurityInfo(
                handle,
                _SE_KERNEL_OBJECT,
                _OWNER_INFO,
                ctypes.byref(owner),
                None,
                None,
                None,
                ctypes.byref(descriptor),
            )
            if status:
                raise OSError(status, "GetSecurityInfo(pipe)")
            try:
                owner_sid = _sid_text(owner.value)
            finally:
                _kernel32.LocalFree(descriptor)
            server_session = wintypes.ULONG(0xFFFFFFFF)
            _kernel32.GetNamedPipeServerSessionId(handle, ctypes.byref(server_session))
            if owner_sid != SYSTEM_SID or server_session.value != session:
                raise PermissionError("pipe do ajudante não é do SYSTEM desta sessão")
        except BaseException:
            channel.close()
            raise
        return channel

    def read_secret(session: int, folder: Path | None = None) -> bytes:
        text = secret_path(session, folder).read_text(encoding="ascii").strip()
        value = bytes.fromhex(text)
        if len(value) != SECRET_BYTES:
            raise ValueError("segredo fora do tamanho")
        return value
