"""The proof for the sign-in screen (ADR 0046, required test 2): its own domain, one PC, one use.

The vector file is shared with the API tests: both ends must build and accept the same bytes."""

import json
from pathlib import Path
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

from uniover_agent.core.pc.unlock_gate import (
    MAX_PROOF_SECONDS,
    PRELOGON_DOMAIN,
    PROOF_DOMAIN,
    Challenges,
    SignedProofs,
    UnlockGate,
    encode_proof,
    proof_message,
)

VECTORS = (
    Path(__file__).resolve().parents[3]
    / "contracts"
    / "agent"
    / "secure-desktop"
    / "vectors"
    / "prelogon-proof.v1.json"
)
needs_vectors = pytest.mark.skipif(not VECTORS.is_file(), reason="contracts/ is out of reach")
KEY = Ed25519PrivateKey.generate()
DEVICE, SESSION = "pc-sala", 1


def load() -> list[dict[str, Any]]:
    if not VECTORS.is_file():
        return []
    vectors: list[dict[str, Any]] = json.loads(VECTORS.read_text(encoding="utf-8"))["vectors"]
    return vectors


def _verifier(
    vector: dict[str, Any], *, domain: bytes = PRELOGON_DOMAIN, **changes: Any
) -> SignedProofs:
    """The check of the helper, with the code of the vector already given and still open."""
    code = bytes.fromhex(vector["code"])
    challenges = Challenges(lambda: 0.0, random=lambda _size: code)
    assert challenges.issue() == code
    where = {"device": vector["device"], "session": vector["session"], **changes}
    key = Ed25519PublicKey.from_public_bytes(bytes.fromhex(vector["publicKey"]))
    return SignedProofs((key,), where["device"], where["session"], challenges, domain=domain)


def _signed(nonce: bytes, seconds: int = 60, *, domain: bytes = PRELOGON_DOMAIN) -> bytes:
    message = proof_message(DEVICE, SESSION, nonce, seconds, domain=domain)
    return encode_proof(nonce, seconds, KEY.sign(message))


@needs_vectors
@pytest.mark.parametrize("vector", load(), ids=lambda v: v["device"])
def test_the_signed_bytes_match_the_vector(vector: dict[str, Any]) -> None:
    message = proof_message(
        vector["device"],
        vector["session"],
        bytes.fromhex(vector["code"]),
        vector["seconds"],
        domain=PRELOGON_DOMAIN,
    )
    assert message.hex() == vector["message"]


@needs_vectors
@pytest.mark.parametrize("vector", load(), ids=lambda v: v["device"])
def test_the_vector_proof_is_accepted_once(vector: dict[str, Any]) -> None:
    verify = _verifier(vector)
    proof = bytes.fromhex(vector["proof"])
    assert verify(proof) == vector["seconds"]
    assert verify(proof) is None


@needs_vectors
@pytest.mark.parametrize("vector", load(), ids=lambda v: v["device"])
def test_a_proof_for_another_pc_or_session_is_refused(vector: dict[str, Any]) -> None:
    proof = bytes.fromhex(vector["proof"])
    assert _verifier(vector, device="outro-pc")(proof) is None
    assert _verifier(vector, session=vector["session"] - 1)(proof) is None


@needs_vectors
@pytest.mark.parametrize("vector", load(), ids=lambda v: v["device"])
def test_the_lock_screen_and_the_sign_in_screen_never_share_a_proof(
    vector: dict[str, Any],
) -> None:
    here, lock = bytes.fromhex(vector["proof"]), bytes.fromhex(vector["lockScreenProof"])
    assert _verifier(vector)(lock) is None
    assert _verifier(vector, domain=PROOF_DOMAIN)(here) is None
    assert _verifier(vector, domain=PROOF_DOMAIN)(lock) == vector["seconds"]


def test_an_expired_code_or_window_opens_nothing() -> None:
    now = [0.0]
    challenges = Challenges(lambda: now[0], seconds=120.0)
    verify = SignedProofs((KEY.public_key(),), DEVICE, SESSION, challenges, domain=PRELOGON_DOMAIN)
    gate = UnlockGate(verify, lambda: now[0], challenges=challenges)
    gate.arm()
    connection = object()
    late = gate.challenge()
    assert late is not None
    now[0] = 121.0
    assert not gate.authorize(_signed(late), connection)
    fresh = gate.challenge()
    assert fresh is not None
    assert gate.authorize(_signed(fresh, 30), connection)
    assert gate.open(connection)
    now[0] += 30.0
    assert not gate.open(connection)
    assert not gate.authorize(_signed(fresh, 30), connection)  # the same proof again


def test_a_window_over_the_limit_is_refused_not_shortened() -> None:
    challenges = Challenges(lambda: 0.0)
    verify = SignedProofs((KEY.public_key(),), DEVICE, SESSION, challenges, domain=PRELOGON_DOMAIN)
    nonce = challenges.issue()
    assert nonce is not None
    assert verify(_signed(nonce, MAX_PROOF_SECONDS + 1)) is None
    assert verify(_signed(nonce, MAX_PROOF_SECONDS)) == MAX_PROOF_SECONDS
