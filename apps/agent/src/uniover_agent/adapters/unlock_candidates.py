"""Os valores que este PC precisa fixar para a trava da tela de bloqueio (ADR 0042).

A API entrega ao token deste agente o identificador do PC e as chaves públicas, só como candidatos:
quem os confere é a janela elevada, com o código que a pessoa lê no celular. O agente nunca pede,
recebe nem registra esse código.
"""

import asyncio
import hashlib
import re
import tomllib
from base64 import b64decode, b64encode
from binascii import Error as Base64Error
from dataclasses import dataclass
from http import HTTPStatus
from typing import TYPE_CHECKING, Final

from pydantic import Field, ValidationError

from uniover_agent.config import ConfigError, Settings, require_api_url

if TYPE_CHECKING:
    import httpx

    from uniover_agent.adapters.secure_desktop_client import Opener

# A regra da API (AgentSlug) e a de `unlock-trust.ps1`.
_DEVICE: Final = re.compile(r"[a-z0-9][a-z0-9-]{1,38}[a-z0-9]")
_KEY_BYTES: Final = 32
_MAX_KEYS: Final = 2
_UNEXPECTED: Final = "resposta da API fora do esperado"
# Em `runtime`, do agente para o ícone da bandeja: o nome da mudança que pede para ligar a trava
# de novo (`lock_change`), `LOCK_UP_TO_DATE` ou `LOCK_OFF` (desligada, e o servidor a oferece). Sem
# o arquivo, o servidor não a oferece ou ninguém perguntou ainda.
LOCK_CHANGE_FILE: Final = "unlock-change"
LOCK_UP_TO_DATE: Final = "ok"
LOCK_OFF: Final = "off"


class UnlockSettings(Settings):
    """Os ajustes da trava, lidos do mesmo `agent.toml` e das mesmas variáveis `UNIOVER_*`."""

    # Quanto esperar pelos candidatos (a API grátis dorme; sem resposta, nada muda no PC).
    unlock_request_timeout_seconds: float = Field(default=60.0, gt=0, le=600)
    # A conferência do que o PC fixou: a primeira espera a rede e o ajudante do logon.
    unlock_check_start_seconds: float = Field(default=60.0, ge=0, le=3600)
    unlock_check_interval_seconds: float = Field(default=900.0, ge=60, le=86400)


class UnlockCandidatesError(Exception):
    """Sem candidatos; a mensagem já é para a pessoa e não repete nenhum valor recebido."""


@dataclass(frozen=True, slots=True)
class UnlockCandidates:
    device: str
    keys: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class PinnedLock:
    """O que o ajudante no ar diz ter fixado: só nomes, nunca as chaves."""

    # `None`: ajudante anterior a este campo.
    device: str | None
    # Vazio: trava desligada (ou que recusa toda prova).
    key_ids: tuple[str, ...]


def _canonical(key: object) -> bool:
    if not isinstance(key, str):
        return False
    try:
        raw = b64decode(key, validate=True)
    except Base64Error, ValueError:
        return False
    return len(raw) == _KEY_BYTES and b64encode(raw).decode() == key


def parse_candidates(data: object) -> UnlockCandidates:
    """Só o formato exato passa: estes valores viram argumentos de um passo com elevação."""
    device = data.get("device") if isinstance(data, dict) else None
    keys = data.get("keys") if isinstance(data, dict) else None
    if not isinstance(device, str) or not _DEVICE.fullmatch(device):
        raise UnlockCandidatesError(_UNEXPECTED)
    if not isinstance(keys, list) or not 1 <= len(keys) <= _MAX_KEYS:
        raise UnlockCandidatesError(_UNEXPECTED)
    if not all(_canonical(key) for key in keys):
        raise UnlockCandidatesError(_UNEXPECTED)
    return UnlockCandidates(device, tuple(dict.fromkeys(keys)))


