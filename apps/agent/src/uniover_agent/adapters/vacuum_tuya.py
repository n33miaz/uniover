"""The robot vacuum of the Tuya platform, version 3.3, over TCP on the local network.

One connection for each request, so a late answer is never the one of the next. A command reads,
sends once and reads again: before the sending, silence is `unreachable`; after it, `uncertain`.
Only a reading looks for a robot that left its address, by the announcements that it repeats.
"""

# The format of the messages, of the encryption and of the announcements was adapted from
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

import asyncio
import binascii
import hashlib
import json
import re
import socket
import struct
import time
from collections.abc import AsyncIterator, Callable, Mapping, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass, replace
from functools import cache
from importlib import resources
from typing import Any, Final

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from uniover_agent.adapters import local_networks
from uniover_agent.adapters.tv_discovery import on_searched_network, targets_of
from uniover_agent.core.pc.lan import is_rfc1918_or_ula
from uniover_agent.core.vacuum import Entry, controls_of, points_of
from uniover_agent.ports.vacuum import (
    Controls,
    Refusal,
    VacuumReading,
    VacuumRefused,
    VacuumRobot,
)

VERSION: Final = "3.3"
ROBOT_PORT: Final = 6668
# Where the announcements arrive: versions 3.1, 3.3 and 3.5.
PORTS: Final = (6666, 6667, 7000)
# For the connection, and for each answer.
STEP_SECONDS: Final = 3.0
LISTEN_SECONDS: Final = 20.0

# The same for every device and published: it hides nothing, it only is the format.
ANNOUNCEMENT_KEY: Final = hashlib.md5(b"yGAdlopoPVldABfn", usedforsecurity=False).digest()
HEADER_55AA: Final = struct.Struct(">4I")  # prefix, sequence, command, length of what follows
END_55AA: Final = struct.Struct(">2I")  # CRC-32, suffix
HEADER_6699: Final = struct.Struct(">IHIII")  # prefix, unknown, sequence, command, length
PREFIX_55AA: Final = b"\x00\x00\x55\xaa"
SUFFIX_55AA: Final = 0xAA55
PREFIX_6699: Final = b"\x00\x00\x66\x99"
SUFFIX_6699: Final = b"\x00\x00\x99\x66"
RETURN_CODE_BYTES: Final = 4
NONCE_BYTES: Final = 12
# Far above what a robot sends. A longer message is refused before there is memory for it.
MAX_LENGTH: Final = 16 * 1024

_COMMAND: Final = 7
_READ: Final = 10
# Goes before the content of a command, and not of a question.
_VERSION_HEADER: Final = VERSION.encode().ljust(15, b"\x00")
_KEY: Final = re.compile(r"[\x21-\x7e]{16}")
# The connection failed or ended, the time is over (an `OSError`), or what came is no message.
_NO_ANSWER: Final = (OSError, EOFError, ValueError)

# Says if an address may be contacted, by the networks where the PC is at that moment.
type Home = Callable[[], Callable[[str], bool]]


# --- messages ---


def _seal(key: bytes, data: bytes) -> bytes:
    encryptor = Cipher(algorithms.AES(key), modes.ECB()).encryptor()  # noqa: S305
    padder = padding.PKCS7(128).padder()
    padded = padder.update(data) + padder.finalize()
    return encryptor.update(padded) + encryptor.finalize()


def _open_ecb(key: bytes, data: bytes) -> bytes:
    decryptor = Cipher(algorithms.AES(key), modes.ECB()).decryptor()  # noqa: S305
    unpadder = padding.PKCS7(128).unpadder()
    padded = decryptor.update(data) + decryptor.finalize()
    return unpadder.update(padded) + unpadder.finalize()


def _frame(sequence: int, command: int, body: bytes) -> bytes:
    length = len(body) + END_55AA.size
    data = HEADER_55AA.pack(int.from_bytes(PREFIX_55AA), sequence, command, length) + body
    return data + END_55AA.pack(binascii.crc32(data), SUFFIX_55AA)


def _open_55aa(message: bytes) -> tuple[int, bytes]:
    """What a device of versions 3.1 to 3.4 says: its return code and the content."""
    *_, length = HEADER_55AA.unpack_from(message)
    end = HEADER_55AA.size + length - END_55AA.size
    if END_55AA.unpack_from(message, end) != (binascii.crc32(message[:end]), SUFFIX_55AA):
        raise ValueError("a broken message")
    content = HEADER_55AA.size + RETURN_CODE_BYTES
    return int.from_bytes(message[HEADER_55AA.size : content]), message[content:end]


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


