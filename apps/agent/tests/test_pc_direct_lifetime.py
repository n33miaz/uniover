"""Connect, idle and lifetime deadlines of the channel."""

import asyncio
import time

from uniover_agent.core import DirectSettings
from uniover_agent.ports import INPUT_CHANNEL, POINTER_CHANNEL

from .support_pc_direct import SESSION, TOKEN, Lab
from .support_pc_direct import lab as lab  # noqa: PLC0414 - fixture

# ---- prazos ------------------------------------------------------------------------------------


async def test_a_channel_that_never_authenticates_closes_by_the_connect_timeout() -> None:
    lab = Lab(DirectSettings(connect_timeout_seconds=0.05, tick_seconds=0.005))
    try:
        await lab.open()
        await asyncio.sleep(0.15)

        assert lab.peer.closed
        assert lab.closed == [(SESSION, "connect_timeout")]
    finally:
        await lab.aclose()


async def test_a_silent_channel_closes_by_the_idle_timeout_and_a_busy_one_does_not() -> None:
    lab = Lab(DirectSettings(idle_seconds=0.08, tick_seconds=0.005))
    try:
        peer = await lab.open_authenticated()
        for n in range(1, 8):  # um sinal de vida a cada 20 ms mantém o canal
            peer.phone(POINTER_CHANNEL, {"k": "ping", "n": n, "t": int(time.time() * 1000)})
            await asyncio.sleep(0.02)
        assert not peer.closed

        await asyncio.sleep(0.2)
        assert peer.closed
        assert lab.closed == [(SESSION, "idle")]
        assert lab.pc.calls == [("release_all",)]
    finally:
        await lab.aclose()


# ---- segunda rodada: vida máxima, relógio, limites e fechamento ----------------------------------


async def test_the_channel_has_a_maximum_lifetime_the_api_can_only_shorten() -> None:
    lab = Lab(DirectSettings(tick_seconds=0.005, max_lifetime_seconds=0.15))
    try:
        await lab.open(lifetime=3600)  # a API pede mais que o teto do agente: vale o teto
        lab.peer.phone(INPUT_CHANNEL, {"k": "auth", "tok": TOKEN})
        await lab.sync_clock(lab.peer)
        ready = [m for c, m in lab.peer.sent if m.get("k") == "ready"]
        assert ready[0]["life"] <= 1
        await asyncio.sleep(0.4)

        assert lab.peer.closed
        assert lab.closed == [(SESSION, "lifetime")]
        assert (INPUT_CHANNEL, {"k": "bye", "r": "lifetime"}) in lab.peer.sent
        assert lab.pc.calls == [("release_all",)]
    finally:
        await lab.aclose()


async def test_the_lifetime_the_api_asks_for_wins_when_it_is_shorter() -> None:
    lab = Lab(DirectSettings(tick_seconds=0.005, max_lifetime_seconds=900))
    try:
        await lab.open(lifetime=1)
        await asyncio.sleep(1.4)

        assert lab.peer.closed
        assert lab.closed == [(SESSION, "lifetime")]
    finally:
        await lab.aclose()


async def test_a_channel_that_never_opened_by_the_lifetime_is_closed_too() -> None:
    lab = Lab(
        DirectSettings(tick_seconds=0.005, max_lifetime_seconds=0.1, connect_timeout_seconds=30)
    )
    try:
        await lab.open()
        await asyncio.sleep(0.3)

        assert lab.peer.closed
    finally:
        await lab.aclose()
