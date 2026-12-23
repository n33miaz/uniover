"""Roda o script do PowerShell do serviço de presença com elevação (UAC), sem janela.

`ShellExecuteExW` com o verbo `runas` mostra o pedido do UAC; o PowerShell sobe oculto e o processo
do usuário espera ele terminar. Recusar o UAC dá `ERROR_CANCELLED` (1223): nada rodou e nada mudou.

Antes do UAC o script e cada pasta acima dele são conferidos: nenhum link no caminho e nenhum outro
usuário comum deste PC consegue alterar o script ou trocar uma pasta acima dele. Sem isso, quem
pudesse mexer ali rodaria o próprio código como administrador assim que o dono aceitasse o UAC.
"""

import ctypes
import logging
import os
import stat
import subprocess
import sys
from collections.abc import Callable, Sequence
from ctypes import wintypes
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from uniover_agent.adapters import elevated_inputs
from uniover_agent.ports.presence import ElevationResult

_SEE_MASK_NOCLOSEPROCESS: Final = 0x00000040
_SEE_MASK_NOASYNC: Final = 0x00000100
_SW_HIDE: Final = 0
_ERROR_CANCELLED: Final = 1223
# O passo elevado baixa o Python e instala as dependências: pode levar minutos numa rede lenta.
_WAIT_MS: Final = 30 * 60 * 1000
_WAIT_TIMEOUT: Final = 0x00000102
_MAX_PATH: Final = 260

_log = logging.getLogger(__name__)

# Quem pode mexer no script sem risco: a própria conta (que pediu a instalação), os Administradores,
# o SYSTEM e o TrustedInstaller (SID fixo do serviço, sem depender do nome traduzido).
_ADMINS: Final = "S-1-5-32-544"
_SYSTEM: Final = "S-1-5-18"
_TRUSTED_INSTALLER: Final = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"
_EVERYONE: Final = "S-1-1-0"
# OWNER RIGHTS: a regra só vale para quem é dono do objeto, então só é segura com dono confiável.
_OWNER_RIGHTS: Final = "S-1-3-4"
_CAPABILITY_AUTHORITY: Final = "S-1-15-"
_GENERIC_ALL: Final = 0x10000000
# Numa pasta acima, só o que deixa trocar o que já está dentro dela: apagar dentro, apagar, trocar a
# ACL ou o dono (e os genéricos). Criar uma pasta nova ao lado não troca nada (a raiz do disco dá
# isso a Usuários autenticados).
_SWAP_RIGHTS: Final = 0x40 | 0x10000 | 0x40000 | 0x80000 | 0x40000000 | _GENERIC_ALL
# No script, também gravar, anexar e gravar atributos estendidos.
_WRITE_RIGHTS: Final = _SWAP_RIGHTS | 0x2 | 0x4 | 0x10
_SE_FILE_OBJECT: Final = 1
_OWNER_AND_DACL: Final = 0x1 | 0x4
_INHERIT_ONLY_ACE: Final = 0x08
# ACCESS_ALLOWED e ACCESS_ALLOWED_CALLBACK: o SID vem logo após a máscara.
_ALLOWED_ACES: Final = frozenset({0, 9})
_DENIED_ACES: Final = frozenset({1, 6, 10, 12})
_TOKEN_QUERY: Final = 0x0008
_TOKEN_USER: Final = 1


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
    """O PowerShell do próprio Windows, por caminho absoluto (nunca o do `PATH` nem o que o
    ambiente indicar). `OSError` se o Windows não informar a pasta do sistema."""
    return _system_directory() / "WindowsPowerShell" / "v1.0" / "powershell.exe"