def _fields(payload: bytes | str) -> dict[str, Any] | None:
    """`None` when it is not an object."""
    try:
        fields = json.loads(payload)
    except ValueError, RecursionError:
        return None
    return fields if isinstance(fields, dict) else None


def read_message(message: bytes) -> dict[str, Any] | None:
    """The fields of one announcement; `None` when it is broken or of something else."""
    try:
        if message.startswith(PREFIX_6699):
            return _fields(_open_6699(message))
        if message.startswith(PREFIX_55AA):
            _, message = _open_55aa(message)
        # Only version 3.1 does not encrypt it.
        plain = message.startswith(b"{")
        return _fields(message if plain else _open_ecb(ANNOUNCEMENT_KEY, message))
    except ValueError, struct.error, InvalidTag:
        return None


# --- network ---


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


def home_addresses() -> Callable[[str], bool]:
    """Allows another device of the private networks where this PC is now. Reads the cards."""
    cards = local_networks.local_interfaces()
    targets = targets_of(cards)
    return lambda address: (
        is_rfc1918_or_ula(address) and on_searched_network(address, targets, cards or [])
    )


class _Announcements(asyncio.DatagramProtocol):
    """Waits for the announcement of one device: where it came from, and what it says."""

    def __init__(self, device: str, allowed: Callable[[str], bool]) -> None:
        self.found: asyncio.Future[tuple[str, dict[str, Any]]] = (
            asyncio.get_running_loop().create_future()
        )
        self._device = device
        self._allowed = allowed

    def datagram_received(self, data: bytes, addr: tuple[str | Any, int]) -> None:
        if self.found.done() or not self._allowed(addr[0]):
            return
        fields = read_message(data)
        if fields and fields.get("gwId") == self._device:
            self.found.set_result((addr[0], fields))


@dataclass(slots=True)
class _Connection:
    reader: asyncio.StreamReader
    writer: asyncio.StreamWriter
    step: float
    sequence: int = 0

    async def ask(self, command: int, body: bytes) -> tuple[int, bytes]:
        """The return code and the content of the answer; one of `_NO_ANSWER` without it."""
        async with asyncio.timeout(self.step):
            self.sequence += 1
            self.writer.write(_frame(self.sequence, command, body))
            await self.writer.drain()
            while True:
                answered, message = await self._message()
                # The robot also says by itself what changed: that is not the answer.
                if answered == command:
                    return _open_55aa(message)

    async def _message(self) -> tuple[int, bytes]:
        header = await self.reader.readexactly(HEADER_55AA.size)
        _, _, command, length = HEADER_55AA.unpack(header)
        shortest = RETURN_CODE_BYTES + END_55AA.size
        if not header.startswith(PREFIX_55AA) or not shortest <= length <= MAX_LENGTH:
            raise ValueError("not a message")
        return command, header + await self.reader.readexactly(length)


# --- robot ---


@cache
def products() -> Mapping[str, Sequence[Entry]]:
    """The controls of each product of the table, a copy of `contracts/vacuum/products.json`."""
    table = resources.files("uniover_agent.adapters") / "vacuum_products.json"
    listed = json.loads(table.read_text(encoding="utf-8"))["products"]
    return {item["product"]: item["controls"] for item in listed}


def _entries(robot: VacuumRobot) -> Sequence[Entry]:
    entries = products().get(robot.product)
    if entries is None or robot.version != VERSION:
        raise VacuumRefused(Refusal.NOT_KNOWN)
    return entries


def _content(robot: VacuumRobot, **more: object) -> bytes:
    fields = {"devId": robot.device, "uid": robot.device, "t": str(int(time.time())), **more}
    # A robot does not answer a message with spaces.
    return _seal(robot.key.encode(), json.dumps(fields, separators=(",", ":")).encode())


