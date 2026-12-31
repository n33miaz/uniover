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
import time
from collections.abc import Callable, Iterator, Mapping, Sequence
from ctypes import wintypes
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from uniover_agent.adapters.secure_desktop_worker import DesktopWorker as DesktopWorker  # noqa: PLC0414
from uniover_agent.core.pc.prelogon import PRELOGON_SID, MonitorRow, SessionReading
from uniover_agent.core.pc.secure_desktop import (
    NO_SESSION,
    SECRET_BYTES,
    CaptureRequest,
    InputEvent,
    PeerFacts,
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
# O do ajudante da tela de entrada: o agente do usuário nunca o confunde com o dele.
PRELOGON_PIPE_PREFIX: Final = r"\\.\pipe\UniOverDesktopPrelogon-"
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


def uptime_seconds() -> float:
    """Há quanto tempo o PC ligou, para o registro da partida."""
    if sys.platform != "win32":
        return time.monotonic()
    ticks = ctypes.WinDLL("kernel32").GetTickCount64
    ticks.restype = ctypes.c_ulonglong
    return int(ticks()) / 1000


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


def prelogon_pipe_name(session: int) -> str:
    return f"{PRELOGON_PIPE_PREFIX}{int(session)}"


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


# --- ajudante: entrada e captura --------------------------------------------------


def to_raw(event: InputEvent) -> Any:
    from uniover_agent.adapters.pc_inputs import RawInput  # noqa: PLC0415

    return RawInput(event.kind, event.flags, event.dx, event.dy, event.data, event.vk, event.scan)


def send_events(
    events: Sequence[InputEvent],
    hold: Callable[[], contextlib.AbstractContextManager[None]] | None = None,
) -> int:
    from uniover_agent.adapters.pc_windows import PartialSendError, _send_input  # noqa: PLC0415

    try:
        _send_input([to_raw(event) for event in events], hold)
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
    from uniover_agent.adapters.secure_desktop_win32 import BOOL as BOOL  # noqa: PLC0414
    from uniover_agent.adapters.secure_desktop_win32 import DWORD as DWORD  # noqa: PLC0414
    from uniover_agent.adapters.secure_desktop_win32 import HANDLE as HANDLE  # noqa: PLC0414
    from uniover_agent.adapters.secure_desktop_win32 import INVALID_HANDLE as INVALID_HANDLE  # noqa: PLC0414
    from uniover_agent.adapters.secure_desktop_win32 import _advapi32 as _advapi32  # noqa: PLC0414
    from uniover_agent.adapters.secure_desktop_win32 import _BitmapHeader as _BitmapHeader  # noqa: PLC0414
    from uniover_agent.adapters.secure_desktop_win32 import _ExtendedLimit as _ExtendedLimit  # noqa: PLC0414
    from uniover_agent.adapters.secure_desktop_win32 import _gdi32 as _gdi32  # noqa: PLC0414
    from uniover_agent.adapters.secure_desktop_win32 import _kernel32 as _kernel32  # noqa: PLC0414
    from uniover_agent.adapters.secure_desktop_win32 import _Luid as _Luid  # noqa: PLC0414
    from uniover_agent.adapters.secure_desktop_win32 import _LuidAttributes as _LuidAttributes  # noqa: PLC0414
    from uniover_agent.adapters.secure_desktop_win32 import (
        _ProcessInformation as _ProcessInformation,  # noqa: PLC0414
    )
    from uniover_agent.adapters.secure_desktop_win32 import (
        _SecurityAttributes as _SecurityAttributes,  # noqa: PLC0414
    )
    from uniover_agent.adapters.secure_desktop_win32 import _SessionInfo as _SessionInfo  # noqa: PLC0414
    from uniover_agent.adapters.secure_desktop_win32 import _StartupInfo as _StartupInfo  # noqa: PLC0414
    from uniover_agent.adapters.secure_desktop_win32 import _user32 as _user32  # noqa: PLC0414
    from uniover_agent.adapters.secure_desktop_win32 import _wtsapi32 as _wtsapi32  # noqa: PLC0414

    _WTS_USER_NAME: Final = 5
    _SERVICES_SESSION: Final = 0
    _TOKEN_QUERY: Final = 0x0008
    _TOKEN_USER: Final = 1
    _TOKEN_GROUPS: Final = 2
    _GROUP_ENABLED: Final = 0x4
    _GROUP_DENY_ONLY: Final = 0x10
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

    def monitor_rows() -> list[MonitorRow]:
        """Os monitores em pixels físicos, na ordem do Windows. O principal é o da origem (0, 0)."""
        found: list[MonitorRow] = []

        def visit(_monitor: int, _dc: int, area: Any, _data: int) -> bool:
            box = area.contents
            size = box.right - box.left, box.bottom - box.top
            found.append((len(found) + 1, box.left, box.top, *size, (box.left, box.top) == (0, 0)))
            return True

        callback = ctypes.WINFUNCTYPE(
            BOOL, HANDLE, HANDLE, ctypes.POINTER(wintypes.RECT), wintypes.LPARAM
        )
        enumerate_monitors = _user32.EnumDisplayMonitors
        enumerate_monitors.argtypes = (HANDLE, ctypes.c_void_p, callback, wintypes.LPARAM)
        enumerate_monitors.restype = BOOL
        _check(enumerate_monitors(None, None, callback(visit), 0), "EnumDisplayMonitors")
        return found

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

    class _SidAttributes(ctypes.Structure):
        _fields_ = (("Sid", ctypes.c_void_p), ("Attributes", DWORD))

    def token_has_group(token: Any, sid: str) -> bool:
        """`sid` está entre os grupos ligados do token? A identidade de um serviço é um deles."""
        buffer = _token_info(token, _TOKEN_GROUPS)
        count = DWORD.from_buffer(buffer).value
        # `TOKEN_GROUPS`: a contagem e, no alinhamento de um ponteiro, as entradas.
        groups = (_SidAttributes * count).from_buffer(buffer, ctypes.sizeof(ctypes.c_void_p))
        enabled = _GROUP_ENABLED
        mask = _GROUP_ENABLED | _GROUP_DENY_ONLY
        return any(g.Attributes & mask == enabled and _sid_text(g.Sid) == sid for g in groups)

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
            # O handle é síncrono: uma consulta feita durante a leitura espera por ela, e depois de
            # fechado o número pode ser de outro. Sob a tranca, a consulta só corre fora dos dois.
            self._use = threading.Lock()
            self._moving = False
            self._closed = False

        @contextlib.contextmanager
        def _transfer(self) -> Iterator[None]:
            with self._use:
                self._moving = True
            try:
                yield
            finally:
                with self._use:
                    self._moving = False

        def read_exact(self, size: int) -> bytes:
            out = bytearray()
            buffer = ctypes.create_string_buffer(min(max(size, 1), 1 << 20))
            while len(out) < size:
                want = min(size - len(out), len(buffer))
                got = DWORD(0)
                with self._transfer():
                    done = _kernel32.ReadFile(self.handle, buffer, want, ctypes.byref(got), None)
                if not done:
                    raise EOFError
                if got.value == 0:
                    raise EOFError
                out += buffer.raw[: got.value]
            return bytes(out)

        def write(self, data: bytes, allowed: Callable[[], bool] | None = None) -> None:
            """`allowed`: conferido antes de cada parte; se não vale mais, o resto não sai e quem
            chama fecha o canal, que ficou no meio de um quadro."""
            view = memoryview(data)
            while view:
                if allowed is not None and not allowed():
                    raise EOFError
                chunk = bytes(view[: 1 << 20])
                sent = DWORD(0)
                with self._transfer():
                    done = _kernel32.WriteFile(
                        self.handle, chunk, len(chunk), ctypes.byref(sent), None
                    )
                if not done:
                    raise EOFError
                view = view[sent.value :]

        def connected(self) -> bool:
            """O outro lado ainda não fechou? Não lê nem espera: `False` também se este lado já
            fechou ou se há uma leitura ou escrita em curso, quando quem pergunta é um trabalho
            cujo pedido já terminou."""
            with self._use:
                if self._closed or self._moving:
                    return False
                return bool(_kernel32.PeekNamedPipe(self.handle, None, 0, None, None, None))

        def cancel(self) -> None:
            """De outra thread: a leitura ou a escrita em curso termina com `EOFError`."""
            _kernel32.CancelIoEx(self.handle, None)

        def close(self) -> None:
            with self._use:
                if not self._closed:
                    self._closed = True
                    _kernel32.CloseHandle(self.handle)

    def create_pipe(session: int, user_sid: str, *, first: bool) -> int:
        open_mode, pipe_mode = pipe_modes(first=first)
        name = prelogon_pipe_name if user_sid == PRELOGON_SID else pipe_name
        with _security_attributes(pipe_sddl(user_sid)) as attributes:
            handle = _kernel32.CreateNamedPipeW(
                name(session),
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

    def client_facts(handle: int, service_sid: str | None = None) -> PeerFacts:
        """Quem conectou, pelo Windows e não pelo cliente; o que não deu para ler vira `None` ou
        `NO_SESSION` (e `admit_peer` recusa), com o código do erro no log. `service_sid`: também se
        o processo é o deste serviço."""
        pid = DWORD(0)
        session = DWORD(NO_SESSION)
        if not _kernel32.GetNamedPipeClientProcessId(handle, ctypes.byref(pid)):
            _log.warning("pid do cliente ilegível (erro %s)", ctypes.get_last_error())
            return PeerFacts(0, NO_SESSION, None, None)
        if not _kernel32.GetNamedPipeClientSessionId(handle, ctypes.byref(session)):
            _log.warning("sessão do cliente ilegível (erro %s)", ctypes.get_last_error())
            return PeerFacts(int(pid.value), NO_SESSION, None, None)
        user, integrity, service = None, None, False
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
                    service = service_sid is not None and token_has_group(token, service_sid)
                except OSError as exc:
                    _log.warning("token do cliente ilegível (erro %s)", exc.errno)
                finally:
                    _kernel32.CloseHandle(token)
        finally:
            _kernel32.CloseHandle(process)
        return PeerFacts(int(pid.value), int(session.value), user, integrity, service)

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

    def own_facts(service_sid: str) -> PeerFacts:
        """Este processo, lido do próprio token como `client_facts` lê o de quem conecta; o que não
        der para ler levanta `OSError`."""
        token = HANDLE()
        own = _kernel32.GetCurrentProcess()
        _check(
            _advapi32.OpenProcessToken(own, _TOKEN_QUERY, ctypes.byref(token)), "OpenProcessToken"
        )
        try:
            user, integrity = token_user_sid(token), token_integrity(token)
            service = token_has_group(token, service_sid)
        finally:
            _kernel32.CloseHandle(token)
        return PeerFacts(os.getpid(), own_session(), user, integrity, service)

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

    def open_client(session: int, timeout_ms: int, name: str | None = None) -> PipeChannel:
        """Abre o pipe do ajudante e confere que é do SYSTEM e da mesma sessão (anti-impostor)
        antes de escrever qualquer byte; a conferência usa o próprio handle aberto. `name`: o pipe
        do ajudante da tela de entrada."""
        name = name or pipe_name(session)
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
