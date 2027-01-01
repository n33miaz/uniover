"""Opens what the phone sealed for one delivery: P-256, HKDF-SHA256 and AES-256-GCM.

The parameters are in `contracts/README.md` and the vectors in `contracts/tv/seal.v1.json`.
"""

import base64
import hashlib
import json
import re
from collections.abc import Callable
from typing import Final

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.hashes import SHA256
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from uniover_agent.core.tv.access import PhonePermission, SealedInvalid, phone_token_fits

PURPOSE: Final = "uniover-tv-access-v1"
_CROCKFORD: Final = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
_POINT, _NONCE_END = 65, 77
# `fullmatch`: `$` would take a line break at the end.
_FIELDS: Final[dict[str, Callable[[str], object]]] = {
    "name": re.compile("UniOver Phone").fullmatch,
    "token": phone_token_fits,
    "device": re.compile("[0-9a-z-]{8,64}").fullmatch,
    "certificate": re.compile("[0-9a-f]{64}").fullmatch,
}


class SealKey:
    """The pair of one delivery, in memory, for one use."""

    def __init__(
        self,
        agent_id: str,
        tv_id: str,
        transfer_id: str,
        private: ec.EllipticCurvePrivateKey | None = None,
    ) -> None:
        pair = private or ec.generate_private_key(ec.SECP256R1())
        self._private: ec.EllipticCurvePrivateKey | None = pair
        point = pair.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
        self.public_key = base64.b64encode(point).decode()
        values = (PURPOSE, agent_id, tv_id, transfer_id, self.public_key)
        if any("\n" in value for value in values):
            raise ValueError("a line break would make the text ambiguous")
        self._text = "\n".join(values).encode()
        bits = int.from_bytes(hashlib.sha256(self._text).digest()[:10])
        digits = "".join(_CROCKFORD[bits >> shift & 31] for shift in range(75, -1, -5))
        self.code = "-".join(digits[at : at + 4] for at in range(0, 16, 4))

    def open(self, sealed: str) -> PhonePermission:
        private, self._private = self._private, None
        if private is None:
            raise SealedInvalid
        try:
            raw = base64.b64decode(sealed, validate=True)
            phone = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), raw[:_POINT])
            secret = private.exchange(ec.ECDH(), phone)
            key = HKDF(SHA256(), 32, salt=None, info=self._text).derive(secret)
            nonce, text = raw[_POINT:_NONCE_END], raw[_NONCE_END:]
            return _permission(AESGCM(key).decrypt(nonce, text, self._text))
        except ValueError, InvalidTag, RecursionError:
            raise SealedInvalid from None


def _permission(content: bytes) -> PhonePermission:
    # As pairs, so that a repeated field is seen; a JSON list stays a list.
    pairs = json.loads(content.decode(), object_pairs_hook=tuple)
    if not isinstance(pairs, tuple) or sorted(key for key, _ in pairs) != sorted(_FIELDS):
        raise ValueError
    for key, value in pairs:
        if not isinstance(value, str) or not _FIELDS[key](value):
            raise ValueError
        value.encode()  # half a surrogate pair is not text
    return PhonePermission(**dict(pairs))
