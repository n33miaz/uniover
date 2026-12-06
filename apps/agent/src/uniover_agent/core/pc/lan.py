"""O que é "a rede de casa" para o canal direto: só endereços privados, de enlace local ou ULA.

O canal direto existe para o celular e o PC na MESMA rede, mas a regra olha só a faixa do endereço:
uma VPN roteada que use endereço privado (RFC1918) não se distingue de uma rede local. Vale em dois
lugares: os candidatos ICE (da oferta e os tardios que a API repassa) e o endereço do par que de
fato conectou.
Na dúvida a resposta é "não": nome (inclusive `.local`), endereço público, CGNAT, loopback,
multicast, `::ffff:` e qualquer coisa que não seja um literal de IP não são rede de casa.

Uma faixa extra configurada (`pc_direct_extra_ranges`, vazia por padrão) pode estender a aceitação
a uma VPN roteada, como o CGNAT (100.64.0.0/10). Sem ela, nada muda: o CGNAT segue de fora. A faixa
extra só vale para o canal direto do PC (controle e tela); a validação dela é estrita, ver
`parse_extra_range`.
"""

import ipaddress
from typing import Final

# Em testes de loopback (o celular de mentira é o mesmo processo) o endereço 127.0.0.1 é aceito.
ALLOW_LOOPBACK = False

# As faixas que contam como "a rede de casa". `is_private` do Python não serve sozinho: inclui o
# loopback (que só os testes aceitam) e faixas reservadas que não são de casa (documentação,
# benchmarking, o 192.0.0.0/24 do protocolo); e deixa de fora o CGNAT (100.64/10), que também não é.
_LAN_V4: Final = tuple(
    ipaddress.IPv4Network(net)
    for net in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16")
)
_RFC1918_V4: Final = _LAN_V4[:3]
_ULA_V6: Final = ipaddress.IPv6Network("fc00::/7")
_LAN_V6: Final = (_ULA_V6, ipaddress.IPv6Network("fe80::/10"))

# A faixa CGNAT (a de uma VPN como o Tailscale): o teto de amplidão de uma faixa extra e a única
# faixa "não privada" que uma faixa extra pode cobrir.
_CGNAT_V4: Final = ipaddress.IPv4Network("100.64.0.0/10")
# As faixas que uma faixa extra pode cobrir: as de casa mais o CGNAT. Nada público entra.
_EXTRA_V4: Final = (*_LAN_V4, _CGNAT_V4)

# As faixas extras já validadas que o canal direto aceita além da rede de casa.
ExtraRanges = tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...]


def parse_extra_range(text: str) -> ipaddress.IPv4Network | ipaddress.IPv6Network | None:
    """A faixa extra válida (CIDR estrito); `None` se recusada.

    Só entra faixa de casa ou CGNAT em IPv4 (nunca mais ampla que o /10 do CGNAT) e ULA em IPv6.
    Valor inválido, faixa pública, `0.0.0.0/0`, `::/0` e o IPv6 fora de ULA ficam de fora.
    """
    try:
        network = ipaddress.ip_network(text, strict=True)
    except ValueError:
        return None
    if isinstance(network, ipaddress.IPv6Network):
        return network if network.subnet_of(_ULA_V6) else None
    if network.prefixlen < _CGNAT_V4.prefixlen:
        return None
    return network if any(network.subnet_of(net) for net in _EXTRA_V4) else None


def is_lan_address(text: str, extra_ranges: ExtraRanges = ()) -> bool:
    """O endereço é privado, de enlace local ou ULA (e não nome, nem endereço público)?

    Só vale o literal de IP; qualquer nome (inclusive `.local`) e qualquer faixa que não seja de uma
    rede de casa dá `False`, e na dúvida a resposta é "não". As faixas extras configuradas
    (`extra_ranges`) estendem a aceitação, sem nunca dispensar as recusas acima.
    """
    try:
        address = ipaddress.ip_address(text.split("%", 1)[0])
    except ValueError:
        return False
    if address.is_loopback:
        return ALLOW_LOOPBACK
    if address.is_unspecified or address.is_multicast:
        return False
    if isinstance(address, ipaddress.IPv6Address):
        # `::ffff:a.b.c.d` esconde um IPv4: não se confia (o ICE de verdade não o usa em casa).
        if address.ipv4_mapped is not None:
            return False
        return any(address in net for net in _LAN_V6) or any(
            address in net for net in extra_ranges if isinstance(net, ipaddress.IPv6Network)
        )
    return any(address in net for net in _LAN_V4) or any(
        address in net for net in extra_ranges if isinstance(net, ipaddress.IPv4Network)
    )


def is_rfc1918_or_ula(text: str) -> bool:
    """O literal é IPv4 RFC1918 ou IPv6 ULA (sem enlace local, sem faixa reservada, sem extras)?"""
    try:
        address = ipaddress.ip_address(text)
    except ValueError:
        return False
    if isinstance(address, ipaddress.IPv6Address):
        return address.ipv4_mapped is None and address in _ULA_V6
    return any(address in net for net in _RFC1918_V4)


def candidate_is_lan(candidate: str, extra_ranges: ExtraRanges = ()) -> bool:
    """O candidato ICE (a linha `candidate:...`, com ou sem `a=`) é UDP e de endereço da rede local?

    Recusa TCP, `relay` (um servidor de terceiros), nome (inclusive `.local`) e endereço fora da
    rede de casa (ou das faixas extras configuradas). Uma linha ilegível também é recusada.
    """
    text = candidate.strip().removeprefix("a=").removeprefix("candidate:")
    parts = text.split()
    # <fundação> <componente> <transporte> <prioridade> <endereço> <porta> typ <tipo> ...
    if len(parts) < 8 or parts[6].lower() != "typ":  # noqa: PLR2004
        return False
    if parts[2].lower() != "udp" or parts[7].lower() == "relay":
        return False
    return is_lan_address(parts[4], extra_ranges)