def _system_directory() -> Path:
    if sys.platform != "win32":
        return Path(r"C:\Windows\System32")  # fora do Windows nada é elevado
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.GetSystemDirectoryW.argtypes = (wintypes.LPWSTR, wintypes.UINT)
    kernel.GetSystemDirectoryW.restype = wintypes.UINT
    buffer = ctypes.create_unicode_buffer(_MAX_PATH)
    length = kernel.GetSystemDirectoryW(buffer, _MAX_PATH)
    if not 0 < length < _MAX_PATH:  # 0: falhou; do tamanho do buffer para cima: não coube
        raise OSError("o Windows não informou a pasta do sistema")
    return Path(buffer.value)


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


@dataclass(frozen=True)
class PathSecurity:
    """O que importa de um caminho: se é link, o dono e as regras de permitir que valem nele mesmo
    (as só de herança não contam), cada uma como (SID, máscara)."""

    reparse: bool
    owner: str
    grants: tuple[tuple[str, int], ...]


@dataclass(frozen=True)
class PathRule:
    """Exigência de um nível do caminho: só `trusted` pode ser dono ou ter algum de `rights`. Com
    `allow_capabilities`, as regras para SIDs de pacote e de capacidade não contam."""

    trusted: frozenset[str]
    rights: int
    allow_capabilities: bool = False


def script_refusal(script: Path) -> str | None:
    """Por que o script não pode subir com elevação, ou `None` se só a própria conta, os
    Administradores, o SYSTEM e o TrustedInstaller conseguem alterá-lo ou trocar uma pasta acima
    dele. Links nunca são seguidos: o caminho conferido é o que o PowerShell elevado abre."""
    target = Path(os.path.abspath(script))
    try:
        trusted = frozenset({_current_user_sid(), _ADMINS, _SYSTEM, _TRUSTED_INSTALLER})
        # O AppData\Local dá controle total a um SID de capacidade.
        rules = (
            PathRule(trusted, _WRITE_RIGHTS, allow_capabilities=True),
            PathRule(trusted, _SWAP_RIGHTS, allow_capabilities=True),
        )
        return path_refusal(target, rules)
    except OSError as exc:
        return f"não consegui ler as permissões de '{target}' ({exc})"


def scripts_refusal(
    script: Path,
    loaded: Sequence[str] = (),
    check: Callable[[Path], str | None] | None = None,
) -> str | None:
    """A primeira recusa entre o script que sobe com elevação e os da mesma pasta que ele carrega
    ou instala (`loaded`), ou `None`. `check`: outra conferência no lugar de `script_refusal`."""
    others = (script.with_name(name) for name in loaded if name != script.name)
    refusals = ((check or script_refusal)(path) for path in (script, *others))
    return next((refusal for refusal in refusals if refusal is not None), None)


def is_link(entry: os.stat_result) -> bool:
    attributes = getattr(entry, "st_file_attributes", 0)
    return stat.S_ISLNK(entry.st_mode) or bool(attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def first_link(target: Path) -> Path | None:
    """O primeiro link da raiz do disco até `target`, ou `None`. Para nele: nada atrás de um link é
    tocado. Levanta `FileNotFoundError` se, sem link antes, algum nível não existe."""
    target = Path(os.path.abspath(target))
    for path in (*reversed(target.parents), target):
        if is_link(os.lstat(path)):
            return path
    return None


def path_refusal(target: Path, rules: Sequence[PathRule]) -> str | None:
    """Por que `target` não é confiável, ou `None`. A primeira regra vale para ele, a seguinte para
    a pasta dele e assim por diante; a última vale também para todas as pastas acima. Nenhum nível
    pode ser link. Levanta `OSError` se não deu para ler as permissões de algum."""
    target = Path(os.path.abspath(target))
    try:
        link = first_link(target)
    except FileNotFoundError:  # sem link até ali; a leitura abaixo diz o que falta
        link = None
    if link is not None:
        return f"'{link}' é um link"
    chain = [(path, _read_security(path)) for path in (target, *target.parents)]
    for path, security in chain:
        if security.reparse:
            return f"'{path}' é um link"
    for index, (path, security) in enumerate(chain):
        rule = rules[min(index, len(rules) - 1)]
        if security.owner not in rule.trusted:
            return f"'{path}' tem como dono outra conta ({security.owner})"
        for sid, mask in security.grants:
            if sid == _OWNER_RIGHTS:  # o dono, já conferido
                continue
            if rule.allow_capabilities and _is_capability(sid):
                continue
            if sid not in rule.trusted and mask & rule.rights:
                return f"'{path}' pode ser alterada por {sid} (direitos {mask:#x})"
    return None


def _is_capability(sid: str) -> bool:
    """SIDs de pacote e de capacidade (autoridade 15): só existem em processos de pacote e não
    dão acesso a outra conta sozinhos."""
    return sid.startswith(_CAPABILITY_AUTHORITY)


def _sid_text(sid: int) -> str:
    advapi = ctypes.WinDLL("advapi32", use_last_error=True)
    advapi.ConvertSidToStringSidW.argtypes = (ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p))
    advapi.ConvertSidToStringSidW.restype = wintypes.BOOL
    text = ctypes.c_void_p()
    if not advapi.ConvertSidToStringSidW(sid, ctypes.byref(text)):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        return ctypes.wstring_at(text.value) if text.value else ""
    finally:
        ctypes.windll.kernel32.LocalFree(text)


