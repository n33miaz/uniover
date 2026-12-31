"""Token and opening of the direct channel."""

import asyncio
from typing import Any

import pytest

from uniover_agent.core.pc.direct import REFUSED_FAILED, REFUSED_UNAVAILABLE
from uniover_agent.core.pc.direct_types import DirectRefused
from uniover_agent.ports import INPUT_CHANNEL, POINTER_CHANNEL, DirectUnavailable, PeerCallbacks

from .support_pc_direct import SDP, SESSION, TOKEN, FakePeer, Lab, settle
from .support_pc_direct import lab as lab  # noqa: PLC0414 - fixture

# ---- token e abertura --------------------------------------------------------------------------


async def test_offer_returns_the_answer_and_waits_for_the_token(lab: Lab) -> None:
    answer = await lab.open()

    assert answer == "ANSWER-SDP"
    assert lab.peer.offers == [SDP]
    assert lab.service.session_id == SESSION
    assert not lab.service.authenticated


async def test_first_message_with_the_right_token_authenticates(lab: Lab) -> None:
    peer = await lab.open_authenticated()

    assert lab.service.authenticated
    ready = [m for c, m in peer.sent if c == INPUT_CHANNEL and m["k"] == "ready"]
    assert len(ready) == 1
    assert 0 < ready[0]["life"] <= 900  # o app abre outro canal antes disto


@pytest.mark.parametrize(
    "first",
    [
        {"k": "auth", "tok": "outro-token-qualquer-com-tamanho-ok-1234"},
        {"k": "auth"},
        {"k": "cmd", "i": "x", "t": "pc.key.v1", "b": {"key": "A"}},
        {"k": "ping", "n": 1},
    ],
)
async def test_a_wrong_or_missing_token_closes_the_channel(lab: Lab, first: dict[str, Any]) -> None:
    await lab.open()
    lab.peer.phone(INPUT_CHANNEL, first)
    await settle()

    assert lab.peer.closed
    assert lab.service.session_id is None
    # Nunca comandou nada: não há o que soltar (e o que veio pela nuvem não é tocado).
    assert lab.pc.calls == []
    assert lab.closed == [(SESSION, "failed")]


async def test_an_expired_token_is_refused() -> None:
    lab = Lab(ttl=0)
    try:
        await lab.open()
        await asyncio.sleep(0.03)
        lab.peer.phone(INPUT_CHANNEL, {"k": "auth", "tok": TOKEN})
        await settle()

        assert lab.peer.closed
        assert not lab.service.authenticated
    finally:
        await lab.aclose()


async def test_the_pointer_is_dropped_until_the_token_is_accepted(lab: Lab) -> None:
    await lab.open()
    lab.peer.phone(POINTER_CHANNEL, {"k": "ptr", "s": 1, "x": 50, "y": 0, "w": 0, "h": 0})
    await settle()

    assert lab.pc.calls == []


async def test_the_token_is_single_use_per_session_and_a_second_auth_is_a_violation(
    lab: Lab,
) -> None:
    peer = await lab.open_authenticated()
    peer.phone(INPUT_CHANNEL, {"k": "auth", "tok": TOKEN})
    await settle()

    assert lab.service.authenticated  # um auth repetido não derruba nem repete o "ready"
    assert len([m for _, m in peer.sent if m.get("k") == "ready"]) == 1


async def test_an_offer_the_peer_cannot_take_is_refused_with_a_stable_code(lab: Lab) -> None:
    # A fábrica entrega um par que recusa; o serviço devolve o código estável e não deixa sessão.
    original = lab._factory

    def refusing(callbacks: PeerCallbacks) -> FakePeer:
        peer = original(callbacks)
        peer.refuse = DirectUnavailable("sem biblioteca")
        return peer

    lab.service._factory = refusing
    with pytest.raises(DirectRefused) as unavailable:
        await lab.open()
    assert unavailable.value.code == REFUSED_UNAVAILABLE
    assert lab.service.session_id is None

    def broken(callbacks: PeerCallbacks) -> FakePeer:
        peer = original(callbacks)
        peer.refuse = ValueError("oferta ruim")
        return peer

    lab.service._factory = broken
    with pytest.raises(DirectRefused) as failed:
        await lab.open(session="0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e02")  # outra oferta, outro id
    assert failed.value.code == REFUSED_FAILED
