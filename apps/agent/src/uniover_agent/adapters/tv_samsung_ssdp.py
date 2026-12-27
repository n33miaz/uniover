"""Busca SSDP dos endereços de descrição que uma TV Samsung anuncia."""

import contextlib
import logging
import socket
import time

from uniover_agent.adapters.tv_discovery import local_address_for

_log = logging.getLogger(__name__)

SSDP_ADDRESS = ("239.255.255.250", 1900)
SSDP_LISTEN_SECONDS = 1.5
CRLF = "\r\n"
SSDP_TARGETS = ("upnp:rootdevice", "urn:schemas-upnp-org:device:MediaRenderer:1")


def _udp_socket() -> socket.socket:
    return socket.socket(socket.AF_INET, socket.SOCK_DGRAM)


def ssdp_locations(host: str) -> list[str]:
    """Todos os `LOCATION` que o `host` anuncia por SSDP, sem repetição e na ordem de chegada.

    Pergunta primeiro direto à TV (um pacote, sem incomodar a rede); só sem resposta tenta o
    grupo multicast. Uma TV anuncia vários dispositivos (DIAL, IPControl, renderizador...): ficar
    com o primeiro que responde, como o resto do SSDP costuma fazer, erra o serviço de volume.
    """
    found: list[str] = []
    try:
        with _udp_socket() as client:
            client.settimeout(0.25)
            for destination in ((host, SSDP_ADDRESS[1]), SSDP_ADDRESS):
                if destination == SSDP_ADDRESS:
                    _multicast_towards(client, host)
                for target in SSDP_TARGETS:
                    client.sendto(_msearch(target).encode(), destination)
                _collect(client, host, found)
                if found:
                    break
    except OSError:
        _log.info("SSDP indisponível neste PC; o volume da TV Samsung fica desconhecido")
    return found


def _multicast_towards(client: socket.socket, host: str) -> None:
    """Com várias placas de rede (cabo, Wi-Fi, VPN), o grupo é perguntado pela que chega à TV."""
    local = local_address_for(host)
    if local is not None:
        with contextlib.suppress(OSError):
            client.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(local))


def _msearch(target: str) -> str:
    return CRLF.join(
        (
            "M-SEARCH * HTTP/1.1",
            "HOST:239.255.255.250:1900",
            'MAN:"ssdp:discover"',
            "MX:1",
            f"ST:{target}",
            "",
            "",
        )
    )


def _collect(client: socket.socket, host: str, found: list[str]) -> None:
    deadline = time.monotonic() + SSDP_LISTEN_SECONDS
    while time.monotonic() < deadline:
        try:
            response, address = client.recvfrom(8_192)
        except TimeoutError:
            continue
        if address[0] != host:
            continue
        location = _header(response.decode("iso-8859-1", errors="replace"), "location")
        if location and location not in found:
            found.append(location)


def _header(text: str, name: str) -> str | None:
    for line in text.splitlines():
        key, separator, value = line.partition(":")
        if separator and key.strip().casefold() == name:
            return value.strip() or None
    return None
