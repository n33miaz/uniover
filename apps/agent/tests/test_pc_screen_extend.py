"""A tela aberta segue por mais um período sem oferta nova: o mesmo processo e o mesmo canal."""

import asyncio
from collections.abc import AsyncIterator, Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from uniover_agent.core import Command, ResultStatus, pc_rtc_handlers
from uniover_agent.core.pc.devices import DeviceDecision
from uniover_agent.core.pc.direct_types import DirectSettings
from uniover_agent.ports.pc_direct import SCREEN_MAX_LIFETIME_SECONDS

from .support_pc_direct import SESSION, Lab, _Approvals, settle
from .test_pc_screen_lifecycle import FakeScreen
from .test_pc_screen_renewal_stop import Keeper, viewing_of

_DEVICE = "iphone-da-casa"
_SCREEN = "0192f9aa-7b3a-7c2e-9d11-5a4b6c7d8e55"
_OTHER = "0192f9aa-7b3a-7c2e-9d11-5a4b6c7d8e66"


class Room:
    """O agente com um canal de controle autenticado, num relógio que só o teste move."""

    def __init__(self, settings: DirectSettings) -> None:
        self.screens: list[FakeScreen] = []
        self.lab = Lab(settings, screen_factory=self._screen)
        self.now = 1000.0
        self.lab.service._monotonic = lambda: self.now
        self.approvals = _Approvals(DeviceDecision.APPROVED)
        self.lab.service._devices = self.approvals  # type: ignore[assignment]
        self.keeper = Keeper()
        self.lab.service._keep_screen_stop = self.keeper
        self.handlers = pc_rtc_handlers(self.lab.service, self.lab.transport, self.lab.envelopes)

    def _screen(self) -> FakeScreen:
        self.screens.append(FakeScreen())
        return self.screens[-1]

    async def start(self) -> None:
        await self.lab.open_authenticated(device_id=_DEVICE, clock=False)
        self.lab.peer.callbacks.on_open()
        await self.offer(_SCREEN)

    async def offer(self, screen_id: str) -> None:
        await self.lab.service.open(
            screen_id,
            "OFFER-SCREEN",
            "TOKEN-SCREEN",
            15,
            90,
            scopes=["screen"],
            parent_session_id=SESSION,
            device_id=_DEVICE,
        )

    async def extend(
        self,
        *,
        session: str = _SCREEN,
        parent: str = SESSION,
        device: str | None = _DEVICE,
        seconds: int = 90,
        sent_at: str | None = None,
    ) -> str | None:
        """O código da recusa; `None` quando o prazo foi trocado."""
        body: dict[str, Any] = {
            "sessionId": session,
            "parentSessionId": parent,
            "maxLifetimeSeconds": seconds,
        }
        command = Command(
            id="0192f9aa-7b3a-7c2e-9d11-5a4b6c7d8e77",
            type="pc.rtc.extend.v1",
            body=body,
            device_id=device,
            sent_at=sent_at,
        )
        result = await self.handlers["pc.rtc.extend.v1"](command)
        return None if result.status is ResultStatus.OK else result.code

    async def pass_time(self, seconds: float) -> None:
        """Meio segundo por vez, com os vigias do agente rodando e o app mandando sinal de vida."""
        until = self.now + seconds
        while self.now < until:
            self.now = min(until, self.now + 0.5)
            current = self.lab.service._current
            if current is not None:
                current.last_rx = self.now
            await asyncio.sleep(0.002)

    @property
    def open(self) -> bool:
        return self.lab.service._screen is not None and not self.screens[-1].stopped.is_set()


@pytest.fixture
async def room() -> AsyncIterator[Room]:
    # A carência da API corre em tempo real e os prazos da tela no relógio do teste: ela não pode
    # acabar dentro de um teste.
    made = Room(DirectSettings(tick_seconds=0.001, api_grace_seconds=30, reconcile_seconds=0.3))
    await made.start()
    try:
        yield made
    finally:
        await made.lab.aclose()


async def test_three_periods_in_a_row_keep_the_same_screen_process(room: Room) -> None:
    for _ in range(3):
        await room.pass_time(75)
        assert await room.extend() is None
    await room.pass_time(80)

    assert len(room.screens) == 1
    assert len(room.screens[0].offers) == 1
    assert room.open
    assert room.lab.closed == []


async def test_without_a_fresh_confirmation_the_screen_ends_at_the_limit(room: Room) -> None:
    await room.pass_time(SCREEN_MAX_LIFETIME_SECONDS - 1)
    assert room.open
    await room.pass_time(2)

    assert not room.open
    await settle()
    assert room.lab.closed == [(_SCREEN, "lifetime")]
    assert room.lab.service.authenticated  # o controle segue


async def test_the_limit_counts_from_the_last_confirmation(room: Room) -> None:
    await room.pass_time(45)
    assert await room.extend() is None
    await room.pass_time(89)
    assert room.open
    await room.pass_time(2)
    assert not room.open


async def test_a_confirmation_never_gives_more_than_the_limit(room: Room) -> None:
    assert await room.extend(seconds=3600) is None
    await room.pass_time(91)
    assert not room.open


