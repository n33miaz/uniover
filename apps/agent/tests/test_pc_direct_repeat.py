"""A oferta repetida ou vencida do canal direto: o canal em uso segue, e só uma nova o troca."""

import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from uniover_agent.core import DirectSettings
from uniover_agent.core.pc.direct_types import DirectRefused
from uniover_agent.ports import INPUT_CHANNEL, PeerCallbacks, TransportError

from .support import dump, envelope
from .test_pc_direct import SDP, SESSION, TOKEN, FakePeer, Lab, offer_envelope, settle

OTHER = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e02"
TTL = 30


@pytest.fixture
async def lab() -> AsyncIterator[Lab]:
    instance = Lab()
    yield instance
    await instance.aclose()


def stamp(age: float = 0.0) -> str:
    sent = datetime.now(UTC) - timedelta(seconds=age)
    return sent.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def know_the_api_clock(lab: Lab) -> None:
    """Dois batimentos que concordam firmam a estimativa da idade."""
    for _ in range(2):
        lab.api_clock.observe(stamp())


def aged_offer(age: float, session: str = SESSION) -> str:
    body: dict[str, Any] = {
        "sessionId": session,
        "sdp": SDP,
        "token": TOKEN,
        "tokenTtlSeconds": TTL,
        "maxLifetimeSeconds": 600,
    }
    return dump(envelope("pc.rtc.offer.v1", body, ts=stamp(age)))


def results(lab: Lab) -> list[dict[str, Any]]:
    return [m["body"] for m in lab.transport.sent if m["type"] == "command.result.v1"]


async def test_a_repeated_offer_keeps_the_channel_in_use(lab: Lab) -> None:
    peer = await lab.open_authenticated()

    with pytest.raises(DirectRefused) as refused:
        await lab.open()

    assert refused.value.code == "rtc_closed"
    assert lab.peers == [peer]
    assert not peer.closed
    assert lab.service.authenticated
    assert ("release_all",) not in lab.pc.calls
    peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}))
    await settle()
    assert ("media", "MUTE", 1) in lab.pc.calls


async def test_a_repeated_offer_before_the_token_gets_the_same_answer(lab: Lab) -> None:
    raw = offer_envelope()
    await lab.process(raw)
    await lab.process(raw)
    await settle()

    answers = [m["body"] for m in lab.transport.sent if m["type"] == "pc.rtc.answer.v1"]
    assert answers == [{"sessionId": SESSION, "sdp": "ANSWER-SDP"}] * 2
    assert results(lab) == [{"ok": True}] * 2
    assert len(lab.peers) == 1
    assert not lab.peer.closed
    lab.peer.phone(INPUT_CHANNEL, {"k": "auth", "tok": TOKEN})
    assert lab.service.authenticated


async def test_a_repeated_offer_does_not_extend_the_token() -> None:
    lab = Lab(settings=DirectSettings(tick_seconds=10.0), ttl=0)
    try:
        await lab.open()
        await asyncio.sleep(0.05)

        with pytest.raises(DirectRefused) as refused:
            await lab.service.open(SESSION, SDP, TOKEN, TTL)

        assert refused.value.code == "rtc_closed"
        assert not lab.peer.closed
        lab.peer.phone(INPUT_CHANNEL, {"k": "auth", "tok": TOKEN})
        assert not lab.service.authenticated
    finally:
        await lab.aclose()


@pytest.mark.parametrize(("sdp", "token"), [(SDP + "a=x\r\n", TOKEN), (SDP, "z" * 32)])
async def test_the_same_session_with_other_content_is_refused(
    lab: Lab, sdp: str, token: str
) -> None:
    await lab.open()

    with pytest.raises(DirectRefused) as refused:
        await lab.service.open(SESSION, sdp, token, TTL)

    assert refused.value.code == "rtc_closed"
    assert len(lab.peers) == 1
    assert not lab.peer.closed


async def test_a_repeated_offer_of_a_replaced_session_keeps_the_new_one(lab: Lab) -> None:
    await lab.open()
    await lab.open(session=OTHER)

    with pytest.raises(DirectRefused) as refused:
        await lab.open()

    assert refused.value.code == "rtc_closed"
    assert lab.service.session_id == OTHER
    assert not lab.peer.closed


async def test_a_repeated_answer_that_cannot_be_sent_keeps_the_channel(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    raw = offer_envelope()
    await lab.process(raw)
    await settle()

    async def failing(_message: object) -> None:
        raise TransportError("sem conexão")

    monkeypatch.setattr(lab.transport, "send", failing)
    await lab.process(raw)
    await settle()

    assert lab.service.session_id == SESSION
    assert not lab.peer.closed


async def test_a_first_answer_that_cannot_be_sent_still_closes_the_channel(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def failing(_message: object) -> None:
        raise TransportError("sem conexão")

    monkeypatch.setattr(lab.transport, "send", failing)
    await lab.process(offer_envelope())
    await settle()

    assert lab.service.session_id is None
    assert lab.peer.closed


async def test_an_offer_older_than_its_time_to_live_is_refused(lab: Lab) -> None:
    know_the_api_clock(lab)
    await lab.open(session=OTHER)

    await lab.process(aged_offer(TTL + 5))
    await settle()

    [result] = results(lab)
    assert result["ok"] is False
    assert result["error"]["code"] == "rtc_closed"
    assert lab.service.session_id == OTHER
    assert not lab.peer.closed


async def test_an_offer_within_its_time_to_live_replaces_the_channel(lab: Lab) -> None:
    know_the_api_clock(lab)
    await lab.open(session=OTHER)
    first = lab.peer

    await lab.process(aged_offer(TTL - 10))
    await settle()

    assert results(lab) == [{"ok": True}]
    assert lab.service.session_id == SESSION
    assert first.closed


async def test_an_offer_of_unknown_age_is_accepted(lab: Lab) -> None:
    await lab.process(aged_offer(TTL + 5))
    await settle()

    assert results(lab) == [{"ok": True}]
    assert lab.service.session_id == SESSION


async def test_a_repeat_during_the_negotiation_waits_for_the_same_answer() -> None:
    gate = asyncio.Event()
    made: list[FakePeer] = []

    class SlowPeer(FakePeer):
        async def accept_offer(self, sdp: str) -> str:
            await gate.wait()
            return await super().accept_offer(sdp)

    def factory(callbacks: PeerCallbacks) -> FakePeer:
        made.append(SlowPeer(callbacks))
        return made[-1]

    lab = Lab(factory=factory)
    try:
        both = asyncio.gather(lab.open(), lab.open())
        await settle()
        gate.set()

        assert list(await both) == ["ANSWER-SDP", "ANSWER-SDP"]
        assert len(made) == 1
        assert not made[0].closed
    finally:
        await lab.aclose()
