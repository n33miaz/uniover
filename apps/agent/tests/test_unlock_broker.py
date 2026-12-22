"""Pipe requests that carry the unlock challenge and the signed proof to the broker."""

from collections.abc import Sequence
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from uniover_agent.core.pc.secure_desktop import (
    ERROR_PROTOCOL,
    ERROR_RATE,
    ERROR_UNLOCK_OFF,
    ERROR_UNLOCK_REQUIRED,
    ERROR_USER_DESKTOP,
    PROTOCOL_VERSION,
    SECRET_BYTES,
    AuditCounters,
    BrokerSession,
    CaptureRequest,
    ChallengeRequest,
    InputEvent,
    ProtocolError,
    RateLimiter,
    Ready,
    UnlockRequest,
    UnlockRequiredError,
    challenge_message,
    input_message,
    parse_request,
    unlock_message,
)
from uniover_agent.core.pc.unlock_gate import (
    MAX_PROOF_SECONDS,
    NONCE_BYTES,
    PROOF,
    Challenges,
    SignedProofs,
    UnlockGate,
    encode_proof,
    key_id,
    proof_message,
)

SECRET = bytes(range(SECRET_BYTES))
DEVICE = "pc-sala"
SESSION = 3
OWNER_KEY = Ed25519PrivateKey.generate()


class Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


class FakeDesktop:
    def __init__(self, name: str | None = "Winlogon") -> None:
        self.name = name
        self.sent: list[InputEvent] = []

    def current(self) -> str | None:
        return self.name

    def send(self, events: Sequence[InputEvent], *, ready: Ready = None) -> int:
        if ready is not None and not ready():
            raise UnlockRequiredError
        self.sent.extend(events)
        return len(events)

    def grab(self, request: CaptureRequest, *, ready: Ready = None) -> tuple[int, int, bytes]:
        raise AssertionError("not used here")


def _sign(nonce: bytes, seconds: int = 60, *, key: Ed25519PrivateKey = OWNER_KEY) -> bytes:
    return encode_proof(nonce, seconds, key.sign(proof_message(DEVICE, SESSION, nonce, seconds)))


def _gate(clock: Clock) -> UnlockGate:
    challenges = Challenges(clock)
    verify = SignedProofs((OWNER_KEY.public_key(),), DEVICE, SESSION, challenges)
    names = (key_id(OWNER_KEY.public_key()),)
    gate = UnlockGate(verify, clock, challenges=challenges, key_ids=names)
    gate.arm()
    return gate


def _session(
    clock: Clock,
    gate: UnlockGate | None,
    desktop: FakeDesktop | None = None,
    states: RateLimiter | None = None,
) -> BrokerSession:
    session = BrokerSession(
        secret=SECRET,
        desktop=desktop or FakeDesktop(),
        audit=AuditCounters(),
        events=RateLimiter(100, 100, clock),
        captures=RateLimiter(100, 100, clock),
        states=states or RateLimiter(100, 100, clock),
        gate=gate,
    )
    reply, _body, keep = session.handle(
        {"op": "hello", "v": PROTOCOL_VERSION, "secret": SECRET.hex()}
    )
    assert reply["ok"] and keep
    return session


def _challenge(session: BrokerSession) -> bytes:
    reply, _body, keep = session.handle(challenge_message())
    assert reply["ok"] and keep, reply
    nonce = bytes.fromhex(reply["nonce"])
    assert len(nonce) == NONCE_BYTES
    return nonce


def _unlock(session: BrokerSession, proof: bytes) -> dict[str, Any]:
    reply, _body, keep = session.handle(unlock_message(proof))
    assert keep
    return reply


def _input(session: BrokerSession) -> dict[str, Any]:
    reply, _body, _keep = session.handle(input_message([InputEvent("keyboard", 0, 0, 0, 0, 65, 0)]))
    return reply


def test_a_signed_answer_to_the_pipe_challenge_lets_input_through() -> None:
    clock = Clock()
    session = _session(clock, _gate(clock))
    assert _input(session) == {"ok": False, "error": ERROR_UNLOCK_REQUIRED}
    assert _unlock(session, _sign(_challenge(session))) == {"ok": True}
    assert _input(session) == {"ok": True, "sent": 1}


def test_a_proof_for_a_challenge_another_connection_asked_for_is_refused() -> None:
    clock = Clock()
    gate = _gate(clock)
    asker, other = _session(clock, gate), _session(clock, gate)
    proof = _sign(_challenge(asker))
    assert _unlock(other, proof) == {"ok": False, "error": ERROR_UNLOCK_REQUIRED}
    assert _input(other)["error"] == ERROR_UNLOCK_REQUIRED
    # The refused attempt did not spend the code: the connection that asked can still use it.
    assert _unlock(asker, proof) == {"ok": True}


def test_two_connections_act_together_each_with_its_own_signed_proof() -> None:
    clock = Clock()
    gate = _gate(clock)
    typing, watching, third = (_session(clock, gate) for _ in range(3))
    codes = _challenge(typing), _challenge(watching)  # both codes open: one approval signs both
    assert _unlock(typing, _sign(codes[0])) == {"ok": True}
    assert _unlock(watching, _sign(codes[1])) == {"ok": True}
    assert _input(typing) == {"ok": True, "sent": 1}
    assert _input(watching) == {"ok": True, "sent": 1}
    assert _input(third) == {"ok": False, "error": ERROR_UNLOCK_REQUIRED}
    gate.revoke()
    assert _input(typing)["error"] == ERROR_UNLOCK_REQUIRED
    assert _input(watching)["error"] == ERROR_UNLOCK_REQUIRED


