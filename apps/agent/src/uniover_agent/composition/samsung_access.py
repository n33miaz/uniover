"""What the agent checks before it opens a Samsung TV: client name, permission mark and pin."""

from functools import partial

from uniover_agent.adapters.tv_samsung import SAMSUNG_CLIENT_NAME
from uniover_agent.adapters.tv_samsung_pin import SamsungPin
from uniover_agent.composition.samsung_tokens import (
    first_use_allowed,
    remember_samsung_certificate,
    samsung_certificate,
    samsung_permission_slot,
    samsung_token_name,
)
from uniover_agent.config import Settings
from uniover_agent.ports import SecretStore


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
