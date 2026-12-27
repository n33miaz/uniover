"""Names the Tuya and eWeLink devices of the home network: no key, no account and no internet.

Run by hand; it is no part of the agent nor of its installer. A robot vacuum, a relay and a lamp of
Tuya announce themselves by UDP, and a relay of eWeLink by mDNS. The tool listens, asks on each home
network, and says the platform of each device, which version of the protocol it speaks and which
product it is. It never reads the state of a device.

  uv run python tools/probe_tuya.py                 one line for each device
  uv run python tools/probe_tuya.py --listen-only   asks nothing: sends no message
  uv run python tools/probe_tuya.py --json          the same, as one JSON document
  uv run python tools/probe_tuya.py --full          with the whole id and the address, both private

The computer has to be in the network of the devices, and its firewall has to let UDP 6666, 6667 and
7000 in, and 5353 for eWeLink. It opens no TCP connection, and drops what is outside the home
network. To hear mDNS the system joins its group, and may tell the network so, in every mode.

It ends with 0 when a device was found, 1 when none was, and 2 when it could not listen.
"""

# The format of the messages, the key of the announcement and the question were adapted from
# tinytuya 1.22.0 (https://github.com/jasonacox/tinytuya); see also assets-third-party/tinytuya.
# Its notice:
#
# MIT License
#
# Copyright (c) 2024 Jason Cox
#
# Permission is hereby granted, free of charge, to any person obtaining a copy
# of this software and associated documentation files (the "Software"), to deal
# in the Software without restriction, including without limitation the rights
# to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
# copies of the Software, and to permit persons to whom the Software is
# furnished to do so, subject to the following conditions:
#
# The above copyright notice and this permission notice shall be included in all
# copies or substantial portions of the Software.
#
# THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
# IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
# FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
# AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
# LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
# OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
# SOFTWARE.

import argparse
import asyncio
import binascii
import contextlib
import hashlib
import ipaddress
import json
import re
import secrets
import select
import socket
import struct
import sys
import time
from collections.abc import Sequence
from concurrent.futures import Future
from dataclasses import dataclass
from typing import Any, Final

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from zeroconf import (
    Error,
    IPVersion,
    RecordUpdateListener,
    ServiceInfo,
    ServiceListener,
    Zeroconf,
)
from zeroconf.asyncio import AsyncServiceInfo

from uniover_agent.adapters.tv_discovery import MDNS_MAX_WAITING, scan_targets
from uniover_agent.core.pc.lan import is_rfc1918_or_ula

ASK_PORT: Final = 7000
PORTS: Final = (6666, 6667, ASK_PORT)
LISTEN_SECONDS: Final = 20.0
MAX_LISTEN_SECONDS: Final = 3600.0
MAX_MESSAGE_BYTES: Final = 65535
MDNS_PORT: Final = 5353
EWELINK_SERVICE: Final = "_ewelink._tcp.local."

# The same for every device and published: it hides nothing, it only is the format.
ANNOUNCEMENT_KEY: Final = hashlib.md5(b"yGAdlopoPVldABfn", usedforsecurity=False).digest()
HEADER_55AA: Final = struct.Struct(">4I")  # prefix, sequence, command, length of what follows
END_55AA: Final = struct.Struct(">2I")  # CRC-32, suffix
HEADER_6699: Final = struct.Struct(">IHIII")  # prefix, unknown, sequence, command, length
PREFIX_55AA: Final = b"\x00\x00\x55\xaa"
PREFIX_6699: Final = b"\x00\x00\x66\x99"
SUFFIX_6699: Final = b"\x00\x00\x99\x66"
RETURN_CODE_BYTES: Final = 4
NONCE_BYTES: Final = 12
ASK_COMMAND: Final = 0x25

# Section 1 of docs/plans/robot-vacuum.md.
KNOWN_PRODUCTS: Final = {
    "pu5cpxucdrdrr21a": "Smart 700, first edition",
    "kljjvealoaepeysi": "Smart 700, 2023 edition",
    "7vx4ulan46paequq": "Smart 900",
}

# The name that each platform gives to the product in its announcement.
PRODUCT_FIELDS: Final = {"tuya": "productKey", "ewelink": "type"}


class ProbeError(Exception):
    """The probe cannot go on; the message is for the person."""


