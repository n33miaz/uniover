"""Opens what the phone sealed for one delivery: P-256, HKDF-SHA256 and AES-256-GCM.

The parameters are in `contracts/README.md`. Each kind of delivery has its own purpose and fields.
"""

import base64
import hashlib
import json
from collections.abc import Callable, Mapping
from typing import Final

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.hashes import SHA256
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from uniover_agent.core.tv.access import SealedInvalid

# What each field of the content has to pass; there is no other field.
type Fields = Mapping[str, Callable[[str], object]]

_CROCKFORD: Final = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
_POINT, _NONCE_END = 65, 77


class DeliverySeal:
    """The pair of one delivery, in memory, for one use. `ids`: this PC, the device and it."""

    def __init__(
        self,
        purpose: str,
        ids: tuple[str, str, str],
        fields: Fields,
        private: ec.EllipticCurvePrivateKey | None = None,
    ) -> None:
        pair = private or ec.generate_private_key(ec.SECP256R1())
        self._private: ec.EllipticCurvePrivateKey | None = pair
        self._fields = fields
        point = pair.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
        self.public_key = base64.b64encode(point).decode()
        values = (purpose, *ids, self.public_key)
        if any("\n" in value for value in values):
            raise ValueError("a line break would make the text ambiguous")
        self._text = "\n".join(values).encode()
        bits = int.from_bytes(hashlib.sha256(self._text).digest()[:10])
        digits = "".join(_CROCKFORD[bits >> shift & 31] for shift in range(75, -1, -5))
        self.code = "-".join(digits[at : at + 4] for at in range(0, 16, 4))

    def open_fields(self, sealed: str) -> dict[str, str]:
        private, self._private = self._private, None
        if private is None:
            raise SealedInvalid
        try:
            raw = base64.b64decode(sealed, validate=True)
            phone = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), raw[:_POINT])
            secret = private.exchange(ec.ECDH(), phone)
            key = HKDF(SHA256(), 32, salt=None, info=self._text).derive(secret)
            nonce, text = raw[_POINT:_NONCE_END], raw[_NONCE_END:]
            return _content(AESGCM(key).decrypt(nonce, text, self._text), self._fields)
        except ValueError, InvalidTag, RecursionError:
            raise SealedInvalid from None


def _content(content: bytes, fields: Fields) -> dict[str, str]:
    # As pairs, so that a repeated field is seen; a JSON list stays a list.
    pairs = json.loads(content.decode(), object_pairs_hook=tuple)
    if not isinstance(pairs, tuple) or sorted(key for key, _ in pairs) != sorted(fields):
        raise ValueError
    for key, value in pairs:
        if not isinstance(value, str) or not fields[key](value):
            raise ValueError
        value.encode()  # half a surrogate pair is not text
    return dict(pairs)
