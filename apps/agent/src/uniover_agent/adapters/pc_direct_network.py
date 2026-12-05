"""Que endereços o canal direto aceita e oferece: rede local e faixas extras configuradas.

Por padrão, as ofertas aceitam candidatos de endereço privado, de enlace local ou ULA, e as
respostas incluem IPv4 privado e IPv6 ULA de interfaces físicas, com as virtuais como alternativa.
As faixas extras validadas estendem a aceitação e a coleta, inclusive a endereços locais de VPN.
"""

import ipaddress
import re
from typing import Final

import ifaddr

from uniover_agent.core.pc.lan import ExtraRanges, candidate_is_lan, is_lan_address

__all__ = [
    "candidate_is_lan",
    "direct_host_addresses",
    "filter_offer_candidates",
    "is_lan_address",
]

# Interfaces excluídas da seleção padrão: VPN, túnel, loopback, Bluetooth.
_NEVER: Final = re.compile(
    r"vpn|tailscale|zerotier|wireguard|nordlynx|openvpn|hamachi|\btap\b|tap-|\btun\b|tunnel|teredo|"
    r"isatap|6to4|loopback|pseudo|bluetooth",
    re.IGNORECASE,
)
# Interfaces virtuais de máquina e contêiner: fora, A NÃO SER que sejam a única saída. Um PC com um
# comutador externo do Hyper-V tem o IP da rede de casa num "vEthernet"; sem ele nada se ofereceria
# (o app ficaria na nuvem e o diagnóstico apontaria a causa errada).
_VIRTUAL: Final = re.compile(
    r"vethernet|hyper-v|wsl|docker|virtualbox|vbox|vmware|npcap", re.IGNORECASE
)
_ULA: Final = ipaddress.ip_network("fc00::/7")


def filter_offer_candidates(lines: list[str], extra_ranges: ExtraRanges = ()) -> list[str]:
    """As linhas da oferta sem os candidatos que o agente não aceita (ver o texto do módulo).

    Fica só candidato UDP de endereço da rede local (ou das faixas extras configuradas). Qualquer
    outra linha passa como está.
    """
    kept: list[str] = []
    for line in lines:
        if not line.startswith("a=candidate"):
            kept.append(line)
            continue
        if candidate_is_lan(line, extra_ranges):
            kept.append(line)
    return kept


def direct_host_addresses(
    use_ipv4: bool, use_ipv6: bool, extra_ranges: ExtraRanges = ()
) -> list[str]:
    """Os endereços locais que a resposta SDP anuncia, sem repetir.

    Primeiro a seleção padrão da rede local; depois, se há faixas extras configuradas, os endereços
    locais dentro delas.
    """
    adapters = list(ifaddr.get_adapters())
    default = _default_host_addresses(adapters, use_ipv4, use_ipv6)
    if not extra_ranges:
        return list(dict.fromkeys(default))
    extra = _extra_range_host_addresses(adapters, use_ipv4, use_ipv6, extra_ranges)
    return list(dict.fromkeys([*default, *extra]))


def _default_host_addresses(
    adapters: list[ifaddr.Adapter], use_ipv4: bool, use_ipv6: bool
) -> list[str]:
    """IPv4 privado e IPv6 ULA.

    No lugar do `get_host_addresses` do `aioice`, que oferece todos (inclusive o IPv6 global, que é
    o endereço público do PC, e as interfaces de VPN, WSL e Hyper-V). As interfaces virtuais de
    máquina e contêiner só entram se nenhuma interface física tem endereço da rede local.
    """
    physical: list[str] = []
    virtual: list[str] = []
    for adapter in adapters:
        name = f"{adapter.nice_name} {adapter.name}"
        if _NEVER.search(name):
            continue
        target = virtual if _VIRTUAL.search(name) else physical
        for entry in adapter.ips:
            if isinstance(entry.ip, str):
                if use_ipv4 and _private_ipv4(entry.ip):
                    target.append(entry.ip)
            elif use_ipv6 and _ula_ipv6(entry.ip[0]):
                target.append(entry.ip[0])
    return physical or virtual


def _extra_range_host_addresses(
    adapters: list[ifaddr.Adapter], use_ipv4: bool, use_ipv6: bool, extra_ranges: ExtraRanges
) -> list[str]:
    """Os endereços locais dentro das faixas extras, de qualquer interface, inclusive VPN."""
    found: list[str] = []
    for adapter in adapters:
        for entry in adapter.ips:
            if isinstance(entry.ip, str):
                if not use_ipv4:
                    continue
                address = entry.ip
            else:
                if not use_ipv6:
                    continue
                address = entry.ip[0]
            if _in_extra_ranges(address, extra_ranges):
                found.append(address)
    return found


def _in_extra_ranges(text: str, extra_ranges: ExtraRanges) -> bool:
    try:
        address = ipaddress.ip_address(text)
    except ValueError:
        return False
    return any(address in network for network in extra_ranges)


def _private_ipv4(text: str) -> bool:
    try:
        address = ipaddress.IPv4Address(text)
    except ValueError:
        return False
    return address.is_private and not (
        address.is_loopback or address.is_link_local or address.is_unspecified
    )


def _ula_ipv6(text: str) -> bool:
    try:
        address = ipaddress.IPv6Address(text)
    except ValueError:
        return False
    return address in _ULA
