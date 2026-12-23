r"""Win32 da ponte do desktop seguro (ADR 0036), por `ctypes`: o serviço, o ajudante e o cliente.

O serviço (LocalSystem) lança o ajudante na sessão do console com uma cópia do próprio token, só com
a sessão trocada e sem privilégios além de `HELPER_PRIVILEGES`, no desktop `winsta0\winlogon`, sem
janela, com ambiente mínimo e preso a um job que o mata quando o serviço cai (sem saída do job).

No ajudante, uma thread dedicada (`DesktopWorker`) segue o desktop de entrada (`OpenInputDesktop` +
`SetThreadDesktop`) e ali envia a entrada e captura a tela.

O pipe `\\.\pipe\UniOverDesktop-<sessão>` nasce com dono SYSTEM, DACL só com SYSTEM e o usuário da
sessão, a flag de primeira instância e a recusa de clientes remotos. Depois de conectar, o ajudante
lê pelo Windows quem está do outro lado (`client_facts`) e decide antes de ler qualquer byte
(`core.pc.secure_desktop.admit_peer`). O cliente (`open_client`) confere que o pipe é do SYSTEM e da
sua sessão antes de escrever. O módulo importa fora do Windows (as partes puras).
"""

import contextlib
import ctypes
import logging
import os
import re
import secrets
import sys
import threading
from collections.abc import Callable, Mapping, Sequence
from concurrent.futures import Future
from ctypes import wintypes
from dataclasses import dataclass
from pathlib import Path
from queue import Queue
from typing import Any, Final

from uniover_agent.core.pc.prelogon import SessionReading
from uniover_agent.core.pc.secure_desktop import (
    NO_SESSION,
    SECRET_BYTES,
    SECURE_DESKTOPS,
    CaptureRequest,
    DesktopTracker,
    InputEvent,
    PeerFacts,
    Ready,
    UnlockRequiredError,
    require_secure,
)

_log = logging.getLogger(__name__)

SERVICE_NAME: Final = "UniOverDesktop"
SYSTEM_SID: Final = "S-1-5-18"
LOG_DIR: Final = "logs"
SERVICE_LOG: Final = "desktop.log"
HELPER_LOG: Final = "desktop-helper.log"
# Conexões que o ajudante atende ao mesmo tempo (o agente usa três: a entrada e, no processo
# da tela, o estado e a captura).
PIPE_INSTANCES: Final = 4
# GENERIC_READ | FILE_WRITE_DATA: o cliente não cria outra instância nem troca a ACL.
PIPE_CLIENT_ACCESS: Final = 0x80000000 | 0x2
# SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION: quem estiver do outro lado do pipe só identifica
# o cliente, nunca age como ele (um impostor que criou o nome antes não ganha o token do usuário).
PIPE_CLIENT_FLAGS: Final = 0x00100000 | 0x00010000
PIPE_PREFIX: Final = r"\\.\pipe\UniOverDesktop-"
# Direitos do usuário no pipe: ler, escrever dados, ler atributos e a ACL, esperar. Sem
# `FILE_APPEND_DATA` (= criar outra instância do pipe) nem trocar atributos, dono ou ACL.
PIPE_CLIENT_RIGHTS: Final = 0x0012008B
# Instâncias do pipe: sem teto no Windows; o ajudante limita as conexões atendidas (`admit_peer`).
PIPE_UNLIMITED: Final = 255
PIPE_ACCESS_DUPLEX: Final = 0x3
FIRST_PIPE_INSTANCE: Final = 0x00080000
# Modo de bytes, bloqueante, só clientes locais.
PIPE_REJECT_REMOTE_CLIENTS: Final = 0x8
# Nomes tentados para um segredo novo antes de desistir.
SECRET_NAME_TRIES: Final = 5
# S-1-<autoridade>-<subautoridades>, só dígitos ASCII: nada que feche ou abra uma ACE no SDDL.
_SID: Final = re.compile(r"S-1-[0-9]{1,13}(?:-[0-9]{1,10}){1,15}")


def data_dir() -> Path:
    root = os.environ.get("ProgramData") or r"C:\ProgramData"
    return Path(root) / "UniOver" / "desktop"


def secret_path(session: int, folder: Path | None = None) -> Path:
    return (folder or data_dir()) / f"session-{int(session)}.key"


def secret_files(session: int, folder: Path | None = None) -> list[tuple[int, Path]]:
    """Os segredos da sessão na pasta, do mais antigo ao mais novo, com o número de cada um:
    `session-<sessão>.key` é o 0 e `session-<sessão>-<número>.key` só existe quando um anterior
    não pôde sair. A ordem vem do número, não da hora do arquivo."""
    pattern = re.compile(rf"session-{int(session)}(?:-([0-9]{{1,9}}))?\.key")
    try:
        entries = list((folder or data_dir()).iterdir())
    except FileNotFoundError:
        return []
    found = ((pattern.fullmatch(path.name), path) for path in entries)
    return sorted((int(match[1] or 0), path) for match, path in found if match)


