"""Vetores da prova de desbloqueio: os mesmos bytes que a API assina e o ajudante confere.

O arquivo é lido também pelos testes da API (`UnlockProofTests`): se um dos lados mudar o formato,
o teste dele falha. As chaves privadas dos vetores foram descartadas; aqui só se confere.
"""

import hashlib
import json
from pathlib import Path
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from uniover_agent.core.pc.unlock_gate import (
    MAX_PROOF_SECONDS,
    PROOF,
    Challenges,
    SignedProofs,
    proof_message,
)

VECTORS = (
    Path(__file__).resolve().parents[3]
    / "contracts"
    / "agent"
    / "secure-desktop"
    / "vectors"
    / "unlock-proof.v1.json"
)

pytestmark = pytest.mark.skipif(
    not VECTORS.parents[2].is_dir(), reason="pasta contracts/ fora do alcance (app testado sozinho)"
)


def load() -> list[dict[str, Any]]:
    if not VECTORS.parents[2].is_dir():
        return []
    vectors: list[dict[str, Any]] = json.loads(VECTORS.read_text(encoding="utf-8"))["vectors"]
    return vectors


def _verifier(vector: dict[str, Any], **changes: Any) -> SignedProofs:
    """O verificador do ajudante com o código do vetor já emitido e ainda aberto."""
    code = bytes.fromhex(vector["code"])
    challenges = Challenges(lambda: 0.0, random=lambda _size: code)
    assert challenges.issue() == code
    where = {"device": vector["device"], "session": vector["session"], **changes}
    key = Ed25519PublicKey.from_public_bytes(bytes.fromhex(vector["publicKey"]))
    return SignedProofs((key,), where["device"], where["session"], challenges)


def test_there_are_vectors_for_both_ends_of_the_window() -> None:
    seconds = {vector["seconds"] for vector in load()}
    assert {1, MAX_PROOF_SECONDS} <= seconds


@pytest.mark.parametrize("vector", load(), ids=lambda v: v["device"])
def test_message_bytes_and_key_id_match_the_vector(vector: dict[str, Any]) -> None:
    message = proof_message(
        vector["device"], vector["session"], bytes.fromhex(vector["code"]), vector["seconds"]
    )
    assert message.hex() == vector["message"]
    digest = hashlib.sha256(bytes.fromhex(vector["publicKey"])).hexdigest()
    assert digest[:16] == vector["keyId"]


@pytest.mark.parametrize("vector", load(), ids=lambda v: v["device"])
def test_the_helper_accepts_the_vector_proof_once(vector: dict[str, Any]) -> None:
    proof = bytes.fromhex(vector["proof"])
    assert len(proof) == PROOF.size
    verify = _verifier(vector)
    assert verify(proof) == vector["seconds"]
    assert verify(proof) is None


@pytest.mark.parametrize("vector", load(), ids=lambda v: v["device"])
def test_the_vector_proof_is_only_for_its_pc_and_session(vector: dict[str, Any]) -> None:
    proof = bytes.fromhex(vector["proof"])
    assert _verifier(vector, device="outro-pc")(proof) is None
    assert _verifier(vector, session=vector["session"] - 1)(proof) is None