@dataclass(frozen=True, slots=True)
class Device:
    id: str
    address: str
    version: str | None
    product: str | None
    platform: str = "tuya"


# --- messages ---


def _open_55aa(message: bytes) -> bytes:
    """Versions 3.1 (plain) to 3.4 (AES-ECB)."""
    *_, length = HEADER_55AA.unpack_from(message)
    end = HEADER_55AA.size + length - END_55AA.size
    crc, _ = END_55AA.unpack_from(message, end)
    if crc != binascii.crc32(message[:end]):
        raise ValueError("wrong checksum")
    payload = message[HEADER_55AA.size + RETURN_CODE_BYTES : end]
    return payload if payload.startswith(b"{") else _open_ecb(payload)


def _open_ecb(data: bytes) -> bytes:
    decryptor = Cipher(algorithms.AES(ANNOUNCEMENT_KEY), modes.ECB()).decryptor()  # noqa: S305
    unpadder = padding.PKCS7(128).unpadder()
    padded = decryptor.update(data) + decryptor.finalize()
    return unpadder.update(padded) + unpadder.finalize()


def _open_6699(message: bytes) -> bytes:
    """Version 3.5 (AES-GCM)."""
    *_, length = HEADER_6699.unpack_from(message)
    end = HEADER_6699.size + length
    if message[end : end + len(SUFFIX_6699)] != SUFFIX_6699:
        raise ValueError("cut in the middle")
    start = HEADER_6699.size + NONCE_BYTES
    nonce = message[HEADER_6699.size : start]
    header = message[len(PREFIX_6699) : HEADER_6699.size]
    payload = AESGCM(ANNOUNCEMENT_KEY).decrypt(nonce, message[start:end], header)
    if not payload.startswith(b"{"):
        payload = payload[RETURN_CODE_BYTES:]
    return payload.rstrip(b"\x00")


def read_message(message: bytes) -> dict[str, Any] | None:
    """The fields of one message; `None` when it is broken or of something else."""
    try:
        if message.startswith(PREFIX_55AA):
            payload = _open_55aa(message)
        elif message.startswith(PREFIX_6699):
            payload = _open_6699(message)
        else:
            payload = _open_ecb(message)
        fields = json.loads(payload)
    except ValueError, struct.error, InvalidTag, RecursionError:
        return None
    return fields if isinstance(fields, dict) else None


def plain(value: object) -> str | None:
    # What came from the network goes to the terminal: nothing but letters, digits and marks.
    return (
        value if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", value) else None
    )


def plain_id(value: object) -> str | None:
    device_id = plain(value)
    # The last four characters are shown: of a shorter id they would tell too much.
    return device_id if device_id and len(device_id) >= 8 else None  # noqa: PLR2004


def announced_device(fields: dict[str, Any], address: str) -> Device | None:
    """The device of an announcement; `None` for the question of an app, which has no id."""
    device_id = plain_id(fields.get("gwId"))
    if device_id is None:
        return None
    return Device(device_id, address, plain(fields.get("version")), plain(fields.get("productKey")))


def announced_relay(info: ServiceInfo, address: str) -> Device | None:
    """The eWeLink device of an announcement; its state, in `data1` to `data4`, is not looked at."""

    def field(name: bytes) -> str:
        return (info.properties.get(name) or b"").decode("latin-1")

    device_id = plain_id(field(b"id"))
    if device_id is None:
        return None
    return Device(device_id, address, plain(field(b"apivers")), plain(field(b"type")), "ewelink")


# --- network ---


def home_networks() -> list[ipaddress.IPv4Interface]:
    """The address and the network of each card of this computer that is in a private network."""
    return [
        ipaddress.IPv4Interface(f"{address}/{prefix}")
        for address, prefix in scan_targets()
        if is_rfc1918_or_ula(address)
    ]


def at_home(address: str, networks: Sequence[ipaddress.IPv4Interface]) -> bool:
    return any(ipaddress.ip_address(address) in card.network for card in networks)


def open_port(port: int) -> socket.socket:
    """Fails when another program has the port: sharing it could leave one of the two deaf."""
    opened = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        opened.bind(("", port))
        opened.setblocking(False)
    except OSError:
        opened.close()
        raise
    return opened