def secret_sddl(user_sid: str) -> str:
    """O arquivo do segredo: SYSTEM grava, só o usuário da sessão lê."""
    if _SID.fullmatch(user_sid) is None:
        raise ValueError("SID inválido")
    return f"O:SYG:SYD:P(A;;FA;;;SY)(A;;FR;;;{user_sid})"


def pipe_name(session: int) -> str:
    return f"{PIPE_PREFIX}{int(session)}"


def pipe_sddl(user_sid: str) -> str:
    """Dono SYSTEM (o cliente confere: quem criou antes o pipe não é SYSTEM), só SYSTEM e o usuário
    da sessão no DACL protegido, e rótulo médio: processo de integridade baixa nem abre."""
    if _SID.fullmatch(user_sid) is None:
        raise ValueError("SID inválido")
    return f"O:SYG:SYD:P(A;;GA;;;SY)(A;;0x{PIPE_CLIENT_RIGHTS:08X};;;{user_sid})S:(ML;;NWNR;;;ME)"


def pipe_modes(*, first: bool) -> tuple[int, int]:
    """`dwOpenMode` e `dwPipeMode` do `CreateNamedPipeW`. A primeira instância exige ser a
    primeira: se outro processo já criou o nome, o Windows recusa em vez de juntar as duas."""
    return PIPE_ACCESS_DUPLEX | (FIRST_PIPE_INSTANCE if first else 0), PIPE_REJECT_REMOTE_CLIENTS


# --- lançamento do ajudante (partes puras) ---------------------------------------------------

# O único desktop onde o ajudante nasce: o seguro (tela de bloqueio, UAC, Ctrl+Alt+Del).
HELPER_DESKTOP: Final = "winsta0\\winlogon"
# O que fica no token do ajudante; o resto (SeTcb, SeAssignPrimaryToken, SeDebug...) sai antes dele
# existir. Atravessar pastas é o mínimo para o Python abrir os próprios arquivos.
HELPER_PRIVILEGES: Final = ("SeChangeNotifyPrivilege",)
# O ambiente do ajudante: só o que o Windows e o Python precisam; nada do serviço passa adiante.
HELPER_ENVIRONMENT: Final = ("SystemRoot", "SystemDrive", "windir", "ProgramData", "TEMP", "TMP")
# CREATE_SUSPENDED | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT; sem CREATE_BREAKAWAY_FROM_JOB.
HELPER_CREATION_FLAGS: Final = 0x4 | 0x08000000 | 0x400
# JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, sem BREAKAWAY_OK nem SILENT_BREAKAWAY_OK: o ajudante e os
# filhos dele (o lançador do venv cria um) morrem quando o último handle do job fecha.
JOB_LIMIT_FLAGS: Final = 0x2000


def helper_command(python: str, session: int, user_sid: str) -> str:
    """A linha de comando do ajudante: só o Python, a sessão e o SID (nada secreto; o segredo da
    conexão vai num arquivo que só o usuário da sessão lê)."""
    if _SID.fullmatch(user_sid) is None:
        raise ValueError("SID inválido")
    if '"' in python or not 0 <= session < NO_SESSION:
        raise ValueError("Python ou sessão inválidos")
    module = "-I -m uniover_agent.main desktop-helper"
    return f'"{python}" {module} --session {session} --user-sid {user_sid}'


def helper_python(executable: str | None = None) -> str:
    """O `pythonw.exe` ao lado do Python do serviço (nenhum console), ou o próprio."""
    current = Path(executable or sys.executable)
    windowless = current.with_name("pythonw.exe")
    return str(windowless if windowless.is_file() else current)


def helper_environment(source: Mapping[str, str], keep: Sequence[str] = HELPER_ENVIRONMENT) -> str:
    """O bloco de ambiente do `CreateProcessAsUserW` (`NOME=valor\\0...\\0`), só com `keep`."""
    wanted = {name.casefold() for name in keep}
    names = sorted((k for k in source if k.casefold() in wanted), key=str.upper)
    pairs = [(k, source[k]) for k in names]
    if any("\0" in k + v or "=" in k for k, v in pairs):
        raise ValueError("variável de ambiente inválida")
    return "".join(f"{k}={v}\0" for k, v in pairs) + "\0"


# --- ajudante: a thread do desktop de entrada --------------------------------------------------


