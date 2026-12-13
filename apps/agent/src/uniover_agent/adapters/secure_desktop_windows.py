r"""Win32 da ponte do desktop seguro (ADR 0033), por `ctypes`: o lado do ajudante no pipe.

O pipe `\\.\pipe\UniOverDesktop-<sessão>` nasce com dono SYSTEM, DACL só com SYSTEM e o usuário da
sessão, a flag de primeira instância e a recusa de clientes remotos. Depois de conectar, o ajudante
lê pelo Windows quem está do outro lado (`client_facts`) e decide antes de ler qualquer byte
(`core.pc.secure_desktop.admit_peer`). O módulo importa fora do Windows (as partes puras).
"""

import contextlib
import ctypes
import logging
import re
import sys
from ctypes import wintypes
from typing import Any, Final

from uniover_agent.core.pc.secure_desktop import NO_SESSION, PeerFacts

_log = logging.getLogger(__name__)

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
# S-1-<autoridade>-<subautoridades>, só dígitos ASCII: nada que feche ou abra uma ACE no SDDL.
_SID: Final = re.compile(r"S-1-[0-9]{1,13}(?:-[0-9]{1,10}){1,15}")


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


if sys.platform == "win32":
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)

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

    _RW = (HANDLE, ctypes.c_void_p, DWORD, ctypes.POINTER(DWORD), ctypes.c_void_p)
    _sigs: list[tuple[Any, tuple[Any, ...], Any]] = [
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
    ]
    for _fn, _args, _res in _sigs:
        _fn.argtypes, _fn.restype = _args, _res

    _TOKEN_QUERY: Final = 0x0008
    _TOKEN_USER: Final = 1
    _TOKEN_INTEGRITY: Final = 25
    _PROCESS_QUERY_LIMITED: Final = 0x1000
    _ERROR_PIPE_CONNECTED: Final = 535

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