class TuyaVacuum:
    """`RobotVacuum` for the products of the table. Any other gets no connection."""

    def __init__(
        self,
        *,
        port: int = ROBOT_PORT,
        heard: Sequence[int] = PORTS,
        step: float = STEP_SECONDS,
        listen: float = LISTEN_SECONDS,
        home: Home = home_addresses,
    ) -> None:
        self._port = port
        self._heard = heard
        self._step = step
        self._listen = listen
        self._home = home
        # The ports are fixed: a second one listening at the same time would not have them.
        self._listening = asyncio.Lock()
        # An address, a robot and a key that it refused. A robot may stop answering after many
        # wrong ones, so none goes again.
        self._refused: set[tuple[str, str, str]] = set()

    async def read(self, robot: VacuumRobot) -> VacuumReading:
        try:
            return await self._read_at(robot)
        except VacuumRefused as refused:
            if refused.code is not Refusal.UNREACHABLE:
                raise
        moved = await self._find(robot)
        # Announced where it did not answer: it would be the same try again.
        if moved is None or moved.address == robot.address:
            raise VacuumRefused(Refusal.UNREACHABLE)
        return await self._read_at(moved)

    async def _read_at(self, robot: VacuumRobot) -> VacuumReading:
        entries = _entries(robot)
        async with self._connected(robot) as connection:
            points = await self._points(connection, robot)
        return VacuumReading(controls_of(entries, points), robot.address)

    async def command(self, robot: VacuumRobot, control: str, value: str | bool | None) -> Controls:
        entries = _entries(robot)
        points = points_of(entries, control, value)
        async with self._connected(robot) as connection:
            # A robot that does not answer, or that has another key, gets no command.
            await self._points(connection, robot)
            content = _VERSION_HEADER + _content(robot, dps=points)
            try:
                code, _ = await connection.ask(_COMMAND, content)
            except _NO_ANSWER:
                raise VacuumRefused(Refusal.UNCERTAIN) from None
            if code != 0:
                raise VacuumRefused(Refusal.FAILED)
            try:
                after = await self._points(connection, robot)
            except VacuumRefused:
                raise VacuumRefused(Refusal.UNCERTAIN) from None
        return controls_of(entries, after)

    @asynccontextmanager
    async def _connected(self, robot: VacuumRobot) -> AsyncIterator[_Connection]:
        """Every connection passes here: none leaves the home or takes a key already refused."""
        if not _KEY.fullmatch(robot.key):
            raise VacuumRefused(Refusal.FAILED)
        if (robot.address, robot.device, robot.key) in self._refused:
            raise VacuumRefused(Refusal.NOT_PAIRED)
        try:
            async with asyncio.timeout(self._step):
                allowed = await asyncio.to_thread(self._home)
                if not allowed(robot.address):
                    raise VacuumRefused(Refusal.UNREACHABLE)
                reader, writer = await asyncio.open_connection(robot.address, self._port)
        except OSError:
            raise VacuumRefused(Refusal.UNREACHABLE) from None
        try:
            yield _Connection(reader, writer, self._step)
        finally:
            writer.close()

    async def _points(self, connection: _Connection, robot: VacuumRobot) -> dict[str, Any]:
        """The data points, by number."""
        try:
            _, sealed = await connection.ask(_READ, _content(robot, gwId=robot.device))
        except _NO_ANSWER:
            raise VacuumRefused(Refusal.UNREACHABLE) from None
        try:
            # With a wrong key the end may look right by chance, and the text does not.
            text = _open_ecb(robot.key.encode(), sealed).decode() if sealed else ""
        except ValueError:
            self._refused.add((robot.address, robot.device, robot.key))
            raise VacuumRefused(Refusal.NOT_PAIRED) from None
        points = (_fields(text) or {}).get("dps")
        if not isinstance(points, dict):
            raise VacuumRefused(Refusal.FAILED)
        return points

    async def _find(self, robot: VacuumRobot) -> VacuumRobot | None:
        """The robot as it announces itself now; `None` when it was not heard."""
        async with self._listening:
            waiting = _Announcements(robot.device, await asyncio.to_thread(self._home))
            opened: list[asyncio.DatagramTransport] = []
            try:
                for port in self._heard:
                    try:
                        listener = open_port(port)
                    except OSError:
                        continue  # another program has it
                    transport, _ = await asyncio.get_running_loop().create_datagram_endpoint(
                        lambda: waiting, sock=listener
                    )
                    opened.append(transport)
                if not opened:
                    return None
                async with asyncio.timeout(self._listen):
                    address, said = await waiting.found
            except TimeoutError:
                return None
            finally:
                for transport in opened:
                    transport.close()
        # What it announces may have changed too, and is checked again before the connection.
        product = str(said.get("productKey", robot.product))
        version = str(said.get("version", robot.version))
        return replace(robot, address=address, product=product, version=version)
