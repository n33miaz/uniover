r"""Win32 da ponte do desktop seguro (#1036), por `ctypes`: o lançamento do ajudante e o pipe.

O serviço (LocalSystem) lança o ajudante na sessão do console com uma cópia do próprio token, só com
a sessão trocada e sem privilégios além de `HELPER_PRIVILEGES`, no desktop `winsta0\winlogon`, sem
janela, com ambiente mínimo e preso a um job que o mata quando o serviço cai (sem saída do job).

O pipe `\\.\pipe\UniOverDesktop-<sessão>` nasce com dono SYSTEM, DACL só com SYSTEM e o usuário da
sessão, a flag de primeira instância e a recusa de clientes remotos. Depois de conectar, o ajudante
lê pelo Windows quem está do outro lado (`client_facts`) e decide antes de ler qualquer byte
(`core.pc.secure_desktop.admit_peer`). O módulo importa fora do Windows (as partes puras).
"""

import contextlib
import ctypes
import logging
import os
import re
import sys
from collections.abc import Mapping, Sequence
from ctypes import wintypes
from dataclasses import dataclass
from pathlib import Path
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


if sys.platform == "win32":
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

    class _Luid(ctypes.Structure):
        _fields_ = (("LowPart", DWORD), ("HighPart", wintypes.LONG))

    class _LuidAttributes(ctypes.Structure):
        _fields_ = (("Luid", _Luid), ("Attributes", DWORD))

    _RW = (HANDLE, ctypes.c_void_p, DWORD, ctypes.POINTER(DWORD), ctypes.c_void_p)
    _V, _W = ctypes.c_void_p, wintypes.LPCWSTR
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
    ]
    for _fn, _args, _res in _sigs:
        _fn.argtypes, _fn.restype = _args, _res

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
