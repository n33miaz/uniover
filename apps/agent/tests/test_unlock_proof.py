"""Desafio e prova assinada da trava: código de uso único, amarrado ao PC e à sessão."""

import threading

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)

from tests.test_secure_desktop_helper import SMALL_ORDER_KEYS
from uniover_agent.core.pc.unlock_gate import (
    NONCE_BYTES,
    Challenges,
    SignedProofs,
    UnlockGate,
    encode_proof,
    proof_message,
)

DEVICE = "pc-sala"
SESSION = 3
HOLDER = object()  # a conexao que apresenta a prova
OWNER_KEY = Ed25519PrivateKey.generate()


class Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


def _sign(
    nonce: bytes,
    seconds: int = 60,
    *,
    key: Ed25519PrivateKey = OWNER_KEY,
    device: str = DEVICE,
    session: int = SESSION,
) -> bytes:
    signature = key.sign(proof_message(device, session, nonce, seconds))
    return encode_proof(nonce, seconds, signature)


def _gate(clock: Clock, **challenge_options: object) -> UnlockGate:
    challenges = Challenges(clock, **challenge_options)  # type: ignore[arg-type]
    verify = SignedProofs((OWNER_KEY.public_key(),), DEVICE, SESSION, challenges)
    gate = UnlockGate(verify, clock, challenges=challenges)
    gate.arm()
    return gate


def _challenge(gate: UnlockGate) -> bytes:
    nonce = gate.challenge()
    assert nonce is not None
    assert len(nonce) == NONCE_BYTES
    return nonce


def test_signed_answer_to_a_challenge_opens_the_gate() -> None:
    clock = Clock()
    gate = _gate(clock)
    assert gate.authorize(_sign(_challenge(gate), seconds=30), HOLDER)
    clock.now = 29.0
    assert gate.open(HOLDER)
    clock.now = 30.0
    assert not gate.open(HOLDER)


def test_proof_for_a_nonce_never_issued_is_refused() -> None:
    gate = _gate(Clock())
    assert not gate.authorize(_sign(b"\x07" * NONCE_BYTES), HOLDER)
    assert not gate.open(HOLDER)


def test_each_challenge_answers_once() -> None:
    gate = _gate(Clock())
    proof = _sign(_challenge(gate))
    assert gate.authorize(proof, HOLDER)
    gate.revoke()
    assert not gate.authorize(proof, HOLDER)
    assert not gate.open(HOLDER)


def test_the_same_challenge_signed_twice_opens_once() -> None:
    gate = _gate(Clock())
    nonce = _challenge(gate)
    assert gate.authorize(_sign(nonce, seconds=30), HOLDER)
    # Sem `revoke()` no meio (ele descartaria o código de qualquer jeito): o gasto é que barra.
    assert not gate.authorize(_sign(nonce, seconds=31), HOLDER)


@pytest.mark.parametrize(
    "options",
    [
        {"device": "outro-pc"},
        {"session": SESSION + 1},
        {"key": Ed25519PrivateKey.generate()},
    ],
    ids=["other-device", "other-session", "unpinned-key"],
)
def test_proof_bound_elsewhere_is_refused(options: dict[str, object]) -> None:
    gate = _gate(Clock())
    assert not gate.authorize(_sign(_challenge(gate), **options), HOLDER)  # type: ignore[arg-type]
    assert not gate.open(HOLDER)


def test_changed_window_breaks_the_signature() -> None:
    gate = _gate(Clock())
    nonce = _challenge(gate)
    signature = OWNER_KEY.sign(proof_message(DEVICE, SESSION, nonce, 10))
    assert not gate.authorize(encode_proof(nonce, 120, signature), HOLDER)


def test_no_pinned_key_never_opens() -> None:
    clock = Clock()
    challenges = Challenges(clock)
    gate = UnlockGate(SignedProofs((), DEVICE, SESSION, challenges), clock, challenges=challenges)
    gate.arm()
    assert not gate.authorize(_sign(_challenge(gate)), HOLDER)


@pytest.mark.parametrize("raw", SMALL_ORDER_KEYS, ids=bytes.hex)
def test_a_small_order_key_is_refused_by_the_verifier_itself(raw: bytes) -> None:
    keys = (OWNER_KEY.public_key(), Ed25519PublicKey.from_public_bytes(raw))
    with pytest.raises(ValueError, match="ordem pequena"):
        SignedProofs(keys, DEVICE, SESSION, Challenges(Clock()))