def _current_user_sid() -> str:
    """O SID da conta deste processo (a que pediu a instalação)."""
    advapi = ctypes.WinDLL("advapi32", use_last_error=True)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    advapi.OpenProcessToken.argtypes = (
        wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE)
    )  # fmt: skip
    advapi.OpenProcessToken.restype = wintypes.BOOL
    advapi.GetTokenInformation.argtypes = (
        wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
    )  # fmt: skip
    advapi.GetTokenInformation.restype = wintypes.BOOL
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    token = wintypes.HANDLE()
    if not advapi.OpenProcessToken(kernel.GetCurrentProcess(), _TOKEN_QUERY, ctypes.byref(token)):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        size = wintypes.DWORD()
        advapi.GetTokenInformation(token, _TOKEN_USER, None, 0, ctypes.byref(size))
        buffer = ctypes.create_string_buffer(size.value)
        if not advapi.GetTokenInformation(token, _TOKEN_USER, buffer, size, ctypes.byref(size)):
            raise ctypes.WinError(ctypes.get_last_error())
        sid = ctypes.c_void_p.from_buffer(buffer).value  # TOKEN_USER começa pelo ponteiro do SID
        if not sid:
            raise OSError("o token não trouxe o SID da conta")
        return _sid_text(sid)
    finally:
        kernel.CloseHandle(token)


class _AceHeader(ctypes.Structure):
    _fields_ = (
        ("AceType", ctypes.c_ubyte),
        ("AceFlags", ctypes.c_ubyte),
        ("AceSize", wintypes.WORD),
    )


class _Acl(ctypes.Structure):
    _fields_ = (
        ("AclRevision", ctypes.c_ubyte),
        ("Sbz1", ctypes.c_ubyte),
        ("AclSize", wintypes.WORD),
        ("AceCount", wintypes.WORD),
        ("Sbz2", wintypes.WORD),
    )


def _read_security(path: Path) -> PathSecurity:
    """O dono, as regras de permitir e o atributo de link do caminho. De um link, só o atributo: o
    `GetNamedSecurityInfoW` o seguiria."""
    if is_link(os.lstat(path)):
        return PathSecurity(True, "", ())
    advapi = ctypes.WinDLL("advapi32", use_last_error=True)
    advapi.GetNamedSecurityInfoW.argtypes = (
        wintypes.LPCWSTR, ctypes.c_int, wintypes.DWORD, ctypes.POINTER(ctypes.c_void_p),
        ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p), ctypes.c_void_p,
        ctypes.POINTER(ctypes.c_void_p),
    )  # fmt: skip
    advapi.GetNamedSecurityInfoW.restype = wintypes.DWORD
    advapi.GetAce.argtypes = (ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(ctypes.c_void_p))
    advapi.GetAce.restype = wintypes.BOOL
    owner, dacl, descriptor = ctypes.c_void_p(), ctypes.c_void_p(), ctypes.c_void_p()
    error = advapi.GetNamedSecurityInfoW(
        str(path), _SE_FILE_OBJECT, _OWNER_AND_DACL,
        ctypes.byref(owner), None, ctypes.byref(dacl), None, ctypes.byref(descriptor),
    )  # fmt: skip
    if error:
        raise ctypes.WinError(error)
    try:
        if not owner.value:
            raise OSError(f"'{path}' sem dono legível")
        if not dacl.value:  # DACL nula: todos podem tudo
            grants: tuple[tuple[str, int], ...] = ((_EVERYONE, _GENERIC_ALL),)
        else:
            grants = _allowed(advapi, dacl.value)
        return PathSecurity(False, _sid_text(owner.value), grants)
    finally:
        ctypes.windll.kernel32.LocalFree(descriptor)


