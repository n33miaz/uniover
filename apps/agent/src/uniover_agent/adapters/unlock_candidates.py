"""Os valores que este PC precisa fixar para a trava da tela de bloqueio (ADR 0042).

A API entrega ao token deste agente o identificador do PC e as chaves públicas, só como candidatos:
quem os confere é a janela elevada, com o código que a pessoa lê no celular. O agente nunca pede,
recebe nem registra esse código.
"""

import asyncio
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

# A regra da API (AgentSlug) e a de `unlock-trust.ps1`.
_DEVICE: Final = re.compile(r"[a-z0-9][a-z0-9-]{1,38}[a-z0-9]")
_KEY_BYTES: Final = 32
_MAX_KEYS: Final = 2
_UNEXPECTED: Final = "resposta da API fora do esperado"


class UnlockSettings(Settings):
    """Os ajustes da trava, lidos do mesmo `agent.toml` e das mesmas variáveis `UNIOVER_*`."""

    # Quanto esperar pelos candidatos (a API grátis dorme; sem resposta, nada muda no PC).
    unlock_request_timeout_seconds: float = Field(default=60.0, gt=0, le=600)


class UnlockCandidatesError(Exception):
    """Sem candidatos; a mensagem já é para a pessoa e não repete nenhum valor recebido."""


@dataclass(frozen=True, slots=True)
class UnlockCandidates:
    device: str
    keys: tuple[str, ...]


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
