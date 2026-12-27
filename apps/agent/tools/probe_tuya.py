"""Names the Tuya devices of the home network: no key, no account and no internet.

Run by hand; it is no part of the agent nor of its installer. A robot vacuum, a relay and a lamp of
this platform announce themselves by UDP. The tool listens, asks once on each home network, and says
which version of the protocol each device speaks and which product it is.

  uv run python tools/probe_tuya.py                 one line for each device
  uv run python tools/probe_tuya.py --listen-only   sends nothing
  uv run python tools/probe_tuya.py --json          the same, as one JSON document
  uv run python tools/probe_tuya.py --full          with the whole id and the address, both private

The computer has to be in the network of the devices, and its firewall has to let UDP 6666, 6667 and
7000 in. It opens no TCP connection, and drops what comes from outside the home network.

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
import binascii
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
from dataclasses import dataclass
from typing import Any, Final

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from uniover_agent.adapters.tv_discovery import scan_targets
from uniover_agent.core.pc.lan import is_rfc1918_or_ula

ASK_PORT: Final = 7000
PORTS: Final = (6666, 6667, ASK_PORT)
LISTEN_SECONDS: Final = 20.0
MAX_LISTEN_SECONDS: Final = 3600.0
MAX_MESSAGE_BYTES: Final = 65535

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


class ProbeError(Exception):
    """The probe cannot go on; the message is for the person."""


@dataclass(frozen=True, slots=True)
class Device:
    id: str
    address: str
    version: str | None
    product_key: str | None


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


def announced_device(fields: dict[str, Any], address: str) -> Device | None:
    """The device of an announcement; `None` for the question of an app, which has no id."""

    def plain(name: str) -> str | None:
        # What came from the network goes to the terminal: nothing but letters, digits and marks.
        value = fields.get(name)
        return (
            value
            if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", value)
            else None
        )

    device_id = plain("gwId")
    # The last four characters are shown: of a shorter id they would tell too much.
    if device_id is None or len(device_id) < 8:  # noqa: PLR2004
        return None
    return Device(device_id, address, plain("version"), plain("productKey"))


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


# --- output ---


def report(device: Device, full: bool) -> dict[str, str | None]:
    shown = {
        "version": device.version,
        "productKey": device.product_key,
        "id_end": device.id[-4:],
        "known": KNOWN_PRODUCTS.get(device.product_key or ""),
    }
    return shown | ({"id": device.id, "address": device.address} if full else {})


def line(device: Device, full: bool) -> str:
    shown = report(device, full)
    parts = [f"version {shown['version'] or '?'}", f"productKey {shown['productKey'] or '?'}"]
    if full:
        parts += [f"id {device.id}", f"address {device.address}"]
    else:
        parts.append(f"id ...{shown['id_end']}")
    if shown["known"]:
        parts.append(f"known: {shown['known']}")
    return "  ".join(parts)


def note(text: str) -> None:
    print(f"probe_tuya: {text}", file=sys.stderr)


def probe(options: argparse.Namespace) -> int:
    networks = home_networks()
    if not networks:
        raise ProbeError("this computer is in no home network")
    opened: dict[int, socket.socket] = {}
    not_heard: list[int] = []
    try:
        for port in PORTS:
            try:
                opened[port] = open_port(port)
            except OSError:
                not_heard.append(port)
                note(f"port {port} is taken by another program, and is not listened to")
        if not opened:
            raise ProbeError("no port is left to listen to")
        # The answer comes to the same port: with it taken, asking would be of no use.
        asked = not options.listen_only and ASK_PORT in opened and ask(networks, ASK_PORT)
        if not asked and not options.listen_only:
            note("the question was not sent; only devices that announce themselves will appear")
        devices, unread = listen(list(opened.values()), networks, options.seconds)
    finally:
        for listener in opened.values():
            listener.close()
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
        note(f"{unread} messages of the home network are broken or not of this protocol")
    if not devices:
        note("no device was heard")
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
    parser.add_argument("--listen-only", action="store_true", help="do not ask")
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
