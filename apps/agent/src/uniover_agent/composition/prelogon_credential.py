"""A credencial do acesso antes do logon (ADR 0046), pedida antes do pedido de administrador.

Ela vai cifrada pela mesma passagem do token de presença, e os valores do passo levam só o nome
dela. Sem credencial, o serviço da tela de bloqueio é instalado do mesmo jeito e o acesso segue
desligado. Na API, a anterior vale até a nova ser usada: recusar o pedido não muda nada.
"""

import sys
import tomllib
from pathlib import Path
from typing import Final, Protocol

from pydantic import ValidationError

from uniover_agent.adapters.presence_files import DpapiSealer
from uniover_agent.adapters.presence_http import HttpPrelogonCredentialApi
from uniover_agent.config import ConfigError, Settings, require_api_url
from uniover_agent.ports.presence import HandoffSealer, HandoffStore, PresenceApiError

_HANDOFF: Final = "-PrelogonHandoff"


class CredentialApi(Protocol):
    async def issue(self, device_token: str) -> str: ...


class _NoCredentialError(Exception):
    """O motivo, já para a pessoa e sem nenhum valor recebido."""


async def request(
    store: HandoffStore, *, api: CredentialApi | None = None, sealer: HandoffSealer | None = None
) -> tuple[str, ...]:
    """Os argumentos de `install-desktop.ps1`; vazio, com o motivo na saída de erro, sem credencial.
    Quem chama desfaz a passagem com `discard`."""
    try:
        return await _request(store, api, sealer or DpapiSealer())
    except (_NoCredentialError, PresenceApiError) as exc:
        reason = str(exc)
    print(f"O acesso antes de entrar no Windows segue desligado: {reason}.", file=sys.stderr)
    return ()


def discard(store: HandoffStore, values: tuple[str, ...]) -> None:
    if values:
        store.discard(Path(values[values.index(_HANDOFF) + 1]))


async def _request(
    store: HandoffStore, api: CredentialApi | None, sealer: HandoffSealer
) -> tuple[str, ...]:
    url, agent_id, device_token = _pc()
    credential = await (api or HttpPrelogonCredentialApi(url)).issue(device_token)
    try:
        path = store.write(sealer.seal(credential))
    except OSError as exc:
        name = type(exc).__name__
        raise _NoCredentialError(f"não consegui preparar a passagem dele ({name})") from None
    return (_HANDOFF, str(path), "-PrelogonApi", url, "-PrelogonAgent", agent_id)


def _pc() -> tuple[str, str, str]:
    from uniover_agent.adapters import secret_store_keyring as vault  # noqa: PLC0415

    try:
        settings = Settings()
        agent_id = settings.agent_id
        token = vault.KeyringSecretStore().get(agent_id) if agent_id else None
        if not agent_id or not token:
            raise _NoCredentialError("este PC ainda não está pareado")
        url = require_api_url(settings)
    except ValidationError, tomllib.TOMLDecodeError, UnicodeDecodeError:
        # A mensagem original traz o conteúdo do arquivo, que pode ter segredo.
        raise _NoCredentialError("configuração inválida") from None
    except (ConfigError, vault.SecretStoreError) as exc:
        raise _NoCredentialError(str(exc)) from None
    if not url.startswith("https:"):
        raise _NoCredentialError("ele exige um endereço https da API")
    return url, agent_id, token