def test_a_proof_signed_for_longer_than_the_cap_is_refused() -> None:
    clock = Clock()
    session = _session(clock, _gate(clock))
    nonce = _challenge(session)
    assert _unlock(session, _sign(nonce, MAX_PROOF_SECONDS + 1))["error"] == ERROR_UNLOCK_REQUIRED
    assert _unlock(session, _sign(nonce, MAX_PROOF_SECONDS)) == {"ok": True}


def test_a_forged_or_replayed_proof_is_refused() -> None:
    clock = Clock()
    session = _session(clock, _gate(clock))
    nonce = _challenge(session)
    forged = _sign(nonce, key=Ed25519PrivateKey.generate())
    assert _unlock(session, forged)["error"] == ERROR_UNLOCK_REQUIRED
    proof = _sign(nonce)
    assert _unlock(session, proof) == {"ok": True}
    assert _unlock(session, proof)["error"] == ERROR_UNLOCK_REQUIRED


def test_without_a_gate_the_unlock_requests_are_refused_and_input_works_as_before() -> None:
    clock = Clock()
    session = _session(clock, None)
    reply, _body, keep = session.handle(challenge_message())
    assert reply == {"ok": False, "error": ERROR_UNLOCK_OFF}
    assert keep
    assert _unlock(session, bytes(PROOF.size)) == {"ok": False, "error": ERROR_UNLOCK_OFF}
    assert _input(session) == {"ok": True, "sent": 1}


def test_no_challenge_or_unlock_on_the_user_desktop() -> None:
    clock = Clock()
    gate = _gate(clock)
    desktop = FakeDesktop()
    session = _session(clock, gate, desktop)
    nonce = _challenge(session)
    desktop.name = "Default"
    assert session.handle(challenge_message())[0]["error"] == ERROR_USER_DESKTOP
    assert _unlock(session, _sign(nonce))["error"] == ERROR_USER_DESKTOP
    desktop.name = "Winlogon"
    assert _unlock(session, _sign(nonce))["error"] == ERROR_UNLOCK_REQUIRED  # dropped by revoke


def test_unlock_requests_share_the_helper_state_limit() -> None:
    clock = Clock()
    session = _session(clock, _gate(clock), states=RateLimiter(1, 2, clock))
    _challenge(session)
    _challenge(session)
    assert session.handle(challenge_message())[0] == {"ok": False, "error": ERROR_RATE}
    assert _unlock(session, bytes(PROOF.size)) == {"ok": False, "error": ERROR_RATE}


def test_a_new_challenge_replaces_only_the_one_of_its_own_connection() -> None:
    clock = Clock()
    gate = _gate(clock)
    session, other = _session(clock, gate), _session(clock, gate)
    kept = _challenge(other)
    first = _challenge(session)
    for _ in range(16):  # twice the codes the helper keeps open: abandoned ones take no place
        last = _challenge(session)
    assert _unlock(session, _sign(first))["error"] == ERROR_UNLOCK_REQUIRED
    assert _unlock(session, _sign(last)) == {"ok": True}
    assert _unlock(other, _sign(kept)) == {"ok": True}


def test_the_greeting_names_the_loaded_keys_only_with_a_gate_that_can_open() -> None:
    clock = Clock()
    hello = {"op": "hello", "v": PROTOCOL_VERSION, "secret": SECRET.hex()}

    def greet(gate: UnlockGate | None, header: dict[str, Any]) -> dict[str, Any]:
        limit = RateLimiter(1, 1, clock)
        session = BrokerSession(
            SECRET, FakeDesktop(), AuditCounters(), limit, limit, limit, gate=gate
        )
        return session.handle(header)[0]

    plain = {"ok": True, "v": PROTOCOL_VERSION}
    assert greet(_gate(clock), hello) == plain | {"keyIds": [key_id(OWNER_KEY.public_key())]}
    assert greet(None, hello) == plain
    assert greet(UnlockGate(lambda _proof: None, clock), hello) == plain
    # Nothing about the gate reaches who does not know the secret.
    assert "keyIds" not in greet(_gate(clock), hello | {"secret": "00" * 32})


def test_parser_reads_the_two_requests_and_checks_the_proof_shape() -> None:
    assert parse_request(challenge_message()) == ChallengeRequest()
    proof = bytes(range(PROOF.size))
    assert parse_request(unlock_message(proof)) == UnlockRequest(proof)
    assert parse_request({"op": "unlock", "proof": proof.hex().upper()}) == UnlockRequest(proof)
    for bad in (None, 7, "", proof.hex()[:-2], proof.hex() + "00", "zz" * PROOF.size):
        with pytest.raises(ProtocolError):
            parse_request({"op": "unlock", "proof": bad})


def test_a_bad_unlock_frame_closes_the_connection() -> None:
    clock = Clock()
    session = _session(clock, _gate(clock))
    reply, _body, keep = session.handle({"op": "unlock", "proof": "00"})
    assert reply == {"ok": False, "error": ERROR_PROTOCOL}
    assert not keep
