"""Verificações do `Settings` já carregado, usadas na montagem do agente."""

import ipaddress
import logging
import re
from typing import TYPE_CHECKING
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator, model_validator

from uniover_agent.adapters.tv_adb_parsing import is_valid_package
from uniover_agent.core.pc.lan import ExtraRanges, parse_extra_range

if TYPE_CHECKING:
    from uniover_agent.config import Settings

EXTRA_RANGE_REFUSED = (
    "pc_direct_extra_ranges aceita só CIDR estrito de casa ou CGNAT (IPv4, até /10) ou ULA "
    "(IPv6); uma das faixas não é"
)

# The agent drops every peer outside the LAN and the extra ranges: a relay only spends quota.
ICE_SERVERS_REFUSED = (
    "UNIOVER_PC_DIRECT_ICE_SERVERS (pc_direct_ice_servers) ainda não é aceito: o agente recusa "
    "pares de fora da rede local e das faixas extras, então um servidor TURN só gastaria cota; "
    "deixe vazio (ADR 0060)"
)

# The logger keeps the name of the public `config` module, so log records do not change.
_log = logging.getLogger("uniover_agent.config")


class ConfigError(Exception):
    """Configuração ausente ou insegura; a mensagem já é para o usuário."""


_HOSTNAME_PATTERN = re.compile(r"^[A-Za-z0-9._-]+$")

# No IPv6 literals: aiortc cannot parse them, so they are refused at startup.
_ICE_URI = re.compile(
    r"(stun|stuns|turn|turns):([a-zA-Z0-9.-]+)"
    r"(?::([0-9]{1,5}))?(\?transport=(?:tcp|udp))?"
)
_DNS_LABEL = re.compile(r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?")
_MAX_DNS_NAME = 253
_MAX_PORT = 65535
_INVALID_ICE = "invalid_pc_direct_ice_servers"


def _valid_ice_url(value: object) -> bool:
    match = _ICE_URI.fullmatch(value) if isinstance(value, str) else None
    if not match:
        return False
    scheme, host, port, transport = match.groups()
    if (transport and scheme.startswith("stun")) or (port and not 0 < int(port) <= _MAX_PORT):
        return False
    name = host.removesuffix(".")
    if re.fullmatch(r"[0-9.]+", name):
        try:
            ipaddress.IPv4Address(name)
        except ValueError:
            return False
        return True
    return len(name) <= _MAX_DNS_NAME and all(_DNS_LABEL.fullmatch(p) for p in name.split("."))


class IceServer(BaseModel):
    """Validated runtime configuration for one ICE server."""

    model_config = ConfigDict(frozen=True, hide_input_in_errors=True)
    urls: tuple[str, ...] = Field(repr=False)
    username: SecretStr | None = Field(default=None, repr=False)
    credential: SecretStr | None = Field(default=None, repr=False)

    @model_validator(mode="before")
    @classmethod
    def _check_fields(cls, value: object) -> object:
        if not isinstance(value, dict) or value.keys() - {"urls", "username", "credential"}:
            raise ValueError(_INVALID_ICE)
        if any(
            key in value and not isinstance(value[key], str) for key in ("username", "credential")
        ):
            raise ValueError(_INVALID_ICE)
        return value

    @field_validator("urls", mode="before")
    @classmethod
    def _check_urls(cls, value: object) -> tuple[str, ...]:
        urls = [value] if isinstance(value, str) else value
        if not isinstance(urls, (list, tuple)) or not urls or not all(map(_valid_ice_url, urls)):
            raise ValueError(_INVALID_ICE)
        return tuple(urls)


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
    try:
        parts = urlsplit(url)
        host, _ = parts.hostname, parts.port  # a porta só é conferida ao ser lida
    except ValueError:  # a mensagem original cita o endereço
        parts, host = urlsplit(""), None
    if parts.scheme not in {"http", "https"} or not host:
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
