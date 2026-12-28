"""A robot of version 3.3 on loopback, with its own messages and encryption (synthetic data)."""

import asyncio
import binascii
import contextlib
import hashlib
import json
import socket
import struct
from collections.abc import Awaitable, Callable
from typing import Any

from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

from uniover_agent.adapters.vacuum_tuya import TuyaVacuum
from uniover_agent.ports.vacuum import VacuumRobot

DEVICE = "synthetic0device0a1b2"
KEY = "Synthetic+Key#01"
OTHER_KEY = "Synthetic+Key#02"
KNOWN = "kljjvealoaepeysi"
COMMAND, REPORT, READ = 7, 8, 10
VERSION_HEADER = b"3.3" + bytes(12)
ANNOUNCEMENT_KEY = hashlib.md5(b"yGAdlopoPVldABfn", usedforsecurity=False).digest()
# On loopback, and nobody listens there.
EMPTY_ADDRESS = "127.0.0.9"
STATE: dict[str, Any] = {
    "1": False, "2": False, "5": "charging", "6": 42, "7": 31, "8": 87, "9": "normal", "10": "low",
    "17": 9000, "28": 0, "32": "of the maker",
}  # fmt: skip


def seal(key: bytes, text: str) -> bytes:
    data = text.encode()
    fill = 16 - len(data) % 16
    encryptor = Cipher(algorithms.AES(key), modes.ECB()).encryptor()  # noqa: S305
    return encryptor.update(data + bytes([fill]) * fill) + encryptor.finalize()


def unseal(key: bytes, sealed: bytes) -> str | None:
    decryptor = Cipher(algorithms.AES(key), modes.ECB()).decryptor()  # noqa: S305
    data = decryptor.update(sealed) + decryptor.finalize()
    try:
        text = data[: -data[-1]].decode()
    except UnicodeDecodeError:
        return None
    return text if text.startswith("{") else None


def frame(sequence: int, command: int, body: bytes) -> bytes:
    data = struct.pack(">4I", 0x55AA, sequence, command, len(body) + 8) + body
    return data + struct.pack(">2I", binascii.crc32(data), 0xAA55)


def announcement(device: str = DEVICE, **fields: Any) -> bytes:
    said = {"ip": "192.168.0.77", "gwId": device, "productKey": KNOWN, "version": "3.3"} | fields
    return frame(0, 0x13, bytes(4) + seal(ANNOUNCEMENT_KEY, json.dumps(said)))


class FakeRobot:
    """`faults` says what is wrong with the answer to each kind of message:

    `silent` (no answer), `late` (it waits for `release`), `closed` (the connection ends without
    one), `cut` (it ends in the middle), `checksum`, `huge` and `short` (a wrong length), `refused`,
    `empty`, `no state` and `deep` (what the key opens is not a state).
    """

    def __init__(self) -> None:
        self.key = KEY
        self.points = dict(STATE)
        self.faults: dict[int, str] = {}
        self.faults_after_command: dict[int, str] = {}
        self.release = asyncio.Event()
        self.connections = 0
        self.received = 0
        self.commands: list[dict[str, Any]] = []
        self.wrong: list[str] = []
        self.port = 0

    async def __aenter__(self) -> FakeRobot:
        self._server = await asyncio.start_server(self._serve, "127.0.0.1", 0)
        self.port = self._server.sockets[0].getsockname()[1]
        return self

    async def __aexit__(self, *_: object) -> None:
        self.release.set()
        self._server.close()

    async def _serve(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        self.connections += 1
        with contextlib.suppress(OSError, EOFError):
            while True:
                header = await reader.readexactly(16)
                _, sequence, command, length = struct.unpack(">4I", header)
                rest = await reader.readexactly(length)
                self.received += 16 + length
                if header + rest != frame(sequence, command, rest[:-8]):
                    self.wrong.append("a message that is not whole")
                    break
                if not await self._answer(writer, sequence, command, rest[:-8]):
                    break
        writer.close()

    async def _answer(
        self, writer: asyncio.StreamWriter, sequence: int, command: int, body: bytes
    ) -> bool:
        reply = self._read(body) if command == READ else self._obey(body)
        fault = self.faults.get(command)
        if command == COMMAND:
            self.faults |= self.faults_after_command
        if fault == "silent":
            return True
        if fault == "closed":
            return False
        if fault == "late":
            await self.release.wait()
        if fault == "no state":
            reply = seal(self.key.encode(), "json obj data unvalid")
        elif fault == "deep":
            reply = seal(self.key.encode(), '{"dps":' + "[" * 12_000)
        elif fault == "empty":
            reply = b""
        code = struct.pack(">I", fault == "refused")
        message = bytearray(frame(sequence, command, code + reply))
        if fault == "checksum":
            message[-6] ^= 1
        elif fault in ("huge", "short"):
            message[12:16] = struct.pack(">I", 0xFFFFFFFF if fault == "huge" else 3)
        # The robot also says by itself what changed, before it answers.
        report = VERSION_HEADER + seal(self.key.encode(), '{"dps":{"8":1}}')
        writer.write(frame(0, REPORT, bytes(4) + report))
        writer.write(message[:-5] if fault == "cut" else message)
        await writer.drain()
        return fault != "cut"

    def _read(self, body: bytes) -> bytes:
        self._opened(body, "gwId")
        # With another key the robot answers all the same, and only its own key opens that.
        return seal(self.key.encode(), json.dumps({"devId": DEVICE, "dps": self.points}))

    def _obey(self, body: bytes) -> bytes:
        if not body.startswith(VERSION_HEADER):
            self.wrong.append("a command without its header")
        sent = self._opened(body[len(VERSION_HEADER) :], "devId")
        self.commands.append(sent["dps"])
        if self.faults.get(COMMAND) != "refused":
            self.points |= sent["dps"]
        return b""

    def _opened(self, sealed: bytes, identity: str) -> dict[str, Any]:
        text = unseal(self.key.encode(), sealed)
        if text is None:
            return {"dps": {}}
        said: dict[str, Any] = json.loads(text)
        # A real one does not answer a message with spaces.
        if " " in text or said[identity] != DEVICE or not said["t"].isdigit():
            self.wrong.append(text)
        return said


async def announcing[T](
    port: int, message: bytes, work: Callable[[], Awaitable[T]], source: str = "127.0.0.1"
) -> T:
    """Does the work while a device repeats its announcement, as a real one does."""

    async def repeat() -> None:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as voice:
            voice.bind((source, 0))
            while True:
                with contextlib.suppress(OSError):
                    voice.sendto(message, ("127.0.0.1", port))
                await asyncio.sleep(0.02)

    voice = asyncio.create_task(repeat())
    try:
        return await work()
    finally:
        voice.cancel()


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        probe.bind(("127.0.0.1", 0))
        port: int = probe.getsockname()[1]
        return port


def robot_at(address: str = "127.0.0.1", **fields: str) -> VacuumRobot:
    known = {"device": DEVICE, "product": KNOWN, "version": "3.3", "key": KEY}
    return VacuumRobot(address=address, **(known | fields))


def loopback() -> Callable[[str], bool]:
    return lambda address: address.startswith("127.")


def vacuum_for(robot: FakeRobot, **limits: Any) -> TuyaVacuum:
    known: dict[str, Any] = {"port": robot.port, "heard": (), "home": loopback}
    return TuyaVacuum(**(known | limits))