def to_raw(event: InputEvent) -> Any:
    from uniover_agent.adapters.pc_inputs import RawInput  # noqa: PLC0415

    return RawInput(event.kind, event.flags, event.dx, event.dy, event.data, event.vk, event.scan)


class _Lane:
    """Uma thread sem janelas, presa ao desktop de entrada, que roda um trabalho de cada vez."""

    def __init__(self, tracker: DesktopTracker, name: str, allowed: frozenset[str]) -> None:
        self.tracker = tracker
        self.allowed = allowed
        self._jobs: Queue[tuple[Callable[[], Any], Future[Any]] | None] = Queue()
        threading.Thread(target=self._run, name=name, daemon=True).start()

    def _run(self) -> None:
        while (job := self._jobs.get()) is not None:
            work, future = job
            try:
                future.set_result(work())
            except BaseException as exc:
                future.set_exception(exc)
        self.tracker.release()

    def call(self, work: Callable[[], Any]) -> Any:
        future: Future[Any] = Future()
        self._jobs.put((work, future))
        return future.result(timeout=10)

    def follow_secure(self, ready: Ready = None) -> None:
        # Conferido de novo na própria thread: o desktop, e a trava, podem ter mudado com o pedido
        # na fila.
        name = self.tracker.follow()
        if name is None:
            raise OSError("desktop de entrada inacessível")
        require_secure(name, self.allowed)
        if ready is not None and not ready():
            raise UnlockRequiredError

    def close(self) -> None:
        self._jobs.put(None)


class DesktopWorker:
    """O que toca o desktop roda em threads sem janelas, presas ao desktop de entrada. Com
    `capture_tracker`, a captura tem a thread dela: a entrada (e o `state`) não espera a cópia da
    tela (dezenas de ms numa tela cheia), que roda sem o GIL. A conversão para RGB ainda o segura
    por alguns ms. `secure_desktops` é a mesma lista que o `BrokerSession` confere."""

    def __init__(
        self,
        tracker: DesktopTracker,
        send: Callable[[Sequence[InputEvent]], int],
        grab: Callable[[CaptureRequest], tuple[int, int, bytes]],
        capture_tracker: DesktopTracker | None = None,
        secure_desktops: frozenset[str] = SECURE_DESKTOPS,
    ) -> None:
        self._send = send
        self._grab = grab
        self.secure_desktops = secure_desktops
        self._input = _Lane(tracker, "desktop-input", secure_desktops)
        self._capture = (
            self._input
            if capture_tracker is None
            else _Lane(capture_tracker, "desktop-capture", secure_desktops)
        )

    def current(self) -> str | None:
        return self._input.call(self._input.tracker.follow)  # type: ignore[no-any-return]

    def send(self, events: Sequence[InputEvent], *, ready: Ready = None) -> int:
        def work() -> int:
            self._input.follow_secure(ready)
            return self._send(events)

        return self._input.call(work)  # type: ignore[no-any-return]

    def grab(self, request: CaptureRequest, *, ready: Ready = None) -> tuple[int, int, bytes]:
        def work() -> tuple[int, int, bytes]:
            self._capture.follow_secure(ready)
            return self._grab(request)

        return self._capture.call(work)  # type: ignore[no-any-return]

    def close(self) -> None:
        self._input.close()
        if self._capture is not self._input:
            self._capture.close()


def send_events(events: Sequence[InputEvent]) -> int:
    from uniover_agent.adapters.pc_windows import PartialSendError, _send_input  # noqa: PLC0415

    try:
        _send_input([to_raw(event) for event in events])
    except PartialSendError as exc:
        return exc.sent
    return len(events)


