"""A credencial do acesso antes do logon (ADR 0046), pedida antes do pedido de administrador.

Ela segue cifrada pela passagem do token de presença; os valores do passo levam só o nome dela. Na
API, com uma em uso não se emite outra, porque o token do agente é legível por quem usa o PC e o
arquivo da credencial não: o passo segue com a guardada. Uma que foi emitida e nunca
usada é trocada pela nova já na emissão. Perdida a guardada, só tirar o PC no app e parear de novo.
"""

import sys
import tomllib
from pathlib import Path
from typing import Final

from httpx import InvalidURL
from pydantic import ValidationError

from uniover_agent.adapters.presence_files import DpapiSealer
from uniover_agent.adapters.presence_http import HttpPrelogonCredentialApi, HttpPresenceTokenApi
from uniover_agent.config import ConfigError, Settings, require_api_url
from uniover_agent.ports.presence import (
    HandoffSealer,
    HandoffStore,
    PrelogonCredentialInUseError,
    PresenceApiError,
)

_HANDOFF: Final = "-PrelogonHandoff"


async def request(
    store: HandoffStore,
    *,
    api: HttpPresenceTokenApi | None = None,
    sealer: HandoffSealer | None = None,
    intro: str = "O acesso antes de entrar no Windows segue desligado",
) -> tuple[str, ...] | None:
    """Os argumentos do passo; vazio, com o motivo na saída de erro, sem credencial. ``None``
    quando já há uma em uso, e o passo segue com a guardada no PC."""
    try:
        url, agent_id, device_token = _pc()
        credential = await (api or HttpPrelogonCredentialApi(url, agent_id)).issue(device_token)
        path = store.write((sealer or DpapiSealer()).seal(credential))
        return (_HANDOFF, str(path), "-PrelogonApi", url, "-PrelogonAgent", agent_id)
    except PrelogonCredentialInUseError:
        print(
            "A API já tem uma credencial em uso para este PC: vale a guardada nele. Se ela se "
            "perdeu, tire este PC no app e pareie de novo.",
            file=sys.stderr,
        )
        return None
    except OSError as exc:
        reason = f"não consegui preparar a passagem dele ({type(exc).__name__})"
    except (ConfigError, PresenceApiError) as exc:
        reason = str(exc)
    except InvalidURL, UnicodeError:  # só o cliente HTTP recusa; a mensagem cita o endereço
        reason = "o endereço da API não é válido"
    print(f"{intro}: {reason}.", file=sys.stderr)
    return ()


def discard(store: HandoffStore, values: tuple[str, ...] | None) -> None:
    if values:
        store.discard(Path(values[values.index(_HANDOFF) + 1]))


def _pc() -> tuple[str, str, str]:
    from uniover_agent.adapters import secret_store_keyring as vault  # noqa: PLC0415

    try:
        settings = Settings()
        agent_id = settings.agent_id
        token = vault.KeyringSecretStore().get(agent_id) if agent_id else None
    except ValidationError, tomllib.TOMLDecodeError, UnicodeDecodeError:
        raise ConfigError("configuração inválida") from None  # a original pode ter segredo
    except vault.SecretStoreError as exc:
        raise ConfigError(str(exc)) from None
    if not agent_id or not token:
        raise ConfigError("este PC ainda não está pareado")
    url = require_api_url(settings)
    if not url.startswith("https:"):  # a peça recusa qualquer outro
        raise ConfigError("ele exige um endereço https da API")
    return url, agent_id, token
