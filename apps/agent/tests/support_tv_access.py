"""The phone, the TV and the window of a delivery, faked. Every value here is invented."""

import base64
import json
import os
from collections.abc import Callable
from pathlib import Path
from typing import Any

from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.hashes import SHA256
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from uniover_agent.core import Command, CommandResult
from uniover_agent.core.tv.access import PhonePermission, TvAccess

VECTORS_FILE = Path(__file__).resolve().parents[3] / "contracts" / "tv" / "seal.v1.json"
AGENT, TV, OTHER_TV = "pc-casa", "3f9a1c0b7d2e4a68", "00000000000000a2"
FIRST = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e02"
SECOND = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e04"
TOKEN = 'fake\n"token"\u2028&=%/#\x00'
CONTENT = {
    "name": "UniOver Phone",
    "token": TOKEN,
    "device": "synthetic-device-0001",
    "certificate": "77d728dc3ad9ac2475366d2932a039b65919cae6b8320f5b6b5f87f09971a205",
}


def seal(  # noqa: PLR0913 - one for each authenticated value
    public_key: str,
    content: str | None = None,
    *,
    purpose: str = "uniover-tv-access-v1",
    agent: str = AGENT,
    tv: str = TV,
    transfer: str = FIRST,
) -> str:
    """What the app does, with its own code: `contracts/README.md` gives the parameters."""
    text = "\n".join((purpose, agent, tv, transfer, public_key)).encode()
    pair = ec.generate_private_key(ec.SECP256R1())
    point = base64.b64decode(public_key)
    shared = pair.exchange(
        ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), point)
    )
    key = HKDF(SHA256(), 32, salt=b"", info=text).derive(shared)
    nonce = os.urandom(12)
    plain = (json.dumps(CONTENT) if content is None else content).encode()
    mine = pair.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
    return base64.b64encode(mine + nonce + AESGCM(key).encrypt(nonce, plain, text)).decode()


class FakeTv:
    def __init__(self) -> None:
        self.driven, self.is_asking, self.has_permission = TV, False, False
        self.proved: list[PhonePermission] = []
        self.forgotten: list[tuple[str, str]] = []
        self.kept: dict[str, str] = {}
        self.answer: str | Exception = "ok"
        self.during: Callable[[], Any] | None = None

    def asking(self) -> bool:
        return self.is_asking

    def drives(self, tv_id: str) -> bool:
        return tv_id == self.driven

    def allowed(self) -> bool:
        return self.has_permission

    async def prove(self, tv_id: str, delivery: str, permission: PhonePermission) -> str:
        self.proved.append(permission)
        if self.during is not None:
            await self.during()
        if isinstance(self.answer, Exception):
            raise self.answer
        self.kept[tv_id] = delivery
        return self.answer

    async def forget(self, tv_id: str, delivery: str) -> None:
        self.forgotten.append((tv_id, delivery))
        if self.kept.get(tv_id) == delivery:
            del self.kept[tv_id]


class FakeWindow:
    def __init__(self) -> None:
        self.unlocked, self.appears = True, True
        self.shown: list[tuple[str, str]] = []
        self.closes = 0
        self.ended = False
        self.closed: Callable[[], None] = lambda: None

    def available(self) -> bool:
        return self.unlocked

    async def show(self, name: str, code: str, closed: Callable[[], None]) -> bool:
        self.shown.append((name, code))
        self.closed = closed
        return self.appears

    def close(self) -> None:
        self.closes += 1

    async def aclose(self) -> None:
        self.ended = True


def message_type_of(kind: str) -> str:
    return f"tv.access.{kind}.v2" if kind == "drop" else f"tv.access.{kind}.v1"


async def send(access: TvAccess, kind: str, **body: str) -> CommandResult:
    message_type = message_type_of(kind)
    return await access.handlers()[message_type](Command(f"{kind}-id", message_type, body))


async def begin(access: TvAccess, transfer: str = FIRST, tv: str = TV) -> CommandResult:
    command = Command(SECOND, "tv.access.begin.v1", {"transferId": transfer, "tvId": tv})
    command.body["name"] = "Sala"
    return await access.handlers()[command.type](command)


async def drop(access: TvAccess, transfer: str = FIRST, tv: str = TV) -> CommandResult:
    return await send(access, "drop", transferId=transfer, tvId=tv)


async def put(access: TvAccess, sealed: str, transfer: str = FIRST, tv: str = TV) -> CommandResult:
    return await send(access, "put", transferId=transfer, tvId=tv, sealed=sealed)
