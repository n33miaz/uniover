"""As bordas da espera da tela: queda no meio da visualização, outra queda antes da volta e o fim
da sessão sem canal."""

import asyncio
from collections.abc import AsyncIterator

import pytest

from uniover_agent.core.pc.direct_types import DirectRefused, DirectSettings

from .support_pc_direct import SESSION, settle
from .test_pc_screen_extend import _DEVICE, _SCREEN, Room
from .test_pc_screen_keep import _KEEP, _LATER, _NEXT, come_back, drop
from .test_pc_screen_lifecycle import FakeScreen
from .test_pc_screen_renewal_stop import viewing_of

_SECOND_SCREEN = "0192f9aa-7b3a-7c2e-9d11-5a4b6c7d8eaa"


@pytest.fixture
async def room() -> AsyncIterator[Room]:
    made = Room(DirectSettings(tick_seconds=0.001, api_grace_seconds=30, reconcile_seconds=0.3))
    await made.start()
    try:
        yield made
    finally:
        await made.lab.aclose()


# ---- queda no meio da visualização -------------------------------------------------------------


class SlowScreen(FakeScreen):
    """Um processo de tela que só responde à oferta quando o teste deixa."""

    def __init__(self) -> None:
        super().__init__()
        self.answer = asyncio.Event()

    async def accept_offer(self, *args: object, **kwargs: object) -> str:
        await self.answer.wait()
        return "ANSWER-SCREEN"


async def test_a_drop_while_the_screen_is_still_opening_does_not_keep_it(room: Room) -> None:
    slow = SlowScreen()
    room.lab.service._screen_factory = lambda: slow
    opening = asyncio.ensure_future(room.offer(_SECOND_SCREEN))
    await settle()

    await drop(room)
    slow.answer.set()

    with pytest.raises(DirectRefused):
        await opening
    assert slow.stopped.is_set()
    assert room.lab.service._screen is None
    assert room.lab.service._kept is None


@pytest.mark.parametrize("returning", [False, True])
async def test_a_screen_offer_without_an_authenticated_channel_leaves_the_image_waiting(
    room: Room, returning: bool
) -> None:
    await drop(room)
    if returning:
        await room.lab.open(session=_NEXT, device_id=_DEVICE)

    with pytest.raises(DirectRefused):
        await room.offer(_SECOND_SCREEN)

    assert room.open
    assert len(room.screens) == 1


async def test_an_extension_while_dropped_is_refused_and_keeps_the_image(room: Room) -> None:
    await drop(room)

    assert await room.extend() == "rtc_closed"

    assert room.open
    await room.pass_time(_KEEP + 1)
    assert not room.open


async def test_a_stop_asked_while_dropped_blocks_the_image_on_the_next_channel(
    room: Room,
) -> None:
    await drop(room)
    room.keeper.asked.add(viewing_of(room.screens[0]).id)

    await come_back(room)

    session = room.lab.service._current
    assert session is not None
    assert not room.lab.service._screen_open_for(session)
    assert await room.extend(parent=_NEXT) == "rtc_closed"
    await drop(room)
    assert not room.open


# ---- outra queda antes da volta ----------------------------------------------------------------


async def test_the_same_channel_reporting_closed_again_does_not_restart_the_grace(
    room: Room,
) -> None:
    first = room.lab.peer
    await drop(room)
    await room.pass_time(12)

    first.callbacks.on_closed()
    await settle()
    assert room.open
    await room.pass_time(_KEEP - 11)

    assert not room.open


async def test_several_attempts_that_drop_end_the_image_once_at_the_first_deadline(
    room: Room,
) -> None:
    await drop(room)
    for session in (_NEXT, _LATER):
        await room.pass_time(6)
        await room.lab.open(session=session, device_id=_DEVICE)
        await drop(room)
        assert room.open

    await room.pass_time(_KEEP - 11)
    await settle()

    assert not room.open
    assert room.lab.closed.count((_SCREEN, "disconnected")) == 1


async def test_an_offer_over_a_returning_channel_still_hands_the_image_to_the_last_one(
    room: Room,
) -> None:
    await drop(room)
    await room.lab.open(session=_NEXT, device_id=_DEVICE)

    await come_back(room, _LATER)

    await room.pass_time(_KEEP + 1)
    assert room.open
    assert await room.extend(parent=_NEXT) == "rtc_closed"
    assert await room.extend(parent=_LATER) is None


async def test_the_api_order_on_the_dropped_channel_still_ends_it_after_a_failed_return(
    room: Room,
) -> None:
    await drop(room)
    await room.lab.open(session=_NEXT, device_id=_DEVICE)
    await drop(room)

    await room.lab.service.close(SESSION, "revoked")

    assert not room.open


# ---- o fim da sessão sem canal -----------------------------------------------------------------


async def test_the_api_ending_the_screen_while_dropped_leaves_nothing_waiting(room: Room) -> None:
    await drop(room)
    kept = room.lab.service._kept
    assert kept is not None
    assert kept.watch is not None

    await room.lab.service.close(_SCREEN, "requested")
    await room.pass_time(_KEEP + 1)

    assert kept.watch.done()
    assert room.lab.service._kept is None
    assert (_SCREEN, "disconnected") not in room.lab.closed
    await come_back(room)
    assert not room.open
    assert await room.extend(parent=_NEXT) == "rtc_closed"


class BrokenScreen(FakeScreen):
    """Um processo de tela que levanta se sair sem ter sido parado, como o de verdade."""

    def __init__(self) -> None:
        super().__init__()
        self.told_to_stop = False

    def stop(self) -> None:
        self.told_to_stop = True
        super().stop()

    async def wait(self) -> None:
        await self.stopped.wait()
        if not self.told_to_stop:
            raise RuntimeError("falha do processo")


async def test_a_screen_process_that_fails_while_dropped_is_reported_once() -> None:
    made = Room(DirectSettings(tick_seconds=0.001))
    broken = BrokenScreen()
    made.screens.append(broken)
    made.lab.service._screen_factory = lambda: broken
    try:
        await made.lab.open_authenticated(device_id=_DEVICE, clock=False)
        await made.offer(_SCREEN)
        await drop(made)
        assert made.lab.service._kept is not None

        broken.stopped.set()
        await settle()

        assert made.lab.service._screen is None
        assert made.lab.service._kept is None
        assert [c for c in made.lab.closed if c[0] == _SCREEN] == [(_SCREEN, "failed")]
    finally:
        await made.lab.aclose()


async def test_a_channel_that_returns_after_the_grace_gets_no_image(room: Room) -> None:
    await drop(room)
    await room.pass_time(_KEEP + 1)

    await come_back(room)

    assert not room.open
    session = room.lab.service._current
    assert session is not None
    assert not room.lab.service._screen_open_for(session)
    assert await room.extend(parent=_NEXT) == "rtc_closed"
