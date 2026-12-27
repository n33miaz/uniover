"""Verificações do `Settings` já carregado, usadas na montagem do agente."""

import ipaddress
import logging
import re
from typing import TYPE_CHECKING
from urllib.parse import urlsplit

from uniover_agent.adapters.tv_adb_parsing import is_valid_package
from uniover_agent.core.pc.lan import ExtraRanges, parse_extra_range

if TYPE_CHECKING:
    from uniover_agent.config import Settings

EXTRA_RANGE_REFUSED = (
    "pc_direct_extra_ranges aceita só CIDR estrito de casa ou CGNAT (IPv4, até /10) ou ULA "
    "(IPv6); uma das faixas não é"
)

# The logger keeps the name of the public `config` module, so log records do not change.
_log = logging.getLogger("uniover_agent.config")


class ConfigError(Exception):
    """Configuração ausente ou insegura; a mensagem já é para o usuário."""


_HOSTNAME_PATTERN = re.compile(r"^[A-Za-z0-9._-]+$")


def require_tv_host(host: str | None) -> str:
    """Endereço da TV (IP ou nome), sem esquema, porta ou espaços."""
    if not host:
        raise ConfigError("defina UNIOVER_TV_HOST (endereço IP da TV)")
    try:
        ipaddress.ip_address(host)
    except ValueError:
        if not _HOSTNAME_PATTERN.fullmatch(host):
            raise ConfigError(
                "UNIOVER_TV_HOST precisa ser só o IP ou o nome da TV, sem http:// nem porta"
            ) from None
    return host


def require_cleanup_keep(settings: Settings) -> frozenset[str]:
    """Pacotes que o dono pediu para a limpeza da TV nunca fechar, já validados."""
    for package in settings.tv_cleanup_keep:
        if not is_valid_package(package):
            raise ConfigError(
                "UNIOVER_TV_CLEANUP_KEEP precisa ser uma lista de nomes de pacote do Android "
                "separados por vírgula (por exemplo com.exemplo.app); um dos itens não é"
            )
    return frozenset(settings.tv_cleanup_keep)


def require_pc_direct_extra_ranges(settings: Settings) -> ExtraRanges:
    """As faixas extras do canal direto do PC, já validadas.

    Cada faixa precisa ser um CIDR estrito, de casa ou CGNAT (IPv4) ou ULA (IPv6), nunca mais ampla
    que o /10 do CGNAT. Uma faixa recusada impede a montagem (`ConfigError`, sem o valor); a
    leitura de `Settings` já recusa o mesmo antes, na inicialização. Sem nenhuma faixa configurada,
    o resultado é vazio (nada muda).
    """
    ranges: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = []
    for text in settings.pc_direct_extra_ranges:
        network = parse_extra_range(text)
        if network is None:
            raise ConfigError(EXTRA_RANGE_REFUSED)
        ranges.append(network)
    return tuple(ranges)


def is_loopback_host(host: str | None) -> bool:
    """`localhost` ou um endereço de loopback (127.0.0.0/8, ::1): a API neste mesmo PC."""
    if not host:
        return False
    if host.lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def require_api_url(settings: Settings) -> str:
    """Devolve a URL base: `https://` sempre; `http://` só com `UNIOVER_ALLOW_INSECURE=1` e com a
    API neste PC (o token de dispositivo nunca sai em texto claro pela rede)."""
    url = settings.api_url
    if not url:
        raise ConfigError("defina UNIOVER_API_URL (endereço https da API)")
    parts = urlsplit(url)
    if parts.scheme not in {"http", "https"} or not parts.hostname:
        raise ConfigError("UNIOVER_API_URL precisa ser um endereço http(s) completo")
    if parts.scheme == "http":
        if not settings.allow_insecure:
            raise ConfigError(
                "UNIOVER_API_URL precisa ser https (http só em desenvolvimento, "
                "com UNIOVER_ALLOW_INSECURE=1)"
            )
        if not is_loopback_host(parts.hostname):
            raise ConfigError(
                "UNIOVER_API_URL com http só vale para a API local (localhost, 127.x ou ::1)"
            )
        _log.warning(
            "conexão sem criptografia liberada por UNIOVER_ALLOW_INSECURE; só para desenvolvimento"
        )
    return url.rstrip("/")