def test_a_forged_answer_does_not_spend_the_challenge() -> None:
    gate = _gate(Clock())
    nonce = _challenge(gate)
    assert not gate.authorize(_sign(nonce, key=Ed25519PrivateKey.generate()), HOLDER)
    assert gate.authorize(_sign(nonce), HOLDER)


@pytest.mark.parametrize(
    "proof",
    [b"", b"\x01" * 98, b"\x01" * 100],
    ids=["empty", "short", "long"],
)
def test_malformed_proof_is_refused(proof: bytes) -> None:
    gate = _gate(Clock())
    _challenge(gate)
    assert not gate.authorize(proof, HOLDER)


def test_unknown_version_or_empty_window_is_refused() -> None:
    gate = _gate(Clock())
    nonce = _challenge(gate)
    assert not gate.authorize(b"\x02" + _sign(nonce)[1:], HOLDER)
    assert not gate.authorize(_sign(nonce, seconds=0), HOLDER)
    assert gate.authorize(_sign(nonce), HOLDER)


def test_challenge_expires() -> None:
    clock = Clock()
    gate = _gate(clock, seconds=90.0)
    nonce = _challenge(gate)
    clock.now = 90.0
    assert not gate.authorize(_sign(nonce), HOLDER)


def test_unlock_drops_open_challenges() -> None:
    """Aprovação pedida num bloqueio não vale no próximo."""
    gate = _gate(Clock())
    nonce = _challenge(gate)
    gate.revoke()
    assert not gate.authorize(_sign(nonce), HOLDER)


def test_window_is_still_capped_by_the_gate() -> None:
    # A verifier that accepts a longer signed window still cannot open past the gate's cap.
    clock = Clock()
    challenges = Challenges(clock)
    keys = (OWNER_KEY.public_key(),)
    verify = SignedProofs(keys, DEVICE, SESSION, challenges, max_seconds=0xFFFF)
    gate = UnlockGate(verify, clock, challenges=challenges)
    gate.arm()
    assert gate.authorize(_sign(_challenge(gate), seconds=0xFFFF), HOLDER)
    clock.now = gate.max_seconds
    assert not gate.open(HOLDER)


def test_open_challenges_are_bounded() -> None:
    clock = Clock()
    gate = _gate(clock, max_open=2, seconds=10.0)
    _challenge(gate)
    _challenge(gate)
    assert gate.challenge() is None  # cheio: recusa, nunca esquece um aberto
    clock.now = 10.0
    assert gate.challenge() is not None  # os vencidos liberam lugar


def test_broken_clock_or_random_issues_nothing() -> None:
    def broken_clock() -> float:
        raise OSError

    def broken_random(size: int) -> bytes:
        raise OSError

    assert Challenges(broken_clock).issue() is None
    assert Challenges(lambda: float("nan")).issue() is None
    assert Challenges(Clock(), random=broken_random).issue() is None
    assert Challenges(Clock(), random=lambda size: b"\x00" * (size - 1)).issue() is None


def test_broken_clock_spends_nothing_and_opens_nothing() -> None:
    clock = Clock()
    gate = _gate(clock)
    nonce = _challenge(gate)
    clock.now = float("nan")
    assert not gate.authorize(_sign(nonce), HOLDER)
    clock.now = 0.0
    assert gate.authorize(_sign(nonce), HOLDER)


def test_gate_without_challenges_issues_none() -> None:
    gate = UnlockGate(lambda proof: None, Clock())
    gate.arm()
    assert gate.challenge() is None


def test_revoke_racing_the_answer_keeps_the_gate_closed() -> None:
    """O desbloqueio chega enquanto a assinatura é conferida: a resposta não abre depois dele."""
    clock = Clock()
    challenges = Challenges(clock)
    inner = SignedProofs((OWNER_KEY.public_key(),), DEVICE, SESSION, challenges)
    checking, release = threading.Event(), threading.Event()

    def slow_verify(proof: bytes) -> float | None:
        checking.set()
        release.wait(5)
        return inner(proof)

    gate = UnlockGate(slow_verify, clock, challenges=challenges)

    gate.arm()
    proof = _sign(_challenge(gate))
    results: list[bool] = []
    worker = threading.Thread(target=lambda: results.append(gate.authorize(proof, HOLDER)))
    worker.start()
    assert checking.wait(5)
    gate.revoke()
    release.set()
    worker.join(5)
    assert results == [False]
    assert not gate.open(HOLDER)


def test_device_name_is_bounded() -> None:
    with pytest.raises(ValueError, match="device"):
        proof_message("x" * 256, SESSION, b"\x00" * NONCE_BYTES, 1)
    with pytest.raises(ValueError, match="device"):
        SignedProofs((), "", SESSION, Challenges(Clock()))