def _allowed(advapi: Any, dacl: int) -> tuple[tuple[str, int], ...]:
    """As regras de permitir que valem no próprio objeto. Um tipo de regra desconhecido conta como
    tudo liberado a um SID que ninguém confia (na dúvida, recusa)."""
    grants: list[tuple[str, int]] = []
    for index in range(_Acl.from_address(dacl).AceCount):
        ace = ctypes.c_void_p()
        if not advapi.GetAce(dacl, index, ctypes.byref(ace)) or not ace.value:
            raise ctypes.WinError(ctypes.get_last_error())
        header = _AceHeader.from_address(ace.value)
        if header.AceType in _DENIED_ACES or header.AceFlags & _INHERIT_ONLY_ACE:
            continue
        if header.AceType not in _ALLOWED_ACES:
            grants.append(("?", _GENERIC_ALL))
            continue
        mask = wintypes.DWORD.from_address(ace.value + ctypes.sizeof(_AceHeader)).value
        grants.append((_sid_text(ace.value + ctypes.sizeof(_AceHeader) + 4), mask))
    return tuple(grants)


class ShellElevator:
    """Implementa `Elevator` no Windows. `loaded`: os scripts da mesma pasta que o iniciado usa.
    Só cópias conferidas rodam elevadas; com `in_place`, o próprio script, que já tem de estar numa
    pasta em que só administradores escrevem."""

    def __init__(self, loaded: Sequence[str] = (), *, in_place: bool = False) -> None:
        self._loaded = tuple(loaded)
        self._in_place = in_place

    def _parameters(self, script: Path, arguments: list[str]) -> str:
        if self._in_place:
            return build_parameters(script, arguments)
        data = elevated_inputs.step_data(script, self._loaded, arguments)
        return elevated_inputs.pinned_parameters(data)

    def run(self, script: Path, arguments: list[str]) -> ElevationResult:
        if sys.platform != "win32":
            return ElevationResult("failed")
        refusal = scripts_refusal(script, self._loaded)
        if refusal is not None:
            _log.error("passo elevado recusado: %s", refusal)
            print(
                f"Não pedi a permissão de administrador: {refusal}. O script que sobe como "
                "administrador só pode ser alterado por esta conta, pelos Administradores e pelo "
                "sistema.",
                file=sys.stderr,
            )
            return ElevationResult("failed")
        try:
            powershell = powershell_path()
            parameters = self._parameters(script, arguments)
        except (OSError, elevated_inputs.InputsError) as failure:
            _log.error("passo elevado recusado: %s", failure)
            print(f"Não pedi a permissão de administrador: {failure}.", file=sys.stderr)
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
        info.lpFile = str(powershell)
        info.lpParameters = parameters
        info.lpDirectory = str(powershell.parent)
        info.nShow = _SW_HIDE
        if not shell.ShellExecuteExW(ctypes.byref(info)):
            error = ctypes.get_last_error()
            cancelled = error == _ERROR_CANCELLED
            return ElevationResult("cancelled") if cancelled else ElevationResult("failed", error)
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
