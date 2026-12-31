"""An offer that hangs, or a close that overtakes its offer."""

import asyncio

import pytest

from uniover_agent.core import DirectSettings
from uniover_agent.core.pc.direct import REFUSED_FAILED
from uniover_agent.core.pc.direct_types import DirectRefused
from uniover_agent.ports import PeerCallbacks

from .support_pc_direct import SESSION, FakePeer, Lab, settle
from .support_pc_direct import lab as lab  # noqa: PLC0414 - fixture

# accept_offer não prende o ciclo de vida


async def test_an_offer_that_never_finishes_is_given_up_and_the_next_offer_is_not_blocked() -> None:
    lab = Lab(DirectSettings(tick_seconds=0.005, accept_timeout_seconds=0.1))
    try:
        original = lab._factory

        def hanging(callbacks: PeerCallbacks) -> FakePeer:
            peer = original(callbacks)

            async def never(sdp: str) -> str:
                await asyncio.sleep(3600)
                return "nunca"

            peer.accept_offer = never  # type: ignore[method-assign]
            return peer

        lab.service._factory = hanging
        with pytest.raises(DirectRefused) as refused:
            await lab.open()
        assert refused.value.code == REFUSED_FAILED
        assert lab.service.session_id is None

        lab.service._factory = original
        following = lab.open(session="0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e02")
        assert await asyncio.wait_for(following, 2) == "ANSWER-SDP"
    finally:
        await lab.aclose()


# o fechamento que passa na frente da oferta


async def test_a_close_that_arrives_before_the_offer_makes_the_offer_refused(lab: Lab) -> None:
    await lab.service.close(SESSION, "revoked")

    with pytest.raises(DirectRefused) as refused:
        await lab.open()

    assert refused.value.code == "rtc_closed"
    assert lab.peers == []  # nenhum par chegou a ser criado


async def test_an_offer_for_a_session_that_already_closed_is_refused(lab: Lab) -> None:
    await lab.open_authenticated()
    await lab.service.close(SESSION)

    with pytest.raises(DirectRefused) as refused:
        await lab.open()

    assert refused.value.code == "rtc_closed"


async def test_a_close_that_lands_while_the_offer_is_being_answered_refuses_it() -> None:
    gate = asyncio.Event()

    class SlowPeer(FakePeer):
        async def accept_offer(self, sdp: str) -> str:
            await gate.wait()
            return await super().accept_offer(sdp)

    made: list[FakePeer] = []

    def factory(callbacks: PeerCallbacks) -> FakePeer:
        peer = SlowPeer(callbacks)
        made.append(peer)
        return peer

    lab = Lab(factory=factory)
    try:
        opening = asyncio.ensure_future(lab.open())
        await settle()
        await lab.service.close(SESSION, "revoked")
        gate.set()

        with pytest.raises(DirectRefused) as refused:
            await opening

        assert refused.value.code == "rtc_closed"
        assert lab.service.session_id is None
        assert made[-1].closed
    finally:
        await lab.aclose()


async def test_the_memory_of_closed_sessions_is_bounded(lab: Lab) -> None:
    from uniover_agent.core.pc.direct import MAX_TOMBSTONES

    for n in range(MAX_TOMBSTONES + 20):
        await lab.service.close(f"0192f1e4-7b3a-7c2e-9d11-{n:012d}")

    assert len(lab.service._closed_ids) == MAX_TOMBSTONES
    # O mais antigo foi esquecido; uma sessão nova (id novo) abre normal.
    await lab.open()
    assert lab.service.session_id == SESSION
