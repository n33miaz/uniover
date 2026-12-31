"""What the agent checks before it opens a Samsung TV: client name, permission mark and pin."""

import logging
from functools import partial

from uniover_agent.adapters.known_tvs import DEFAULT_TV_NAME, load_known_tvs
from uniover_agent.adapters.tv_samsung import SAMSUNG_CLIENT_NAME
from uniover_agent.adapters.tv_samsung_pin import SamsungPin
from uniover_agent.composition.samsung_tokens import (
    adopt_samsung_token,
    first_use_allowed,
    remember_samsung_certificate,
    samsung_certificate,
    samsung_identity,
    samsung_permission_slot,
    samsung_token_name,
)
from uniover_agent.config import Settings, config_path
from uniover_agent.ports import SecretStore

_log = logging.getLogger(__name__)


def samsung_client_name_key(tv_name: str) -> str:
    """Onde o cofre guarda o nome com que o UniOver se apresentou à TV (junto do token)."""
    return f"samsung-name:{tv_name}"


def samsung_permission_key(tv_name: str) -> str:
    """Marca no cofre: a TV pediu a permissão de novo e o agente só confere o token guardado de
    tempos em tempos (sobrevive a reiniciar e a atualizar o agente; sai quando o token abre)."""
    return samsung_permission_slot(tv_name)


def resolve_samsung_client_name(secrets: SecretStore, tv_name: str, legacy_name: str) -> str:
    """O nome do cliente na TV, sempre o mesmo depois de escolhido.

    A TV liga a permissão ao nome: trocá-lo faria o aviso "Permitir" voltar. O nome fica no cofre
    (que atualizar ou reinstalar o agente não apaga). Token já guardado sem nome gravado é de
    antes desta regra: foi pareado com `legacy_name` (a configuração), que passa a ser o nome
    gravado. Sem token, vale o nome fixo do UniOver.
    """
    key = samsung_client_name_key(tv_name)
    stored = secrets.get(key)
    if stored:
        return stored
    name = legacy_name if secrets.get(samsung_token_name(tv_name)) else SAMSUNG_CLIENT_NAME
    secrets.set(key, name)
    return name


def reuse_samsung_permission(settings: Settings, secrets: SecretStore) -> None:
    """Before the TV is asked anything: a permission it gave this PC under another name is used.

    The name of the client goes with the token, because the TV ties one to the other.
    """
    names = [tv["tv_name"] for tv in load_known_tvs(config_path()) if tv.get("tv_name")]
    name = settings.tv_name
    found = adopt_samsung_token(
        secrets, name, samsung_identity(settings), (*names, DEFAULT_TV_NAME)
    )
    if found is not None:
        client_name = resolve_samsung_client_name(secrets, found, settings.tv_client_name)
        secrets.set(samsung_client_name_key(name), client_name)
        _log.info("permissão da TV Samsung: achei a que esta TV já tinha dado a este PC")


def samsung_cert_check(settings: Settings) -> bool:
    return bool(getattr(settings, "tv_samsung_cert_check", True))


def samsung_token_usable(settings: Settings, secrets: SecretStore, tv_name: str, host: str) -> bool:
    """Is it known which TV the saved token may be sent to (or is this its one first use)?"""
    return (
        not samsung_cert_check(settings)
        or samsung_certificate(secrets, tv_name) is not None
        or first_use_allowed(secrets, tv_name, host)
    )


def samsung_pin(
    settings: Settings, secrets: SecretStore, host: str, identity: tuple[str, ...]
) -> SamsungPin | None:
    """The certificate the configured TV must show before its token is sent; `None` when off."""
    if not samsung_cert_check(settings):
        return None
    name = settings.tv_name
    record = partial(remember_samsung_certificate, secrets, name, identity)
    allowed = first_use_allowed(secrets, name, host)
    return SamsungPin(samsung_certificate(secrets, name), first_use=record if allowed else None)
