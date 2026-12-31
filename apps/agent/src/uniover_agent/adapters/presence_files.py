r"""Arquivos do serviço de presença e a cifra do token (DPAPI com escopo de máquina).

Em `%ProgramData%\UniOver\presence`, pasta que o passo com elevação cria com ACL só do serviço
(`NT SERVICE\UniOverPresence`, leitura) e dos administradores:

- `presence.json`: `api_url` e `agent_id` (nada secreto) e os ritmos opcionais;
- `token.bin`: o token de presença cifrado com DPAPI de máquina. O DPAPI de máquina deixa qualquer
  processo do PC decifrar: quem protege o arquivo é a ACL. A cifra evita que o token apareça em
  texto claro numa cópia de disco ou num backup;
- `logs\presence.log`: o registro do serviço (o serviço só escreve aqui).

O arquivo de passagem (do agente para o instalador) leva o mesmo blob cifrado, numa pasta nova, só
do usuário, dos administradores e do SYSTEM, apagada logo depois. Ao passo com elevação o blob chega
por um pipe (`presence_pipe.py`).
"""

import asyncio
import contextlib
import ctypes
import json
import logging
import os
import re
import secrets
import sys
import tempfile
import time
from collections.abc import Iterator
from ctypes import wintypes
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Final
from urllib.parse import urlsplit

from uniover_agent.config import is_loopback_host
from uniover_agent.core.presence_service import PresenceTimings

SERVICE_NAME: Final = "UniOverPresence"
CONFIG_FILE: Final = "presence.json"
TOKEN_FILE: Final = "token.bin"  # noqa: S105 - nome do arquivo, não o segredo
LOG_DIR: Final = "logs"
LOG_FILE: Final = "presence.log"
# Entropia fixa: um blob DPAPI de outro programa não se passa pelo token de presença.
_ENTROPY: Final = b"UniOver.Presence.v1"
_CRYPTPROTECT_UI_FORBIDDEN: Final = 0x1
_CRYPTPROTECT_LOCAL_MACHINE: Final = 0x4
_SLUG: Final = re.compile(r"[a-z0-9][a-z0-9-]*")
_SLUG_MAX: Final = 64
_TOKEN: Final = re.compile(r"uo_prs_[A-Za-z0-9_-]{43}")
_MAX_TOKEN_FILE: Final = 4096
_HANDOFF_PREFIX: Final = "uniover-presence-"
_log = logging.getLogger(__name__)
_TIMING_LIMITS: Final = {
    "report_seconds": (5.0, 300.0),
    "poll_seconds": (1.0, 60.0),
    "rejected_seconds": (60.0, 86400.0),
    "max_backoff_seconds": (5.0, 600.0),
}


class PresenceConfigError(Exception):
    """A configuração do serviço falta ou está fora do formato."""


def default_data_dir() -> Path:
    base = os.environ.get("PROGRAMDATA") or r"C:\ProgramData"
    return Path(base) / "UniOver" / "presence"


@dataclass(frozen=True, slots=True)
class PresenceConfig:
    api_url: str
    agent_id: str
    allow_insecure: bool = False
    timings: PresenceTimings = field(default_factory=PresenceTimings)


def parse_config(raw: dict[str, Any]) -> PresenceConfig:
    """Valida o `presence.json`. `https://` sempre; `http://` só com `allow_insecure` (testes) e
    com a API neste PC: o token de presença nunca sai em texto claro pela rede."""
    api_url = raw.get("api_url")
    agent_id = raw.get("agent_id")
    allow_insecure = raw.get("allow_insecure", False)
    if not isinstance(allow_insecure, bool):
        raise PresenceConfigError("allow_insecure precisa ser verdadeiro ou falso")
    if not isinstance(api_url, str):
        raise PresenceConfigError("falta api_url")
    try:  # a porta e o nome só são conferidos quando lidos: aqui, e não na hora de conectar
        parts = urlsplit(api_url)
        host, _port = parts.hostname or "", parts.port
        host.encode("idna")
    except ValueError:  # sem a causa: ela repete o valor
        raise PresenceConfigError("api_url fora do formato") from None
    allowed = {"https", "http"} if allow_insecure else {"https"}
    if parts.scheme not in allowed or not host:
        raise PresenceConfigError("api_url precisa ser um endereço https completo")
    if parts.scheme == "http" and not is_loopback_host(host):
        raise PresenceConfigError("api_url com http só vale para a API local")
    if not isinstance(agent_id, str) or len(agent_id) > _SLUG_MAX or not _SLUG.fullmatch(agent_id):
        raise PresenceConfigError("agent_id fora do formato")
    values: dict[str, float] = {}
    for key, (low, high) in _TIMING_LIMITS.items():
        value = raw.get(key)
        if value is None:
            continue
        if (
            isinstance(value, bool)
            or not isinstance(value, int | float)
            or not low <= value <= high
        ):
            raise PresenceConfigError(f"{key} precisa estar entre {low:g} e {high:g}")
        values[key] = float(value)
    return PresenceConfig(
        api_url=api_url.rstrip("/"),
        agent_id=agent_id,
        allow_insecure=allow_insecure,
        timings=PresenceTimings(**values),
    )