def ask(networks: Sequence[ipaddress.IPv4Interface], port: int) -> bool:
    """Asks once on each home network; says if the question left on any of them."""
    left = False
    for card in networks:
        question = json.dumps({"from": "app", "ip": str(card.ip)}).encode()
        length = NONCE_BYTES + len(question) + 16
        header = HEADER_6699.pack(int.from_bytes(PREFIX_6699), 0, 0, ASK_COMMAND, length)
        nonce = secrets.token_bytes(NONCE_BYTES)
        sealed = AESGCM(ANNOUNCEMENT_KEY).encrypt(nonce, question, header[len(PREFIX_6699) :])
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sender:
            try:
                sender.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
                sender.bind((str(card.ip), 0))
                target = (str(card.network.broadcast_address), port)
                sender.sendto(header + nonce + sealed + SUFFIX_6699, target)
            except OSError:
                continue
        left = True
    return left


def listen(
    ports: Sequence[socket.socket], networks: Sequence[ipaddress.IPv4Interface], seconds: float
) -> tuple[list[Device], int]:
    """The devices heard in this time, and how many messages of the home could not be read."""
    devices: dict[str, Device] = {}
    unread = 0
    end = time.monotonic() + seconds
    while (left := end - time.monotonic()) > 0:
        for ready in select.select(ports, [], [], left)[0]:
            try:
                message, (address, _) = ready.recvfrom(MAX_MESSAGE_BYTES)
            except OSError:
                continue  # the system dropped it after saying that it was there
            if not at_home(address, networks):
                continue
            fields = read_message(message)
            if fields is None:
                unread += 1
            elif device := announced_device(fields, address):
                devices.setdefault(device.id, device)
    return list(devices.values()), unread


class Relays(RecordUpdateListener, ServiceListener):
    """The eWeLink devices heard by mDNS. As a record listener it only hears; `zeroconf` asks only
    when this is also given to it as a service listener."""

    def __init__(self, networks: Sequence[ipaddress.IPv4Interface], seconds: float) -> None:
        self.devices: dict[str, Device] = {}
        self._networks = networks
        self._end = time.monotonic() + seconds
        self._waiting: set[str] = set()  # announced, and not whole yet
        self._zeroconf: Zeroconf | None = None
        self._requests: list[Future[bool]] = []

    def async_update_records(self, zc: Zeroconf, now: float, records: list[Any]) -> None:
        self._zeroconf = zc
        for update in records:
            # The pointer of the service carries the name of the device; the other records have it.
            name = getattr(update.new, "alias", update.new.name)
            if name.endswith(f".{EWELINK_SERVICE}") and len(self._waiting) < MDNS_MAX_WAITING:
                self._waiting.add(name)

    def async_update_records_complete(self) -> None:
        self._waiting = {name for name in self._waiting if not self._read(name)}

    def _read(self, name: str) -> bool:
        """Says if the announcement is whole, of use or not."""
        try:
            info = ServiceInfo(EWELINK_SERVICE, name)
        except Error:
            return True  # no name of a device: nothing more will come
        if not info.load_from_cache(self._zeroconf):
            return False
        for address in info.parsed_addresses(IPVersion.V4Only):
            if at_home(address, self._networks) and (device := announced_relay(info, address)):
                self.devices.setdefault(device.id, device)
        return True

    def add_service(self, zc: Zeroconf, type_: str, name: str) -> None:
        """Asks for what the announcement left out; the answer comes as any other record."""
        if name in self._waiting:
            left = max(0.0, self._end - time.monotonic())
            request = AsyncServiceInfo(type_, name).async_request(zc, left * 1000)
            self._requests.append(asyncio.run_coroutine_threadsafe(request, zc.loop))

    def update_service(self, zc: Zeroconf, type_: str, name: str) -> None:
        """Every record already comes to `async_update_records`."""

    def remove_service(self, zc: Zeroconf, type_: str, name: str) -> None:
        """A device that left was heard all the same."""

    def stop(self) -> None:
        for request in self._requests:
            request.cancel()