def grab_rgb(request: CaptureRequest) -> tuple[int, int, bytes]:
    """O recorte pelo `copy_screen`, e não pelo `ImageGrab`: o Pillow segura o GIL durante a cópia
    inteira da tela, e a thread da entrada esperaria por ela."""
    from PIL import Image  # noqa: PLC0415

    width, height = request.right - request.left, request.bottom - request.top
    pixels = copy_screen(request.left, request.top, width, height)
    with Image.frombuffer("RGB", (width, height), pixels, "raw", "BGRX", 0, 1) as image:
        return width, height, image.tobytes()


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

    _WTS_USER_NAME: Final = 5
    _SERVICES_SESSION: Final = 0
    _TOKEN_QUERY: Final = 0x0008
    _TOKEN_USER: Final = 1
    _TOKEN_INTEGRITY: Final = 25
    _PROCESS_QUERY_LIMITED: Final = 0x1000
    _ERROR_PIPE_CONNECTED: Final = 535
    _TOKEN_DUPLICATE: Final = 0x0002
    _TOKEN_ADJUST_PRIVILEGES: Final = 0x0020
    _TOKEN_PRIVILEGES: Final = 3
    _TOKEN_SESSION_ID: Final = 12
    _MAXIMUM_ALLOWED: Final = 0x02000000
    _SECURITY_IDENTIFICATION: Final = 1
    _TOKEN_PRIMARY: Final = 1
    _JOB_EXTENDED_LIMIT: Final = 9
    _SE_PRIVILEGE_ENABLED: Final = 0x2
    _SE_PRIVILEGE_REMOVED: Final = 0x4
    _RESUME_FAILED: Final = 0xFFFFFFFF
    _WAIT_OBJECT_0: Final = 0
    _WAIT_TIMEOUT: Final = 0x102
    _GENERIC_ALL: Final = 0x10000000
    _GENERIC_READ: Final = 0x80000000
    _GENERIC_WRITE: Final = 0x40000000
    _FILE_SHARE_READ: Final = 0x1
    _FILE_SHARE_ALL: Final = 0x1 | 0x2 | 0x4  # ler, gravar e remover
    _UOI_NAME: Final = 2
    _ERROR_PIPE_BUSY: Final = 231
    _OPEN_EXISTING: Final = 3
    _CREATE_NEW: Final = 1
    _FILE_ATTRIBUTE_NORMAL: Final = 0x80
    _SE_KERNEL_OBJECT: Final = 6
    _OWNER_INFO: Final = 0x1
    _SRCCOPY: Final = 0x00CC0020
    _BLACKNESS: Final = 0x00000042
    _SM_XVIRTUALSCREEN: Final = 76
    _SM_YVIRTUALSCREEN: Final = 77
    _SM_CXVIRTUALSCREEN: Final = 78
    _SM_CYVIRTUALSCREEN: Final = 79

    def _check(ok: object, what: str) -> None:
        if not ok:
            error = ctypes.get_last_error()
            raise OSError(error, f"{what}: {ctypes.FormatError(error)}")

    def _open_screen() -> int | None:
        """O contexto da tela do desktop da thread."""
        return _gdi32.CreateDCW("DISPLAY", None, None, None)  # type: ignore[no-any-return]

    def _screen_bounds() -> tuple[int, int, int, int]:
        """A tela virtual (todos os monitores): esquerda, topo, direita e base."""
        metric = _user32.GetSystemMetrics
        left, top = metric(_SM_XVIRTUALSCREEN), metric(_SM_YVIRTUALSCREEN)
        return left, top, left + metric(_SM_CXVIRTUALSCREEN), top + metric(_SM_CYVIRTUALSCREEN)

    def copy_screen(left: int, top: int, width: int, height: int) -> bytearray:
        """O recorte em BGRX, de cima para baixo; fora da tela fica preto.

        A origem é recortada à tela virtual antes do `BitBlt`: o que ele lê fora da tela não é
        garantido, e o resto do recorte fica com o preto do `PatBlt`."""
        pixels = bytearray(width * height * 4)
        screen_left, screen_top, screen_right, screen_bottom = _screen_bounds()
        source_left, source_top = max(left, screen_left), max(top, screen_top)
        source_right = min(left + width, screen_right)
        source_bottom = min(top + height, screen_bottom)
        view = (ctypes.c_char * len(pixels)).from_buffer(pixels)
        header = _BitmapHeader(
            biSize=ctypes.sizeof(_BitmapHeader),
            biWidth=width,
            biHeight=-height,
            biPlanes=1,
            biBitCount=32,
        )
        with contextlib.ExitStack() as cleanup:
            screen = _open_screen()
            _check(screen, "CreateDC")
            cleanup.callback(_gdi32.DeleteDC, screen)
            bitmap = _gdi32.CreateCompatibleBitmap(screen, width, height)
            _check(bitmap, "CreateCompatibleBitmap")
            cleanup.callback(_gdi32.DeleteObject, bitmap)
            # Criado por último: sai primeiro e solta o bitmap, que preso a ele não seria apagado.
            memory = _gdi32.CreateCompatibleDC(screen)
            _check(memory, "CreateCompatibleDC")
            cleanup.callback(_gdi32.DeleteDC, memory)
            previous = _gdi32.SelectObject(memory, bitmap)
            _check(previous, "SelectObject")
            _check(_gdi32.PatBlt(memory, 0, 0, width, height, _BLACKNESS), "PatBlt")
            if source_left < source_right and source_top < source_bottom:
                copied = _gdi32.BitBlt(
                    memory,
                    source_left - left,
                    source_top - top,
                    source_right - source_left,
                    source_bottom - source_top,
                    screen,
                    source_left,
                    source_top,
                    _SRCCOPY,
                )
                _check(copied, "BitBlt")
            _gdi32.SelectObject(memory, previous)
            lines = _gdi32.GetDIBits(memory, bitmap, 0, height, view, ctypes.byref(header), 0)
            _check(lines == height, "GetDIBits")
        return pixels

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
            yield _SecurityAttributes(ctypes.sizeof(_SecurityAttributes), descriptor, False)
        finally:
            _kernel32.LocalFree(descriptor)

    class PipeChannel:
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

        def cancel(self) -> None:
            """De outra thread: a leitura ou a escrita em curso termina com `EOFError`."""
            _kernel32.CancelIoEx(self.handle, None)

        def close(self) -> None:
            _kernel32.CloseHandle(self.handle)

    def create_pipe(session: int, user_sid: str, *, first: bool) -> int:
        open_mode, pipe_mode = pipe_modes(first=first)
        with _security_attributes(pipe_sddl(user_sid)) as attributes:
            handle = _kernel32.CreateNamedPipeW(
                pipe_name(session),
                open_mode,
                pipe_mode,
                PIPE_UNLIMITED,
                1 << 20,  # saída: um quadro grande sai em poucas escritas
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

    def client_facts(handle: int) -> PeerFacts:
        """Quem conectou, pelo Windows e não pelo cliente; o que não deu para ler vira `None` ou
        `NO_SESSION` (e `admit_peer` recusa), com o código do erro no log."""
        pid = DWORD(0)
        session = DWORD(NO_SESSION)
        if not _kernel32.GetNamedPipeClientProcessId(handle, ctypes.byref(pid)):
            _log.warning("pid do cliente ilegível (erro %s)", ctypes.get_last_error())
            return PeerFacts(0, NO_SESSION, None, None)
        if not _kernel32.GetNamedPipeClientSessionId(handle, ctypes.byref(session)):
            _log.warning("sessão do cliente ilegível (erro %s)", ctypes.get_last_error())
            return PeerFacts(int(pid.value), NO_SESSION, None, None)
        user, integrity = None, None
        process = _kernel32.OpenProcess(_PROCESS_QUERY_LIMITED, False, pid.value)
        if not process:
            _log.warning("processo do cliente inacessível (erro %s)", ctypes.get_last_error())
            return PeerFacts(int(pid.value), int(session.value), None, None)
        try:
            token = HANDLE()
            if not _advapi32.OpenProcessToken(process, _TOKEN_QUERY, ctypes.byref(token)):
                _log.warning("token do cliente inacessível (erro %s)", ctypes.get_last_error())
            else:
                try:
                    user, integrity = token_user_sid(token), token_integrity(token)
                except OSError as exc:
                    _log.warning("token do cliente ilegível (erro %s)", exc.errno)
                finally:
                    _kernel32.CloseHandle(token)
        finally:
            _kernel32.CloseHandle(process)
        return PeerFacts(int(pid.value), int(session.value), user, integrity)

    # --- serviço: sessão, usuário e lançamento do ajudante ------------------------------------

    def active_console_session() -> int:
        """A sessão do console; `NO_SESSION` enquanto ninguém está nele (troca de usuário)."""
        return int(_kernel32.WTSGetActiveConsoleSessionId())

    def session_user_sid(session: int) -> str | None:
        """O usuário logado na sessão (`WTSQueryUserToken`, só LocalSystem). Sem login, sem a
        sessão ou sem o direito: `None` com o erro no log, e nada é lançado."""
        token = HANDLE()
        if not _wtsapi32.WTSQueryUserToken(session, ctypes.byref(token)):
            _log.warning(
                "usuário da sessão %s ilegível (erro %s)", session, ctypes.get_last_error()
            )
            return None
        try:
            return token_user_sid(token)
        except OSError as exc:
            _log.warning("token do usuário da sessão %s ilegível (erro %s)", session, exc.errno)
            return None
        finally:
            _kernel32.CloseHandle(token)

    def read_sessions() -> list[SessionReading] | None:
        """Todas as sessões, menos a dos serviços (ninguém entra nela). `None`: sem a lista. Uma
        sessão que falhou fica na lista como ilegível, nunca some dela. Sem log: quem chama lê a
        cada volta e registra só a mudança."""
        rows = ctypes.POINTER(_SessionInfo)()
        count = DWORD()
        if not _wtsapi32.WTSEnumerateSessionsW(None, 0, 1, ctypes.byref(rows), ctypes.byref(count)):
            return None
        try:
            found = [(int(rows[i].SessionId), int(rows[i].State)) for i in range(count.value)]
        finally:
            _wtsapi32.WTSFreeMemory(rows)
        if not found:  # a dos serviços existe sempre: lista vazia não é resposta
            return None
        return [
            SessionReading(state, _session_has_user(session))
            for session, state in found
            if session != _SERVICES_SESSION
        ]

    def _session_has_user(session: int) -> bool | None:
        """Só se há nome (ele não sai daqui); `None` se não deu para ler."""
        name, size = ctypes.c_void_p(), DWORD()
        ok = _wtsapi32.WTSQuerySessionInformationW(
            None, session, _WTS_USER_NAME, ctypes.byref(name), ctypes.byref(size)
        )
        if not ok or not name.value:
            return None
        try:
            if size.value < ctypes.sizeof(wintypes.WCHAR):
                return None
            return bool(wintypes.WCHAR.from_address(name.value).value != "\0")
        finally:
            _wtsapi32.WTSFreeMemory(name)

    def _luid(name: str) -> tuple[int, int]:
        luid = _Luid()
        _check(_advapi32.LookupPrivilegeValueW(None, name, ctypes.byref(luid)), name)
        return luid.LowPart, luid.HighPart

    def _privileges(token: Any) -> tuple[ctypes.Array[ctypes.c_char], Any]:
        buffer = _token_info(token, _TOKEN_PRIVILEGES)
        count = DWORD.from_buffer(buffer).value
        return buffer, (_LuidAttributes * count).from_buffer(buffer, ctypes.sizeof(DWORD))

    def strip_privileges(token: Any, keep: Sequence[str] = HELPER_PRIVILEGES) -> None:
        """Remove do token, para sempre, todo privilégio fora de `keep` e confere relendo o token:
        se algum ficou, `OSError` (o serviço não lança; o ajudante não sobe)."""
        kept = {_luid(name) for name in keep}
        buffer, entries = _privileges(token)
        for entry in entries:
            held = (entry.Luid.LowPart, entry.Luid.HighPart) in kept
            entry.Attributes = (
                entry.Attributes & _SE_PRIVILEGE_ENABLED if held else _SE_PRIVILEGE_REMOVED
            )
        ok = _advapi32.AdjustTokenPrivileges(token, False, buffer, 0, None, None)
        _check(ok and ctypes.get_last_error() == 0, "AdjustTokenPrivileges")
        left = {(entry.Luid.LowPart, entry.Luid.HighPart) for entry in _privileges(token)[1]}
        if left - kept:
            raise OSError(0, f"{len(left - kept)} privilégio(s) ainda no token")

    class _OnePrivilege(ctypes.Structure):
        _fields_ = (("PrivilegeCount", DWORD), ("Privilege", _LuidAttributes))

    def enable_privileges(names: Sequence[str]) -> None:
        """No serviço: liga o que o lançamento usa (trocar a sessão do token, criar o processo).
        O que o token não tem fica de fora; a falha aparece depois, no lançamento."""
        token = HANDLE()
        rights = _TOKEN_ADJUST_PRIVILEGES | _TOKEN_QUERY
        own = _kernel32.GetCurrentProcess()
        _check(_advapi32.OpenProcessToken(own, rights, ctypes.byref(token)), "OpenProcessToken")
        try:
            for name in names:
                entry = _OnePrivilege(1, _LuidAttributes(_Luid(), _SE_PRIVILEGE_ENABLED))
                if not _advapi32.LookupPrivilegeValueW(None, name, ctypes.byref(entry.Privilege)):
                    continue
                _advapi32.AdjustTokenPrivileges(token, False, ctypes.byref(entry), 0, None, None)
        finally:
            _kernel32.CloseHandle(token)

    def drop_privileges(keep: Sequence[str] = HELPER_PRIVILEGES) -> None:
        """No ajudante, a segunda linha: o próprio token fica só com `keep`."""
        token = HANDLE()
        rights = _TOKEN_ADJUST_PRIVILEGES | _TOKEN_QUERY
        own = _kernel32.GetCurrentProcess()
        _check(_advapi32.OpenProcessToken(own, rights, ctypes.byref(token)), "OpenProcessToken")
        try:
            strip_privileges(token, keep)
        finally:
            _kernel32.CloseHandle(token)

    def _helper_token(session: int) -> Any:
        """Cópia primária do token do serviço (SYSTEM: só ele entra no desktop seguro), já sem
        privilégios além de `HELPER_PRIVILEGES` e com a sessão trocada."""
        own, primary = HANDLE(), HANDLE()
        current = _kernel32.GetCurrentProcess()
        rights = _TOKEN_DUPLICATE | _TOKEN_QUERY
        _check(_advapi32.OpenProcessToken(current, rights, ctypes.byref(own)), "OpenProcessToken")
        try:
            _check(
                _advapi32.DuplicateTokenEx(
                    own, _MAXIMUM_ALLOWED, None, _SECURITY_IDENTIFICATION, _TOKEN_PRIMARY,
                    ctypes.byref(primary),
                ),
                "DuplicateTokenEx",
            )  # fmt: skip
        finally:
            _kernel32.CloseHandle(own)
        try:
            strip_privileges(primary)
            value = DWORD(session)
            ok = _advapi32.SetTokenInformation(primary, _TOKEN_SESSION_ID, ctypes.byref(value), 4)
            _check(ok, "SetTokenInformation(TokenSessionId)")
        except BaseException:
            _kernel32.CloseHandle(primary)
            raise
        return primary

    def _kill_on_close_job() -> int:
        job = _kernel32.CreateJobObjectW(None, None)
        _check(job, "CreateJobObject")
        limit = _ExtendedLimit()
        limit.BasicLimitInformation.LimitFlags = JOB_LIMIT_FLAGS
        size = ctypes.sizeof(limit)
        if not _kernel32.SetInformationJobObject(
            job, _JOB_EXTENDED_LIMIT, ctypes.byref(limit), size
        ):
            error = ctypes.get_last_error()
            _kernel32.CloseHandle(job)
            raise OSError(error, "SetInformationJobObject")
        return int(job)

    @dataclass
    class HelperProcess:
        """O ajudante no ar. Fechar o job (`stop` ou a queda do serviço) mata ele e os filhos."""

        process: int
        pid: int
        job: int

        def alive(self) -> bool:
            if not self.process:
                return False
            return bool(_kernel32.WaitForSingleObject(self.process, 0) == _WAIT_TIMEOUT)

        def stop(self) -> None:
            job, self.job = self.job, 0
            process, self.process = self.process, 0
            try:
                if job:
                    _kernel32.CloseHandle(job)
                if process:
                    _kernel32.WaitForSingleObject(process, 5000)
            finally:
                if process:
                    _kernel32.CloseHandle(process)

    def launch_helper(
        session: int, command: str, environ: Mapping[str, str] | None = None
    ) -> HelperProcess:
        """Cria o ajudante suspenso, prende no job, confere a sessão e só então solta a thread.
        Qualquer falha mata o que nasceu e fecha todos os handles."""
        block = helper_environment(os.environ if environ is None else environ)
        environment = ctypes.create_unicode_buffer(block)
        line = ctypes.create_unicode_buffer(command)
        primary = _helper_token(session)
        job = process = thread = None
        try:
            job = _kill_on_close_job()
            startup = _StartupInfo(cb=ctypes.sizeof(_StartupInfo), lpDesktop=HELPER_DESKTOP)
            info = _ProcessInformation()
            created = _advapi32.CreateProcessAsUserW(
                primary, None, line, None, None, False, HELPER_CREATION_FLAGS, environment, None,
                ctypes.byref(startup), ctypes.byref(info),
            )  # fmt: skip
            _check(created, "CreateProcessAsUser")
            process, thread = info.hProcess, info.hThread
            _check(_kernel32.AssignProcessToJobObject(job, process), "AssignProcessToJobObject")
            actual = DWORD(NO_SESSION)
            pid = int(info.dwProcessId)
            _check(
                _kernel32.ProcessIdToSessionId(pid, ctypes.byref(actual)), "ProcessIdToSessionId"
            )
            if actual.value != session:
                raise OSError(0, f"ajudante na sessão {actual.value}, não na {session}")
            _check(_kernel32.ResumeThread(thread) != _RESUME_FAILED, "ResumeThread")
            helper = HelperProcess(int(process), pid, job)
            process = job = None  # agora são do `HelperProcess`
            return helper
        finally:
            if process:
                _kernel32.TerminateProcess(process, 1)
            for handle in (thread, process, job, primary):
                if handle:
                    _kernel32.CloseHandle(handle)

    # --- ajudante: desktop e segredo -----------------------------------------------------------

    def own_session() -> int:
        session = DWORD(0)
        _check(
            _kernel32.ProcessIdToSessionId(_kernel32.GetCurrentProcessId(), ctypes.byref(session)),
            "ProcessIdToSessionId",
        )
        return int(session.value)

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

    # A leitura que quem criou o segredo mantém aberta enquanto ele vale, por nome de sempre.
    _held_secrets: dict[Path, int] = {}

    def write_secret(session: int, user_sid: str, folder: Path | None = None) -> bytes:
        """Um segredo novo por início do ajudante: SYSTEM grava, só o usuário da sessão lê. Um
        anterior que outro programa mantém aberto fica na pasta sem valer (o ajudante só aceita o
        que devolve aqui), e o novo leva um número maior que o de todos os que ficaram."""
        base = secret_path(session, folder)
        base.parent.mkdir(parents=True, exist_ok=True)
        if held := _held_secrets.pop(base, None):
            _kernel32.CloseHandle(held)
        for _number, path in secret_files(session, folder):
            try:
                path.unlink(missing_ok=True)
            except OSError as exc:
                _log.warning("%s em uso por outro programa (erro %s)", path.name, exc.errno)
        left = secret_files(session, folder)
        first = left[-1][0] + 1 if left else 0
        value = secrets.token_bytes(SECRET_BYTES)
        for number in range(first, first + SECRET_NAME_TRIES):
            path = base.with_name(f"session-{int(session)}-{number}.key") if number else base
            try:
                held = _create_secret(session, path, user_sid, value)
                break
            except OSError:
                if number == first + SECRET_NAME_TRIES - 1:
                    raise
        if held:
            _held_secrets[base] = held
        return value

    def _create_secret(session: int, path: Path, user_sid: str, value: bytes) -> int | None:
        """Grava o segredo e devolve uma leitura aberta dele: enquanto ela existir, o Windows recusa
        quem tentar abrir o arquivo só para si. Ela divide tudo, inclusive a remoção, e fecha com o
        processo. Sem ela (`None`) o segredo vale do mesmo jeito."""
        with _security_attributes(secret_sddl(user_sid)) as attributes:
            handle = _kernel32.CreateFileW(
                str(path), _GENERIC_WRITE, _FILE_SHARE_READ, ctypes.byref(attributes), _CREATE_NEW,
                _FILE_ATTRIBUTE_NORMAL, None,
            )  # fmt: skip
        if handle == INVALID_HANDLE or not handle:
            _check(False, "CreateFile(segredo)")
        try:
            written = DWORD(0)
            data = value.hex().encode("ascii")
            _check(
                _kernel32.WriteFile(handle, data, len(data), ctypes.byref(written), None),
                "WriteFile(segredo)",
            )
            # Antes de fechar a gravação: não sobra um instante sem ninguém no arquivo.
            held = _kernel32.CreateFileW(
                str(path), _GENERIC_READ, _FILE_SHARE_ALL, None, _OPEN_EXISTING,
                _FILE_ATTRIBUTE_NORMAL, None,
            )  # fmt: skip
            if held == INVALID_HANDLE or not held:
                error = ctypes.get_last_error()
                _log.warning("sessão %d: chave sem leitura mantida (erro %s)", session, error)
                return None
            return int(held)
        finally:
            _kernel32.CloseHandle(handle)

    # --- cliente (agente do usuário) -----------------------------------------------------------

    def _open_pipe(name: str) -> Any:
        return _kernel32.CreateFileW(
            name, PIPE_CLIENT_ACCESS, 0, None, _OPEN_EXISTING, PIPE_CLIENT_FLAGS, None
        )

    def open_client(session: int, timeout_ms: int) -> PipeChannel:
        """Abre o pipe do ajudante e confere que é do SYSTEM e da mesma sessão (anti-impostor)
        antes de escrever qualquer byte; a conferência usa o próprio handle aberto."""
        name = pipe_name(session)
        handle = _open_pipe(name)
        if handle == INVALID_HANDLE and ctypes.get_last_error() == _ERROR_PIPE_BUSY:
            _kernel32.WaitNamedPipeW(name, timeout_ms)
            handle = _open_pipe(name)
        if handle == INVALID_HANDLE or not handle:
            _check(False, "abrir o pipe do ajudante")
        channel = PipeChannel(int(handle))
        try:
            owner = ctypes.c_void_p()
            descriptor = ctypes.c_void_p()
            status = _advapi32.GetSecurityInfo(
                handle, _SE_KERNEL_OBJECT, _OWNER_INFO, ctypes.byref(owner), None, None, None,
                ctypes.byref(descriptor),
            )  # fmt: skip
            if status:
                raise OSError(status, "GetSecurityInfo(pipe)")
            try:
                owner_sid = _sid_text(owner.value)
            finally:
                _kernel32.LocalFree(descriptor)
            server_session = DWORD(NO_SESSION)
            _kernel32.GetNamedPipeServerSessionId(handle, ctypes.byref(server_session))
            if owner_sid != SYSTEM_SID or server_session.value != session:
                raise PermissionError("pipe do ajudante não é do SYSTEM desta sessão")
        except BaseException:
            channel.close()
            raise
        return channel

    def read_secret(session: int, folder: Path | None = None) -> bytes:
        """O segredo mais novo da sessão: um anterior ainda na pasta já não vale."""
        found = secret_files(session, folder)
        path = found[-1][1] if found else secret_path(session, folder)
        text = path.read_text(encoding="ascii").strip()
        value = bytes.fromhex(text)
        if len(value) != SECRET_BYTES:
            raise ValueError("segredo fora do tamanho")
        return value