async def test_the_time_the_confirmation_took_to_arrive_is_not_given(room: Room) -> None:
    room.lab.service._api_clock.age = lambda _sent: 60.0  # type: ignore[method-assign,assignment]
    sent = (datetime.now(UTC) - timedelta(seconds=60)).isoformat()
    assert await room.extend(sent_at=sent) is None
    await room.pass_time(31)
    assert not room.open


async def test_a_confirmation_older_than_its_own_period_is_refused(room: Room) -> None:
    room.lab.service._api_clock.age = lambda _sent: 91.0  # type: ignore[method-assign,assignment]
    assert await room.extend(sent_at=datetime.now(UTC).isoformat()) == "rtc_closed"
    assert room.open


@pytest.mark.parametrize(
    "wrong",
    [{"session": _OTHER}, {"parent": _OTHER}, {"device": "outro-iphone"}, {"device": None}],
)
async def test_only_the_open_screen_of_this_channel_and_device_is_extended(
    room: Room, wrong: dict[str, Any]
) -> None:
    await room.pass_time(45)
    assert await room.extend(**wrong) == "rtc_closed"
    assert room.open  # a recusa não mexe na que está aberta
    await room.pass_time(46)
    assert not room.open


async def test_a_closed_screen_is_not_brought_back(room: Room) -> None:
    await room.lab.service.close(_SCREEN, "revoked")
    assert await room.extend() == "rtc_closed"
    assert not room.open


def _revoked(room: Room) -> Any:
    return room.lab.service.close(_SCREEN, "revoked")


def _control_closed(room: Room) -> Any:
    return room.lab.service.close(SESSION, "revoked")


@pytest.mark.parametrize("end", [_revoked, _control_closed])
async def test_a_lost_permission_ends_the_screen_at_once_around_an_extension(
    room: Room, end: Callable[[Room], Any]
) -> None:
    await room.pass_time(45)
    assert await room.extend() is None
    await end(room)
    assert not room.open

    # A confirmação que saiu antes da revogação e chega depois dela não vale.
    assert await room.extend() == "rtc_closed"
    assert not room.open


async def test_the_end_of_the_approval_ends_the_screen_at_the_extension(room: Room) -> None:
    await room.pass_time(45)
    room.approvals.decision = DeviceDecision.DENIED
    assert await room.extend() == "device_denied"
    assert not room.open


async def test_a_stop_on_the_pc_is_not_extended(room: Room) -> None:
    await room.pass_time(45)
    room.keeper.asked.add(viewing_of(room.screens[0]).id)
    assert await room.extend() == "rtc_closed"


async def test_a_short_api_drop_keeps_the_screen_and_the_touch(room: Room) -> None:
    room.lab.service.api_disconnected()
    await settle()
    assert room.open
    session = room.lab.service._current
    assert session is not None
    assert room.lab.service._screen_open_for(session)

    room.lab.service.api_reconnected()
    assert await room.extend() is None
    await room.pass_time(89)
    assert room.open


async def test_an_api_drop_does_not_stretch_the_limit(room: Room) -> None:
    await room.pass_time(80)
    room.lab.service.api_disconnected()
    await room.pass_time(11)
    assert not room.open
    assert room.lab.service.authenticated


async def test_an_api_that_does_not_come_back_ends_the_screen_with_the_channel() -> None:
    room = Room(DirectSettings(tick_seconds=0.001, api_grace_seconds=0.3))
    await room.start()
    try:
        room.lab.service.api_disconnected()
        await asyncio.wait_for(room.screens[0].stopped.wait(), 5)
        assert not room.lab.service.authenticated
    finally:
        await room.lab.aclose()


async def test_the_offer_of_a_previous_page_still_replaces_the_session(room: Room) -> None:
    """Uma página anterior renova por oferta: a sessão nova toma o lugar, como sempre."""
    await room.pass_time(75)
    await room.offer(_OTHER)
    assert room.screens[0].stopped.is_set()
    assert room.open
    await room.pass_time(89)
    assert room.open


async def test_the_screen_process_lives_as_long_as_the_control_channel_may(room: Room) -> None:
    """O prazo de cada período é do agente; o do processo é só o teto do canal que o segura."""
    lifetime = room.screens[0].offers[0][3]
    assert SCREEN_MAX_LIFETIME_SECONDS < lifetime <= DirectSettings().max_lifetime_seconds


async def test_after_the_api_came_back_an_unconfirmed_screen_ends_early(room: Room) -> None:
    room.lab.service.api_disconnected()
    room.lab.service.api_reconnected()
    await room.pass_time(59)
    assert room.open
    await room.pass_time(2)
    await settle()

    assert not room.open
    assert room.lab.closed == [(_SCREEN, "lifetime")]
    assert room.lab.service.authenticated


async def test_an_extension_after_the_api_came_back_confirms_the_screen(room: Room) -> None:
    room.lab.service.api_disconnected()
    room.lab.service.api_reconnected()
    await room.pass_time(45)
    assert await room.extend() is None
    await room.pass_time(80)
    assert room.open


async def test_an_approval_withdrawn_while_the_api_was_away_ends_the_screen(room: Room) -> None:
    room.lab.service.api_disconnected()
    room.approvals.decision = DeviceDecision.DENIED
    room.lab.service.api_reconnected()
    await settle()

    assert not room.open
    assert room.lab.closed == [(_SCREEN, "revoked")]
