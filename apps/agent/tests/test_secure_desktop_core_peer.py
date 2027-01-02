"""Secure desktop core: who may use the pipe, admitted or refused without reading."""

import io
import threading
from dataclasses import replace

import pytest

from uniover_agent.core.pc.secure_desktop import (
    INTEGRITY_MEDIUM,
    NO_SESSION,
    REFUSED_BUSY,
    AuditCounters,
    PeerFacts,
    admit_peer,
    encode_message,
    hello_message,
    peer_refusal,
)

from .support_secure_desktop import SECRET, SID

# --- quem pode usar o pipe --------------------------------------------------------------------


def _peer(**changes: object) -> str | None:
    values: dict[str, object] = {
        "client_session": 1,
        "client_sid": SID,
        "client_integrity": INTEGRITY_MEDIUM,
        "session": 1,
        "user_sid": SID,
    }
    values.update(changes)
    return peer_refusal(**values)  # type: ignore[arg-type]


def test_peer_same_user_session_and_medium_integrity_is_accepted() -> None:
    assert _peer() is None
    assert _peer(client_integrity=INTEGRITY_MEDIUM + 0x1000) is None


@pytest.mark.parametrize(
    ("changes", "reason"),
    [
        ({"client_session": 2}, "outra sessão"),
        ({"client_sid": None}, "outro usuário"),
        ({"client_sid": "S-1-5-21-9"}, "outro usuário"),
        ({"client_integrity": None}, "integridade baixa"),
        ({"client_integrity": INTEGRITY_MEDIUM - 1}, "integridade baixa"),
    ],
)
def test_peer_refusals(changes: dict[str, object], reason: str) -> None:
    assert _peer(**changes) == reason


@pytest.mark.parametrize(
    ("changes", "reason"),
    [
        ({"session": NO_SESSION, "client_session": NO_SESSION}, "outra sessão"),
        ({"user_sid": "", "client_sid": ""}, "outro usuário"),
    ],
)
def test_peer_refusal_rejects_sentinel_expectations(
    changes: dict[str, object], reason: str
) -> None:
    assert _peer(**changes) == reason


# --- uma conexão do pipe: admitida ou recusada sem ler ------------------------------------------


class FakeChannel:
    def __init__(self, data: bytes = b"") -> None:
        self.stream = io.BytesIO(data)
        self.reads = 0
        self.closed = False

    def read_exact(self, size: int) -> bytes:
        self.reads += 1
        return self.stream.read(size)

    def close(self) -> None:
        self.closed = True


GOOD_PEER = PeerFacts(pid=4242, session=1, user_sid=SID, integrity=INTEGRITY_MEDIUM)


def _admit(
    channel: FakeChannel, facts: PeerFacts, slots: threading.BoundedSemaphore, audit: AuditCounters
) -> str | None:
    return admit_peer(
        channel,
        facts,
        session=1,
        user_sid=SID,
        slots=slots,
        audit=audit,
        shared=threading.Lock(),
    )


@pytest.mark.parametrize(
    ("facts", "reason"),
    [
        (replace(GOOD_PEER, session=2), "outra sessão"),
        (replace(GOOD_PEER, session=NO_SESSION), "outra sessão"),
        (replace(GOOD_PEER, user_sid="S-1-5-21-9"), "outro usuário"),
        (replace(GOOD_PEER, user_sid=None), "outro usuário"),
        (replace(GOOD_PEER, integrity=INTEGRITY_MEDIUM - 1), "integridade baixa"),
        (replace(GOOD_PEER, integrity=None), "integridade baixa"),
    ],
)
def test_refused_peer_is_closed_before_any_frame_is_read(facts: PeerFacts, reason: str) -> None:
    channel = FakeChannel(encode_message(hello_message(SECRET)))
    slots = threading.BoundedSemaphore(1)
    audit = AuditCounters()
    assert _admit(channel, facts, slots, audit) == reason
    assert channel.closed is True
    assert channel.reads == 0
    assert (audit.refused, audit.connections) == (1, 0)
    assert slots.acquire(blocking=False) is True  # a vaga não foi tomada


def test_peer_is_refused_when_every_slot_is_taken() -> None:
    channel = FakeChannel(encode_message(hello_message(SECRET)))
    slots = threading.BoundedSemaphore(1)
    slots.acquire()
    audit = AuditCounters()
    assert _admit(channel, GOOD_PEER, slots, audit) == REFUSED_BUSY
    assert channel.closed is True
    assert channel.reads == 0
    assert audit.refused == 1


def test_accepted_peer_takes_a_slot_and_nothing_is_read_yet() -> None:
    channel = FakeChannel(encode_message(hello_message(SECRET)))
    slots = threading.BoundedSemaphore(1)
    audit = AuditCounters()
    assert _admit(channel, GOOD_PEER, slots, audit) is None
    assert channel.closed is False
    assert channel.reads == 0
    assert (audit.refused, audit.connections) == (0, 1)
    assert slots.acquire(blocking=False) is False
