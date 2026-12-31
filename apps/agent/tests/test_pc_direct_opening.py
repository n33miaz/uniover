"""O que a abertura do canal direto espera: o fim do canal anterior não segura a oferta nova."""

import asyncio
from typing import Any

from uniover_agent.ports.pc_direct import INPUT_CHANNEL, PeerCallbacks

from .support_pc_direct import SDP, SESSION, TOKEN, FakePeer, Lab

NEXT = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e02"
# Só para um teste que falha não ficar preso: nenhum resultado depende deste prazo.
HANG_GUARD_SECONDS = 2.0


class SlowPeer(FakePeer):
    """Um par cujo fechamento só termina quando o teste deixa."""

    def __init__(self, callbacks: PeerCallbacks, journal: list[str], pc_calls: list[Any]) -> None:
        super().__init__(callbacks)
        self.may_close = asyncio.Event()
        self._journal = journal
        self._pc_calls = pc_calls

    async def accept_offer(self, sdp: str) -> str:
        released = ("release_all",) in self._pc_calls
        self._journal.append(f"accept (released: {released})")
        return await super().accept_offer(sdp)

    async def close(self) -> None:
        await self.may_close.wait()
        await super().close()


def slow_lab() -> tuple[Lab, list[SlowPeer], list[str]]:
    peers: list[SlowPeer] = []
    journal: list[str] = []
    calls: list[Any] = []

    def factory(callbacks: PeerCallbacks) -> SlowPeer:
        peer = SlowPeer(callbacks, journal, calls)
        peers.append(peer)
        return peer

    lab = Lab(factory=factory)
    calls = lab.pc.calls
    return lab, peers, journal


async def test_a_new_offer_does_not_wait_for_the_previous_channel_to_close() -> None:
    lab, peers, journal = slow_lab()
    await lab.service.open(SESSION, SDP, TOKEN, 30)
    peers[0].phone(INPUT_CHANNEL, {"k": "auth", "tok": TOKEN})
    assert lab.service.authenticated

    try:
        async with asyncio.timeout(HANG_GUARD_SECONDS):
            answer = await lab.service.open(NEXT, SDP, TOKEN, 30)

        assert answer == "ANSWER-SDP"
        assert peers[0].closed is False  # ainda fechando
        assert lab.service.session_id == NEXT
        # O que o PC segurava foi solto antes de o canal novo nascer, e o app soube o motivo.
        assert journal[-1] == "accept (released: True)"
        assert (INPUT_CHANNEL, {"k": "bye", "r": "replaced"}) in peers[0].sent
    finally:
        for peer in peers:
            peer.may_close.set()
    for _ in range(200):
        if peers[0].closed:
            break
        await asyncio.sleep(0.005)
    assert peers[0].closed
    await lab.service.aclose()


async def test_the_replaced_channel_commands_nothing_while_it_closes() -> None:
    lab, peers, _ = slow_lab()
    await lab.service.open(SESSION, SDP, TOKEN, 30)
    peers[0].phone(INPUT_CHANNEL, {"k": "auth", "tok": TOKEN})
    try:
        async with asyncio.timeout(HANG_GUARD_SECONDS):
            await lab.service.open(NEXT, SDP, TOKEN, 30)
        lab.pc.calls.clear()
        peers[0].phone(
            INPUT_CHANNEL,
            {"k": "cmd", "i": "c1", "t": "pc.key.v2", "b": {"key": "ALT", "action": "UP"}, "ts": 1},
        )
        await asyncio.sleep(0)
        await asyncio.sleep(0)

        assert lab.pc.calls == []
        assert peers[0].acks() == []
    finally:
        for peer in peers:
            peer.may_close.set()
        await lab.service.aclose()