async def fetch_candidates(
    settings: UnlockSettings, token: str, *, transport: httpx.AsyncBaseTransport | None = None
) -> UnlockCandidates | None:
    """Os candidatos deste PC; `None` com o recurso desligado no servidor (404)."""
    import httpx  # noqa: PLC0415 - o serviço importa este módulo e não usa rede

    from uniover_agent.adapters.ssl_contexts import ssl_contexts  # noqa: PLC0415

    base = require_api_url(settings)
    url = f"{base}/api/v1/devices/agents/{settings.agent_id}/unlock-candidates"
    headers = {"Authorization": f"Bearer {token}", "User-Agent": "uniover-agent"}
    limit = settings.unlock_request_timeout_seconds
    try:
        verify = await ssl_contexts.verified() if url.startswith("https:") else True
        async with (
            asyncio.timeout(limit),
            httpx.AsyncClient(timeout=limit, verify=verify, transport=transport) as client,
        ):
            response = await client.get(url, headers=headers)
    except (httpx.HTTPError, TimeoutError) as exc:
        raise UnlockCandidatesError(f"a API não respondeu ({type(exc).__name__})") from None
    if response.status_code == HTTPStatus.NOT_FOUND:
        return None
    if response.status_code != HTTPStatus.OK:
        raise UnlockCandidatesError(f"a API recusou o pedido (HTTP {response.status_code})")
    try:
        data = response.json()
    except ValueError:
        raise UnlockCandidatesError(_UNEXPECTED) from None
    return parse_candidates(data)


async def load_candidates() -> UnlockCandidates | None:
    """Os candidatos com a configuração e o token deste PC."""
    from uniover_agent.adapters import secret_store_keyring as vault  # noqa: PLC0415

    try:
        settings = UnlockSettings()
        token = vault.KeyringSecretStore().get(settings.agent_id) if settings.agent_id else None
        if not token:
            raise UnlockCandidatesError("este PC ainda não está pareado")
        return await fetch_candidates(settings, token)
    except ValidationError, tomllib.TOMLDecodeError, UnicodeDecodeError:
        # A mensagem original traz o conteúdo do arquivo, que pode ter segredo.
        raise UnlockCandidatesError("configuração inválida") from None
    except (ConfigError, vault.SecretStoreError) as exc:
        raise UnlockCandidatesError(str(exc)) from None


def read_pinned(opener: Opener | None = None) -> PinnedLock | None:
    """O que o ajudante fixou, pelo `hello` de uma conexão à parte; `None` sem resposta dele."""
    from uniover_agent.adapters import secure_desktop_client as bridge  # noqa: PLC0415
    from uniover_agent.core.pc import secure_desktop as pipe  # noqa: PLC0415

    try:
        channel, secret = (opener or bridge._win32_opener())()
    except Exception:  # sem serviço, sem segredo da sessão ou fora do Windows
        return None
    try:
        channel.write(pipe.encode_message(pipe.hello_message(secret)))
        reply, _body = pipe.read_message(channel.read_exact)
    except EOFError, OSError, pipe.ProtocolError:
        return None
    finally:
        channel.close()
    if not reply.get("ok"):
        return None
    device = reply.get("device")
    known = isinstance(device, str) and _DEVICE.fullmatch(device)
    return PinnedLock(device if known else None, bridge._loaded_keys(reply))


def lock_change(pinned: PinnedLock, candidates: UnlockCandidates) -> str:
    """O nome da diferença que pede para ligar a trava de novo, ou `LOCK_UP_TO_DATE`. Uma chave
    nova no servidor, com a fixada ainda oferecida, não é diferença."""
    from cryptography.hazmat.primitives.asymmetric.ed25519 import (  # noqa: PLC0415
        Ed25519PublicKey,
    )

    from uniover_agent.core.pc.unlock_gate import key_id  # noqa: PLC0415

    offered = {key_id(Ed25519PublicKey.from_public_bytes(b64decode(k))) for k in candidates.keys}
    parts = sorted(set(pinned.key_ids) - offered)
    if pinned.device not in {None, candidates.device}:
        parts += [f"{pinned.device} {candidates.device}"]
    return hashlib.sha256("\n".join(parts).encode()).hexdigest() if parts else LOCK_UP_TO_DATE
