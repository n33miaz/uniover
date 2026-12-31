"""Offer, close and candidate messages that arrive from the API."""

from uniover_agent.ports import INPUT_CHANNEL, DirectUnavailable, PeerCallbacks

from .support import dump, envelope
from .support_pc_direct import SDP, SESSION, FakePeer, Lab, offer_envelope, settle, settle_close
from .support_pc_direct import lab as lab  # noqa: PLC0414 - fixture


async def test_the_offer_is_answered_before_the_result_and_never_waits_for_the_lane() -> None:
    lab = Lab(block_clicks=True)
    try:
        # Uma tecla da nuvem presa na faixa não pode segurar a sinalização do canal.
        await lab.process(
            dump(
                envelope(
                    "pc.click.v1",
                    {"button": "LEFT", "action": "DOWN"},
                    ts=lab.service._stamp(0.0),
                )
            )
        )
        await lab.process(offer_envelope())
        await settle()

        types = [m["type"] for m in lab.transport.sent]
        assert types == ["pc.rtc.answer.v1", "command.result.v1"]
        answer, result = lab.transport.sent
        assert answer["body"] == {"sessionId": SESSION, "sdp": "ANSWER-SDP"}
        assert answer["correlationId"] == result["correlationId"]
        assert result["body"] == {"ok": True}
        assert lab.service.session_id == SESSION
    finally:
        lab.click_gate.set()
        await lab.aclose()


async def test_a_refused_offer_answers_with_the_stable_code_and_no_answer_message(lab: Lab) -> None:
    original = lab._factory

    def refusing(callbacks: PeerCallbacks) -> FakePeer:
        peer = original(callbacks)
        peer.refuse = DirectUnavailable("sem biblioteca")
        return peer

    lab.service._factory = refusing
    await lab.process(offer_envelope())
    await settle()

    [result] = lab.transport.sent
    assert result["type"] == "command.result.v1"
    assert result["body"]["ok"] is False
    assert result["body"]["error"]["code"] == "rtc_unavailable"


async def test_close_and_candidate_messages_from_the_api_are_silent(lab: Lab) -> None:
    await lab.open_authenticated()
    candidate = {
        "sessionId": SESSION,
        "candidate": "candidate:1 1 udp 1 192.168.1.9 5000 typ host",
        "sdpMLineIndex": 0,
    }
    await lab.process(
        dump(envelope("pc.rtc.candidate.v1", candidate, ts="2026-11-08T12:00:00.000Z"))
    )
    await lab.process(
        dump(envelope("pc.rtc.close.v1", {"sessionId": SESSION}, ts="2026-11-08T12:00:00.000Z"))
    )
    await settle_close()

    assert lab.peer.candidates
    assert lab.peer.closed
    assert lab.transport.sent == []  # sem resultado: a API não espera por eles
    assert lab.pc.calls == [("release_all",)]


async def test_an_offer_with_a_wrong_target_or_a_bad_token_shape_never_reaches_the_service(
    lab: Lab,
) -> None:
    bad = envelope(
        "pc.rtc.offer.v1",
        {
            "sessionId": SESSION,
            "sdp": SDP,
            "token": "curto",
            "tokenTtlSeconds": 30,
            "maxLifetimeSeconds": 600,
        },
        ts="2026-11-08T12:00:00.000Z",
    )
    await lab.process(dump(bad))
    await settle()

    assert lab.peers == []
    [result] = lab.transport.sent
    assert result["body"]["ok"] is False


async def test_a_close_from_the_api_with_a_reason_reaches_the_agent_as_that_reason(
    lab: Lab,
) -> None:
    peer = await lab.open_authenticated()
    await lab.process(
        dump(
            envelope(
                "pc.rtc.close.v1",
                {"sessionId": SESSION, "reason": "revoked"},
                ts="2026-11-08T12:00:00.000Z",
            )
        )
    )
    await settle_close()

    assert (INPUT_CHANNEL, {"k": "bye", "r": "revoked"}) in peer.sent
    assert peer.closed
