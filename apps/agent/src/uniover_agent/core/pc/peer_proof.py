"""Which key signed the offer of a direct channel.

The app signs the DTLS fingerprint of its offer with the key that never leaves the device, and the
offer itself carries the public key and the signature (`a=x-uniover-peer:<key>.<signature>`, both
base64url). The DTLS handshake completes only with the holder of that fingerprint, so a valid proof
names who is on the other end, whatever the message around the offer says.
"""

import base64
import hashlib
from typing import Final

from cryptography.exceptions import InvalidSignature, UnsupportedAlgorithm
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
from cryptography.hazmat.primitives.serialization import load_der_public_key

PROOF_ATTRIBUTE: Final = "a=x-uniover-peer:"
FINGERPRINT_ATTRIBUTE: Final = "a=fingerprint:"
# The same text as in the app (`peer-proof.ts`): the label keeps the signature from serving another
# purpose of the same key.
MESSAGE_PREFIX: Final = "uniover-direct-peer|v1|"
# r and s of P-256, as the browser returns them.
_INTEGER_BYTES: Final = 32


def proven_peer(sdp: str) -> str | None:
    """The SHA-256 of the key that signed the one fingerprint of the offer; `None` if not proven."""
    # The lines are split as the WebRTC library splits them: both read the same fingerprints.
    lines = sdp.splitlines()
    proofs = _values(lines, PROOF_ATTRIBUTE)
    fingerprints = _values(lines, FINGERPRINT_ATTRIBUTE)
    if len(proofs) != 1 or len(fingerprints) != 1:
        return None
    key_text, _, signature_text = proofs.pop().partition(".")
    try:
        encoded = _decode(key_text)
        signature = _decode(signature_text)
        key = load_der_public_key(encoded)
        if (
            not isinstance(key, ec.EllipticCurvePublicKey)
            or not isinstance(key.curve, ec.SECP256R1)
            or len(signature) != 2 * _INTEGER_BYTES
        ):
            return None
        key.verify(
            encode_dss_signature(
                int.from_bytes(signature[:_INTEGER_BYTES]),
                int.from_bytes(signature[_INTEGER_BYTES:]),
            ),
            f"{MESSAGE_PREFIX}{fingerprints.pop()}".encode(),
            ec.ECDSA(hashes.SHA256()),
        )
    except ValueError, UnsupportedAlgorithm, InvalidSignature:
        return None
    return hashlib.sha256(encoded).hexdigest()


def _values(lines: list[str], attribute: str) -> set[str]:
    return {line.removeprefix(attribute).strip() for line in lines if line.startswith(attribute)}


def _decode(text: str) -> bytes:
    return base64.b64decode(text + "=" * (-len(text) % 4), altchars=b"-_", validate=True)