def open_mdns(
    networks: Sequence[ipaddress.IPv4Interface], relays: Relays, asking: bool
) -> Zeroconf | None:
    """`None` when this computer or its network has no mDNS."""
    try:
        opened = Zeroconf([str(card.ip) for card in networks], ip_version=IPVersion.V4Only)
    except OSError, RuntimeError, Error:
        return None
    if not opened.engine.senders:  # no card could join the group: nothing would be heard
        opened.close()
        return None
    opened.add_listener(relays, None)
    if asking:
        opened.add_service_listener(EWELINK_SERVICE, relays)
    return opened


# --- output ---


def report(device: Device, full: bool) -> dict[str, str | None]:
    shown = {
        "platform": device.platform,
        "version": device.version,
        PRODUCT_FIELDS[device.platform]: device.product,
        "id_end": device.id[-4:],
        "known": KNOWN_PRODUCTS.get(device.product or ""),
    }
    return shown | ({"id": device.id, "address": device.address} if full else {})


def line(device: Device, full: bool) -> str:
    shown = report(device, full)
    product = PRODUCT_FIELDS[device.platform]
    parts = [
        device.platform,
        f"version {device.version or '?'}",
        f"{product} {device.product or '?'}",
    ]
    if full:
        parts += [f"id {device.id}", f"address {device.address}"]
    else:
        parts.append(f"id ...{shown['id_end']}")
    if shown["known"]:
        parts.append(f"known: {shown['known']}")
    return "  ".join(parts)


def note(text: str) -> None:
    print(f"probe_tuya: {text}", file=sys.stderr)


def show(
    options: argparse.Namespace,
    devices: list[Device],
    asked: bool,
    not_heard: list[int],
    unread: int,
) -> None:
    if options.json:
        document = {
            "devices": [report(device, options.full) for device in devices],
            "asked": asked,
            "ports_not_heard": not_heard,
            "messages_not_read": unread,
        }
        print(json.dumps(document, indent=2))
    else:
        for device in devices:
            print(line(device, options.full))
    if unread:
        note(f"{unread} messages of the home network are broken or not of the Tuya protocol")
    if not devices:
        note("no device was heard")


def probe(options: argparse.Namespace) -> int:
    networks = home_networks()
    if not networks:
        raise ProbeError("this computer is in no home network")
    opened: dict[int, socket.socket] = {}
    not_heard: list[int] = []
    relays = Relays(networks, options.seconds)
    mdns: Zeroconf | None = None
    try:
        for port in PORTS:
            try:
                opened[port] = open_port(port)
            except OSError:
                not_heard.append(port)
                note(f"port {port} is taken by another program, and is not listened to")
        if not opened:
            raise ProbeError("no port is left to listen to")
        mdns = open_mdns(networks, relays, asking=not options.listen_only)
        if mdns is None:
            not_heard.append(MDNS_PORT)
            note("mDNS is not available, and eWeLink devices are not listened to")
        # The answer comes to the same port: with it taken, asking would be of no use.
        asked = not options.listen_only and ASK_PORT in opened and ask(networks, ASK_PORT)
        if not asked and not options.listen_only:
            note("Tuya was not asked; only its devices that announce themselves will appear")
        devices, unread = listen(list(opened.values()), networks, options.seconds)
    finally:
        for listener in opened.values():
            listener.close()
        if mdns is not None:
            relays.stop()
            with contextlib.suppress(Error):  # what was heard is still shown
                mdns.close()
    devices += relays.devices.values()
    show(options, devices, asked, not_heard, unread)
    return 0 if devices else 1


def seconds_value(value: str) -> float:
    seconds = float(value)
    if not 0 < seconds <= MAX_LISTEN_SECONDS:
        raise argparse.ArgumentTypeError("give a number of seconds up to 3600")
    return seconds


def parse(arguments: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument(
        "--seconds", type=seconds_value, default=LISTEN_SECONDS, help="how long (default: 20)"
    )
    parser.add_argument("--listen-only", action="store_true", help="ask nothing, only hear")
    parser.add_argument("--json", action="store_true", help="print one JSON document")
    parser.add_argument("--full", action="store_true", help="show the whole id and the address")
    return parser.parse_args(arguments)


def main(arguments: Sequence[str] | None = None) -> int:
    options = parse(arguments)
    try:
        return probe(options)
    except KeyboardInterrupt:
        note("stopped before the end")
        return 2
    except (ProbeError, OSError) as error:
        note(str(error))
        return 2


if __name__ == "__main__":
    sys.exit(main())
