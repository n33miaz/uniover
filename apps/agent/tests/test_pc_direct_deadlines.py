"""Os prazos do canal direto valem no instante do uso, e um comando repetido executa uma vez só."""

import asyncio
from collections.abc import AsyncIterator

import pytest

from uniover_agent.core.pc.direct_session import MAX_REMEMBERED_COMMANDS
from uniover_agent.core.pc.direct_types import DirectRefused, DirectSettings
from uniover_agent.ports import INPUT_CHANNEL

from .support_pc_direct import SESSION, Lab, settle, settle_close
from .test_pc_screen_extend import _DEVICE, _SCREEN, Room
from .test_pc_screen_lifecycle import FakeScreen
from .test_tv_direct import TvLab

_NEXT = "0192f9aa-7b3a-7c2e-9d11-5a4b6c7d8e88"
# O prazo da oferta de tela que `Room.offer` manda.
_TTL = 15
_MUTE = ("media", "MUTE", 1)


@pytest.fixture
async def room() -> AsyncIterator[Room]:
    # O vigia não chega a olhar durante o teste: só a conferência no uso pode recusar.
    made = Room(DirectSettings(tick_seconds=60))
    try:
        yield made
    finally:
        await made.lab.aclose()


@pytest.fixture
async def lab() -> AsyncIterator[Lab]:
    made = Lab(block_clicks=True)
    try:
        yield made
    finally:
        made.click_gate.set()
        await made.aclose()


def hold(room: Room, monkeypatch: pytest.MonkeyPatch, method: str) -> asyncio.Event:
    """Os processos de tela que nascerem ficam em `method` até o portão abrir."""
    gate = asyncio.Event()
    make = room.lab.service._screen_factory
    assert make is not None

    def held() -> FakeScreen:
        screen = make()
        assert isinstance(screen, FakeScreen)
        inner = getattr(screen, method)

        async def waiting(*args: object, **kwargs: object) -> object:
            await gate.wait()
            return await inner(*args, **kwargs)

        monkeypatch.setattr(screen, method, waiting)
        return screen

    monkeypatch.setattr(room.lab.service, "_screen_factory", held)
    return gate


async def refused_as_expired(offer: asyncio.Task[None]) -> None:
    with pytest.raises(DirectRefused) as refused:
        await asyncio.wait_for(offer, timeout=1)
    assert (refused.value.code, refused.value.reason) == ("rtc_closed", "offer_expired")


async def test_a_screen_offer_that_expires_waiting_for_the_last_process_is_refused(
    room: Room, monkeypatch: pytest.MonkeyPatch
) -> None:
    exited = hold(room, monkeypatch, "wait")
    await room.start()
    following = asyncio.create_task(room.offer(_NEXT))
    await settle()
    room.now += _TTL
    exited.set()

    await refused_as_expired(following)
    assert len(room.screens) == 1


async def test_a_screen_offer_that_expires_waiting_for_its_turn_keeps_the_open_one(
    room: Room, monkeypatch: pytest.MonkeyPatch
) -> None:
    await room.start()
    async with room.lab.service._screen_lifecycle:
        following = asyncio.create_task(room.offer(_NEXT))
        await settle()
        room.now += _TTL

    await refused_as_expired(following)
    assert room.open


async def test_a_screen_offer_that_expires_in_the_negotiation_stops_the_process(
    room: Room, monkeypatch: pytest.MonkeyPatch
) -> None:
    await room.lab.open_authenticated(device_id=_DEVICE, clock=False)
    answered = hold(room, monkeypatch, "accept_offer")
    offer = asyncio.create_task(room.offer(_SCREEN))
    await settle()
    room.now += _TTL
    answered.set()

    await refused_as_expired(offer)
    assert room.screens[0].stopped.is_set()


async def test_the_screen_process_gets_only_the_time_left_of_the_offer(
    room: Room, monkeypatch: pytest.MonkeyPatch
) -> None:
    exited = hold(room, monkeypatch, "wait")
    await room.start()
    following = asyncio.create_task(room.offer(_NEXT))
    await settle()
    room.now += _TTL - 5
    exited.set()
    await asyncio.wait_for(following, timeout=1)

    assert [screen.offers[0][2] for screen in room.screens] == [_TTL, 5]


async def test_an_input_after_the_life_of_the_channel_ends_it(room: Room) -> None:
    peer = await room.lab.open_authenticated(lifetime=2)
    room.now += 2
    peer.phone(INPUT_CHANNEL, room.lab.command("pc.media.v1", {"action": "MUTE"}, "in-time"))
    await settle()
    assert room.lab.pc.calls == [_MUTE]

    room.now += 0.1
    peer.phone(INPUT_CHANNEL, room.lab.command("pc.media.v1", {"action": "MUTE"}, "late"))
    await settle_close()

    assert room.lab.pc.calls == [_MUTE, ("release_all",)]
    assert [ack["i"] for ack in peer.acks()] == ["in-time"]
    assert room.lab.closed == [(SESSION, "lifetime")]
    assert peer.closed


async def test_a_command_sent_again_after_its_answer_gets_the_same_answer(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    for _ in range(2):
        peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}))
        await settle()

    assert lab.pc.calls == [_MUTE]
    assert peer.acks() == [{"k": "ack", "i": "c1", "ok": True}] * 2


async def test_a_command_sent_again_while_it_runs_is_answered_once(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    for _ in range(2):
        peer.phone(INPUT_CHANNEL, lab.command("pc.click.v1", {"button": "LEFT"}))
        await settle()
    lab.click_gate.set()
    await settle()

    assert lab.pc.calls == [("click", "LEFT", "CLICK")]
    assert peer.acks() == [{"k": "ack", "i": "c1", "ok": True}]


async def test_a_refused_command_sent_again_is_judged_again(lab: Lab) -> None:
    peer = await lab.open_authenticated()
    old = lab.command("pc.media.v1", {"action": "MUTE"})
    old["ts"] -= 60_000
    peer.phone(INPUT_CHANNEL, old)
    peer.phone(INPUT_CHANNEL, lab.command("pc.media.v1", {"action": "MUTE"}))
    await settle()

    assert lab.pc.calls == [_MUTE]
    assert [ack["ok"] for ack in peer.acks()] == [False, True]


async def test_the_memory_of_commands_is_bounded_and_drops_the_oldest(lab: Lab) -> None:
    await lab.open_authenticated()
    session = lab.service._current
    assert session is not None
    for number in range(MAX_REMEMBERED_COMMANDS + 1):
        session.remember(f"n{number}")

    assert len(session.answers) == MAX_REMEMBERED_COMMANDS
    assert "n0" not in session.answers


@pytest.mark.parametrize("running", [False, True])
async def test_a_tv_key_sent_again_reaches_the_tv_once(running: bool) -> None:
    lab = TvLab()
    try:
        peer = await lab.open(["tv"])
        gate = asyncio.Event()
        lab.tv.gate = gate
        if not running:
            gate.set()
        for _ in range(2):
            peer.phone(INPUT_CHANNEL, lab.command("tv.key.v2", {"key": "UP"}))
            await settle()
        gate.set()
        await settle()

        assert lab.tv.keys == [("UP", "SHORT")]
        assert [ack["ok"] for ack in peer.acks()] == [True] * (1 if running else 2)
    finally:
        await lab.aclose()