def load_config(data_dir: Path) -> PresenceConfig:
    try:
        raw = json.loads((data_dir / CONFIG_FILE).read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise PresenceConfigError("o serviço de presença não está configurado") from None
    except (OSError, ValueError) as exc:
        raise PresenceConfigError(
            f"não consegui ler a configuração ({type(exc).__name__})"
        ) from None
    if not isinstance(raw, dict):
        raise PresenceConfigError("configuração fora do formato")
    return parse_config(raw)


class _Blob(ctypes.Structure):
    _fields_ = (("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char)))


def _crypt32() -> Any:
    if sys.platform != "win32":
        raise OSError("DPAPI só existe no Windows")
    crypt = ctypes.WinDLL("crypt32", use_last_error=True)
    for name in ("CryptProtectData", "CryptUnprotectData"):
        function = getattr(crypt, name)
        function.argtypes = (
            ctypes.POINTER(_Blob),
            ctypes.c_void_p,
            ctypes.POINTER(_Blob),
            ctypes.c_void_p,
            ctypes.c_void_p,
            wintypes.DWORD,
            ctypes.POINTER(_Blob),
        )
        function.restype = wintypes.BOOL
    return crypt


def _call(name: str, data: bytes) -> bytes:
    crypt = _crypt32()
    source = ctypes.create_string_buffer(data, len(data))
    entropy = ctypes.create_string_buffer(_ENTROPY, len(_ENTROPY))
    blob_in = _Blob(len(data), ctypes.cast(source, ctypes.POINTER(ctypes.c_char)))
    blob_entropy = _Blob(len(_ENTROPY), ctypes.cast(entropy, ctypes.POINTER(ctypes.c_char)))
    blob_out = _Blob()
    flags = _CRYPTPROTECT_UI_FORBIDDEN | _CRYPTPROTECT_LOCAL_MACHINE
    ok = getattr(crypt, name)(
        ctypes.byref(blob_in),
        None,
        ctypes.byref(blob_entropy),
        None,
        None,
        flags,
        ctypes.byref(blob_out),
    )
    if not ok:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        return ctypes.string_at(blob_out.pbData, blob_out.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(blob_out.pbData)
        ctypes.memset(source, 0, len(data))


def seal(token: str) -> bytes:
    """Cifra o token com DPAPI de máquina (e a entropia fixa do UniOver)."""
    return _call("CryptProtectData", token.encode("ascii"))


def unseal(blob: bytes) -> str:
    return _call("CryptUnprotectData", blob).decode("ascii")


class DpapiSealer:
    """Implementa `HandoffSealer`."""

    def seal(self, token: str) -> bytes:
        return seal(token)


def read_token(data_dir: Path) -> str | None:
    """O token de presença, decifrado a cada conexão; `None` sem arquivo ou fora do formato.

    Nunca vai para log: quem chama só sabe se há token ou não."""
    path = data_dir / TOKEN_FILE
    try:
        blob = path.read_bytes()
    except OSError:
        return None
    if not blob or len(blob) > _MAX_TOKEN_FILE:
        return None
    try:
        token = unseal(blob)
    except OSError, UnicodeDecodeError:
        return None
    return token if _TOKEN.fullmatch(token) else None


class _SecurityAttributes(ctypes.Structure):
    _fields_ = (
        ("nLength", wintypes.DWORD),
        ("lpSecurityDescriptor", ctypes.c_void_p),
        ("bInheritHandle", wintypes.BOOL),
    )


def _security_api() -> tuple[Any, Any]:
    advapi = ctypes.WinDLL("advapi32", use_last_error=True)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    kernel.LocalFree.argtypes = (ctypes.c_void_p,)
    kernel.CreateDirectoryW.argtypes = (wintypes.LPCWSTR, ctypes.POINTER(_SecurityAttributes))
    kernel.CreateDirectoryW.restype = wintypes.BOOL
    advapi.OpenProcessToken.argtypes = (
        wintypes.HANDLE,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.HANDLE),
    )
    advapi.GetTokenInformation.argtypes = (
        wintypes.HANDLE,
        ctypes.c_int,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
    )
    advapi.ConvertSidToStringSidW.argtypes = (ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p))
    advapi.ConvertStringSecurityDescriptorToSecurityDescriptorW.argtypes = (
        wintypes.LPCWSTR,
        wintypes.DWORD,
        ctypes.POINTER(ctypes.c_void_p),
        ctypes.c_void_p,
    )
    return advapi, kernel


def _current_user_sid(advapi: Any, kernel: Any) -> str:
    token = wintypes.HANDLE()
    if not advapi.OpenProcessToken(kernel.GetCurrentProcess(), 0x8, ctypes.byref(token)):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        size = wintypes.DWORD(0)
        advapi.GetTokenInformation(token, 1, None, 0, ctypes.byref(size))  # TokenUser
        buffer = ctypes.create_string_buffer(size.value)
        if not advapi.GetTokenInformation(token, 1, buffer, size, ctypes.byref(size)):
            raise ctypes.WinError(ctypes.get_last_error())
    finally:
        kernel.CloseHandle(token)
    # TOKEN_USER começa com o ponteiro do SID do usuário.
    text = ctypes.c_void_p()
    if not advapi.ConvertSidToStringSidW(ctypes.c_void_p.from_buffer(buffer), ctypes.byref(text)):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        return ctypes.wstring_at(text.value or 0)
    finally:
        kernel.LocalFree(text)


@contextlib.contextmanager
def private_attributes() -> Iterator[_SecurityAttributes]:
    """A ACL protegida do usuário atual, dos administradores e do SYSTEM, para algo já nascer assim.

    Vai na criação (não depois): sem herdar o que o `%TEMP%` dá a outros SIDs nem por instantes."""
    advapi, kernel = _security_api()
    user = _current_user_sid(advapi, kernel)
    sddl = f"D:P(A;OICI;FA;;;{user})(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)"
    descriptor = ctypes.c_void_p()
    if not advapi.ConvertStringSecurityDescriptorToSecurityDescriptorW(
        sddl, 1, ctypes.byref(descriptor), None
    ):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        yield _SecurityAttributes(ctypes.sizeof(_SecurityAttributes), descriptor, False)
    finally:
        kernel.LocalFree(descriptor)


def _private_folder() -> Path:
    """Pasta nova já nascida com a ACL protegida (`private_attributes`)."""
    if sys.platform != "win32":
        return Path(tempfile.mkdtemp(prefix=_HANDOFF_PREFIX))
    _, kernel = _security_api()
    folder = Path(tempfile.gettempdir()) / (_HANDOFF_PREFIX + secrets.token_hex(16))
    with private_attributes() as attributes:
        if not kernel.CreateDirectoryW(str(folder), ctypes.byref(attributes)):
            raise ctypes.WinError(ctypes.get_last_error())
    return folder


def _in_event_loop() -> bool:
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return False
    return True


@dataclass(frozen=True, slots=True)
class TempHandoffStore:
    """Implementa `HandoffStore`: uma pasta nova em `%TEMP%` (só do usuário, dos administradores e
    do SYSTEM) com um arquivo só, para o instalador ler e apagar. O passo elevado nunca o vê."""

    unlink_attempts: int = 10
    unlink_pause_seconds: float = 0.05

    def __post_init__(self) -> None:
        if self.unlink_attempts < 1:
            raise ValueError("unlink_attempts precisa ser pelo menos 1")

    def write(self, blob: bytes) -> Path:
        path = _private_folder() / "handoff.bin"
        try:
            path.write_bytes(blob)
        except BaseException:
            # Sem caminho devolvido ninguém mais apagaria: a pasta e o blob pela metade saem aqui.
            self.discard(path)
            raise
        return path

    def discard(self, path: Path) -> None:
        # Nunca levanta: a instalação já terminou (bem ou mal) e um antivírus segurando o arquivo
        # não pode mudar o resultado dela.
        if not self._unlink(path):
            return
        try:
            path.parent.rmdir()
        except OSError:
            # Pasta com algo inesperado: fica (nunca se apaga o que não foi criado aqui).
            return

    def _unlink(self, path: Path) -> bool:
        # Dentro do laço de eventos nunca dorme (travaria o agente): as tentativas vêm seguidas.
        pause = not _in_event_loop()
        error: OSError | None = None
        for attempt in range(1, self.unlink_attempts + 1):
            try:
                path.unlink(missing_ok=True)
            except PermissionError as exc:
                # Antivírus ou indexador com o arquivo aberto: costuma soltar logo.
                error = exc
                if pause and attempt < self.unlink_attempts:
                    time.sleep(self.unlink_pause_seconds * attempt)
            except OSError as exc:
                error = exc
                break
            else:
                return True
        _log.warning("não consegui apagar a passagem do token (%s)", type(error).__name__)
        return False
