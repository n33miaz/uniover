r"""Arquivos do serviço de presença e a cifra do token (DPAPI com escopo de máquina).

Em `%ProgramData%\UniOver\presence`, pasta que o passo com elevação cria com ACL só do serviço
(`NT SERVICE\UniOverPresence`, leitura) e dos administradores:

- `presence.json`: `api_url` e `agent_id` (nada secreto) e os ritmos opcionais;
- `token.bin`: o token de presença cifrado com DPAPI de máquina. O DPAPI de máquina deixa qualquer
  processo do PC decifrar: quem protege o arquivo é a ACL. A cifra evita que o token apareça em
  texto claro numa cópia de disco ou num backup;
- `logs\presence.log`: o registro do serviço (o serviço só escreve aqui).

O arquivo de passagem (do processo do usuário para o passo com elevação) leva o mesmo blob cifrado,
numa pasta nova, só do usuário, apagada logo depois.
"""

import ctypes
import json
import os
import re
import sys
import tempfile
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
_SLUG: Final = re.compile(r"^[a-z0-9][a-z0-9-]*$")
_SLUG_MAX: Final = 64
_TOKEN: Final = re.compile(r"^uo_prs_[A-Za-z0-9_-]{43}$")
_MAX_TOKEN_FILE: Final = 4096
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
    parts = urlsplit(api_url)
    allowed = {"https", "http"} if allow_insecure else {"https"}
    if parts.scheme not in allowed or not parts.hostname:
        raise PresenceConfigError("api_url precisa ser um endereço https completo")
    if parts.scheme == "http" and not is_loopback_host(parts.hostname):
        raise PresenceConfigError("api_url com http só vale para a API local")
    if not isinstance(agent_id, str) or len(agent_id) > _SLUG_MAX or not _SLUG.match(agent_id):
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
    return token if _TOKEN.match(token) else None


class TempHandoffStore:
    """Implementa `HandoffStore`: uma pasta nova em `%TEMP%` (só do usuário e dos administradores,
    pela ACL do perfil) com um arquivo só, apagados um a um depois do passo elevado."""

    def write(self, blob: bytes) -> Path:
        folder = Path(tempfile.mkdtemp(prefix="uniover-presence-"))
        path = folder / "handoff.bin"
        try:
            path.write_bytes(blob)
        except BaseException:
            # Sem caminho devolvido ninguém mais apagaria: a pasta e o blob pela metade saem aqui.
            self.discard(path)
            raise
        return path

    def discard(self, path: Path) -> None:
        path.unlink(missing_ok=True)
        try:
            path.parent.rmdir()
        except OSError:
            # Pasta com algo inesperado: fica (nunca se apaga o que não foi criado aqui).
            return
