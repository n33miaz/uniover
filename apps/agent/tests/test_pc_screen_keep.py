"""A imagem espera o canal de controle voltar: a queda sem ordem não encerra a tela na hora."""

import asyncio
import logging
from collections.abc import AsyncIterator
from typing import Any

import pytest

from uniover_agent.core.pc.devices import DeviceDecision
from uniover_agent.core.pc.direct_types import DirectRefused, DirectSettings
from uniover_agent.ports.pc_direct import INPUT_CHANNEL, SCREEN_PROCESS_MAX_SECONDS

from .support_pc_direct import SESSION, TOKEN, FakePeer, settle
from .test_pc_direct_peer import Phone
from .test_pc_screen_extend import _DEVICE, _SCREEN, Room
from .test_pc_screen_renewal_stop import viewing_of

_NEXT = "0192f9aa-7b3a-7c2e-9d11-5a4b6c7d8e88"
_LATER = "0192f9aa-7b3a-7c2e-9d11-5a4b6c7d8e99"
_KEEP = DirectSettings().screen_keep_seconds
_KEEP_CAP = "pc.screen.keep.v1"
_DROP_CAP = "pc.direct.drop.v1"


@pytest.fixture
async def room() -> AsyncIterator[Room]:
    made = Room(DirectSettings(tick_seconds=0.001, api_grace_seconds=30, reconcile_seconds=0.3))
    await made.start()
    try:
        yield made
    finally:
        await made.lab.aclose()


async def drop(room: Room) -> None:
    """Os dois canais fecharam sem `bye`."""
    room.lab.peer.callbacks.on_closed()
    await settle()


async def come_back(room: Room, session: str = _NEXT, **extra: Any) -> FakePeer:
    return await room.lab.open_authenticated(
        session=session, clock=False, **{"device_id": _DEVICE, **extra}
    )


def ready_of(peer: FakePeer) -> dict[str, Any]:
    return next(m for _, m in peer.sent if m.get("k") == "ready")


def test_the_grace_is_twenty_seconds_by_default() -> None:
    assert _KEEP == 20.0


async def test_a_drop_without_an_order_keeps_the_image_for_the_next_channel(room: Room) -> None:
    await drop(room)
    assert not room.lab.service.authenticated
    assert room.open

    await room.pass_time(8)
    await come_back(room)
    await room.pass_time(_KEEP + 5)

    assert room.open
    assert len(room.screens) == 1
    assert len(room.screens[0].offers) == 1
    # A tela é filha do canal novo: o toque passa e o prazo é renovado por ele.
    session = room.lab.service._current
    assert session is not None
    assert room.lab.service._screen_open_for(session)
    assert await room.extend(parent=SESSION) == "rtc_closed"
    assert await room.extend(parent=_NEXT) is None


async def test_the_image_ends_when_no_channel_comes_back_in_the_grace(room: Room) -> None:
    await drop(room)
    await room.pass_time(_KEEP - 1)
    assert room.open
    await room.pass_time(2)
    await settle()

    assert not room.open
    assert (_SCREEN, "disconnected") in room.lab.closed


async def test_the_grace_does_not_stretch_the_period_the_api_confirmed(room: Room) -> None:
    await room.pass_time(85)
    await drop(room)
    await room.pass_time(4)
    assert room.open
    await room.pass_time(2)
    await settle()
    assert not room.open
    assert (_SCREEN, "lifetime") in room.lab.closed


async def test_without_the_grace_the_image_ends_with_the_channel() -> None:
    room = Room(DirectSettings(tick_seconds=0.001, screen_keep_seconds=0))
    await room.start()
    try:
        assert _KEEP_CAP not in ready_of(room.lab.peer)["caps"]
        await drop(room)
        assert not room.open
    finally:
        await room.lab.aclose()


async def test_what_the_person_held_is_released_at_the_drop(room: Room) -> None:
    lost: list[bool] = []
    room.lab.service._direct_lost = lambda: lost.append(room.open)
    await drop(room)
    assert lost == [True]
    await come_back(room)
    await settle()
    assert lost == [True]


# ---- as ordens encerram na hora ----------------------------------------------------------------


@pytest.mark.parametrize("reason", ["hidden", "stopped", "account", "rescope", "qualquer"])
async def test_a_bye_that_asks_for_the_end_ends_the_image_at_once(room: Room, reason: str) -> None:
    room.lab.peer.phone(INPUT_CHANNEL, {"k": "bye", "r": reason})
    assert not room.open


@pytest.mark.parametrize("reason", ["stalled", "closed", "failed", "renew"])
async def test_a_bye_of_a_channel_that_dropped_keeps_the_image(room: Room, reason: str) -> None:
    room.lab.peer.phone(INPUT_CHANNEL, {"k": "bye", "r": reason})
    assert room.open


@pytest.mark.parametrize("reason", ["revoked", "rescoped", "requested", "shutdown"])
@pytest.mark.parametrize("target", [SESSION, _SCREEN])
@pytest.mark.parametrize("dropped", [False, True])
async def test_an_order_of_the_api_ends_the_image_at_once(
    room: Room, reason: str, target: str, dropped: bool
) -> None:
    if dropped:
        await drop(room)
        assert room.open
    await room.lab.service.close(target, reason)
    assert not room.open


async def test_the_api_closing_the_replaced_channel_does_not_end_the_image(room: Room) -> None:
    """A API fecha a sessão anterior quando o agente aceita a oferta seguinte."""
    await drop(room)
    await room.lab.open(session=_NEXT, device_id=_DEVICE)
    await room.lab.service.close(SESSION, "replaced")
    assert room.open


async def test_the_api_closing_the_channel_that_was_coming_back_ends_the_image(room: Room) -> None:
    await drop(room)
    await room.lab.open(session=_NEXT, device_id=_DEVICE)
    await room.lab.service.close(_NEXT, "revoked")
    assert not room.open


async def test_the_api_going_away_ends_an_image_without_a_channel(room: Room) -> None:
    """Sem a API nenhuma revogação chegaria."""
    await drop(room)
    room.lab.service.api_disconnected()
    assert not room.open


async def test_a_drop_with_the_api_away_ends_the_image(room: Room) -> None:
    room.lab.service.api_disconnected()
    await drop(room)
    assert not room.open


@pytest.mark.parametrize("reconcile", [False, True])
@pytest.mark.parametrize("ending", ["drop", "bye", "next_offer"])
async def test_after_the_api_came_back_the_image_is_kept_only_once_extended(
    reconcile: bool, ending: str
) -> None:
    """A API que voltou pode ter reiniciado: até a extensão ela não sabe da tela, e uma ordem de fim
    não a acharia num canal novo."""
    for extended in (False, True):
        room = Room(DirectSettings(tick_seconds=0.001, api_grace_seconds=30, reconcile_seconds=30))
        await room.start()
        session = room.lab.service._current
        assert session is not None
        session.ticket = "bilhete"
        try:
            room.lab.service.api_disconnected()
            room.lab.service.api_reconnected(reconcile=reconcile)
            room.lab.service.confirm_reconciled(SESSION)
            assert room.open  # com o canal de pé, a tela segue
            if extended:
                assert await room.extend() is None
            if ending == "drop":
                await drop(room)
            elif ending == "bye":
                room.lab.peer.phone(INPUT_CHANNEL, {"k": "bye", "r": "stalled"})
            else:
                await room.lab.open(session=_NEXT, device_id=_DEVICE)
            assert room.open is extended
        finally:
            await room.lab.aclose()


async def test_a_refused_extension_does_not_let_the_image_wait(room: Room) -> None:
    room.lab.service.api_disconnected()
    room.lab.service.api_reconnected()
    assert await room.extend(parent=_NEXT) == "rtc_closed"
    await drop(room)
    assert not room.open


async def test_the_end_of_the_life_of_the_channel_ends_the_image(room: Room) -> None:
    session = room.lab.service._current
    assert session is not None
    session.lifetime = 5
    await room.pass_time(6)
    await settle()
    assert not room.open


async def test_a_channel_closed_for_abuse_ends_the_image(room: Room) -> None:
    for _ in range(40):
        room.lab.peer.phone(INPUT_CHANNEL, "lixo")
    assert not room.open


async def test_the_agent_shutting_down_ends_an_image_without_a_channel(room: Room) -> None:
    await drop(room)
    await room.lab.service.aclose()
    assert not room.open


@pytest.mark.parametrize("dropped", [False, True])
async def test_a_locked_pc_ends_the_image_at_once(room: Room, dropped: bool) -> None:
    """Bloqueado, o processo da tela avisa e sai sozinho, com ou sem o canal de controle."""
    if dropped:
        await drop(room)
    room.screens[0].stopped.set()
    await settle()
    assert room.lab.service._screen is None
    assert (_SCREEN, "requested") in room.lab.closed

    await come_back(room)
    assert not room.open


async def test_a_stop_on_the_pc_is_not_kept(room: Room) -> None:
    room.keeper.asked.add(viewing_of(room.screens[0]).id)
    await drop(room)
    assert not room.open


# ---- ninguém mais fica com a imagem ------------------------------------------------------------


@pytest.mark.parametrize(
    "other",
    [{"device_id": "outro-iphone"}, {"device_id": None}, {"scopes": ["tv"], "device_id": None}],
)
@pytest.mark.parametrize("dropped", [False, True])
async def test_the_channel_of_another_device_ends_the_image_before_it_opens(
    room: Room, other: dict[str, Any], dropped: bool
) -> None:
    room.lab.service.bind_tv(lambda *_args: None)
    if dropped:
        await drop(room)
    await room.lab.open(session=_NEXT, **other)
    assert not room.open


async def test_the_owner_refusing_the_device_ends_the_image_at_the_next_offer(room: Room) -> None:
    await drop(room)
    room.approvals.decision = DeviceDecision.DENIED
    with pytest.raises(DirectRefused):
        await room.lab.open(session=_NEXT, device_id=_DEVICE)
    assert not room.open


async def test_the_owner_refusing_the_device_before_the_token_ends_the_image(room: Room) -> None:
    await drop(room)
    await room.lab.open(session=_NEXT, device_id=_DEVICE)
    room.approvals.decision = DeviceDecision.DENIED
    room.lab.peer.phone(INPUT_CHANNEL, {"k": "auth", "tok": TOKEN})
    await settle()
    assert not room.open


async def test_a_channel_without_the_token_does_not_get_the_image(room: Room) -> None:
    await drop(room)
    await room.lab.open(session=_NEXT, device_id=_DEVICE)
    session = room.lab.service._current
    assert session is not None
    assert not room.lab.service._screen_open_for(session)
    room.lab.peer.phone(INPUT_CHANNEL, {"k": "auth", "tok": "outro"})
    await settle()
    assert not room.open


@pytest.mark.parametrize("late", ["period", "grace"])
async def test_a_channel_that_comes_back_at_the_deadline_does_not_get_the_image(
    late: str,
) -> None:
    """O prazo vale no instante em que o canal volta, sem esperar a próxima volta do vigia."""
    room = Room(DirectSettings(tick_seconds=30))
    await room.start()
    try:
        room.now += 80 if late == "period" else 0
        await drop(room)
        await room.lab.open(session=_NEXT, device_id=_DEVICE)
        room.now += 10 if late == "period" else _KEEP
        room.lab.peer.phone(INPUT_CHANNEL, {"k": "auth", "tok": TOKEN})
        await settle()
        assert room.lab.service.authenticated
        assert not room.open
        assert (_SCREEN, "lifetime" if late == "period" else "disconnected") in room.lab.closed
    finally:
        await room.lab.aclose()


async def test_an_attempt_that_does_not_open_leaves_the_grace_running(room: Room) -> None:
    await drop(room)
    await room.pass_time(5)
    await room.lab.open(session=_NEXT, device_id=_DEVICE)
    await drop(room)
    assert room.open
    await come_back(room, _LATER)
    await room.pass_time(_KEEP)
    assert room.open


async def test_an_attempt_that_does_not_open_does_not_stretch_the_grace(room: Room) -> None:
    await drop(room)
    await room.pass_time(12)
    await room.lab.open(session=_NEXT, device_id=_DEVICE)
    await room.pass_time(_KEEP - 11)
    assert not room.open


async def test_the_next_offer_of_the_same_device_keeps_the_image(room: Room) -> None:
    """A renovação do canal (ou a queda que o agente ainda não viu) troca o par, não a imagem."""
    await come_back(room)
    await room.pass_time(_KEEP + 5)
    assert room.open


async def test_a_command_by_the_cloud_ends_the_channel_and_not_the_image(room: Room) -> None:
    session = room.lab.service._current
    assert session is not None
    session.used = True
    room.lab.service.cloud_input("pc.text.v1")
    assert room.lab.service.session_id is None
    assert room.open


async def test_two_drops_in_a_row_keep_the_same_image(room: Room) -> None:
    await drop(room)
    await come_back(room)
    await room.pass_time(15)
    await drop(room)
    await room.pass_time(15)
    await come_back(room, _LATER)
    await room.pass_time(15)
    assert room.open
    assert len(room.screens) == 1


async def test_the_viewing_follows_the_image_to_the_next_channel(room: Room) -> None:
    """A tela seguinte, já no canal novo, ainda é a mesma visualização para o dono."""
    await drop(room)
    await come_back(room)
    await room.lab.service.open(
        _LATER,
        "OFFER-SCREEN",
        "TOKEN-SCREEN",
        15,
        90,
        scopes=["screen"],
        parent_session_id=_NEXT,
        device_id=_DEVICE,
    )
    assert viewing_of(room.screens[1]) == viewing_of(room.screens[0])


async def test_the_screen_process_may_outlive_the_channel_that_opened_it() -> None:
    room = Room(DirectSettings(tick_seconds=0.001))
    await room.lab.open_authenticated(device_id=_DEVICE, clock=False, lifetime=120)
    await room.offer(_SCREEN)
    try:
        assert room.screens[0].offers[0][3] == SCREEN_PROCESS_MAX_SECONDS
    finally:
        await room.lab.aclose()


# ---- capacidade e o motivo da queda ------------------------------------------------------------


async def test_the_ready_lists_the_grace_and_the_reason_of_the_drop(room: Room) -> None:
    assert {_KEEP_CAP, _DROP_CAP} <= set(ready_of(room.lab.peer)["caps"])


async def test_an_agent_without_the_screen_does_not_list_the_grace(room: Room) -> None:
    room.lab.service._screen_factory = None
    caps = ready_of(await come_back(room))["caps"]
    assert _KEEP_CAP not in caps
    assert _DROP_CAP in caps


_REPORT: dict[str, Any] = {
    "k": "drop",
    "e": "input-close",
    "cs": "connected",
    "is": "completed",
    "ss": "closed",
    "rtt": 42,
    "ms": 812,
    "vis": True,
    "on": True,
}


def _drop_lines(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [r.getMessage() for r in caplog.records if "queda anterior" in r.getMessage()]


async def test_the_reason_the_page_saw_goes_to_the_log_in_one_line(
    room: Room, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    room.lab.peer.phone(INPUT_CHANNEL, _REPORT)
    room.lab.peer.phone(INPUT_CHANNEL, _REPORT)
    lines = _drop_lines(caplog)
    assert len(lines) == 1
    for part in ("input-close", "connected", "completed", "closed", "42 ms", "0.8 s"):
        assert part in lines[0]
    session = room.lab.service._current
    assert session is not None
    assert session.violations == 1  # só a repetida


@pytest.mark.parametrize(
    "wrong",
    [
        {"e": "texto livre\n192.168.0.7"},
        {"cs": {"a": 1}},
        {"is": 7},
        {"ss": "192.168.0.7"},
        {"rtt": "x" * 50},
        {"ms": -1},
        {"vis": "192.168.0.7"},
        {"on": None},
    ],
)
async def test_what_is_not_in_the_fixed_list_never_reaches_the_log(
    room: Room, caplog: pytest.LogCaptureFixture, wrong: dict[str, Any]
) -> None:
    caplog.set_level(logging.INFO)
    room.lab.peer.phone(INPUT_CHANNEL, _REPORT | wrong)
    lines = _drop_lines(caplog)
    assert len(lines) == 1
    assert "?" in lines[0]
    assert "192.168" not in lines[0]
    assert "\n" not in lines[0]
    assert "xxx" not in lines[0]


async def test_the_reason_before_the_token_is_refused(
    room: Room, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    await room.lab.open(session=_NEXT, device_id=_DEVICE)
    room.lab.peer.phone(INPUT_CHANNEL, _REPORT)
    assert _drop_lines(caplog) == []


async def test_dropping_and_coming_back_leaves_no_task_behind(room: Room) -> None:
    before = len(asyncio.all_tasks())
    for session in (_NEXT, _LATER):
        await drop(room)
        await come_back(room, session)
    await asyncio.sleep(0.3)  # o aviso do fim do canal anterior sai e as tarefas dele acabam
    assert len(asyncio.all_tasks()) <= before


async def signed_return(room: Room, screen_phone: Phone, next_phone: Phone) -> None:
    """The open screen was offered by `screen_phone`; the next channel by `next_phone`."""
    signed = "0192f9aa-7b3a-7c2e-9d11-5a4b6c7d8e44"
    await room.lab.service.open(
        signed,
        screen_phone.offer(),
        "TOKEN-SCREEN",
        15,
        90,
        scopes=["screen"],
        parent_session_id=SESSION,
        device_id=_DEVICE,
    )
    await drop(room)
    await room.lab.service.open(_NEXT, next_phone.offer(), TOKEN, 15, device_id=_DEVICE)
    room.lab.peer.phone(INPUT_CHANNEL, {"k": "auth", "tok": TOKEN})
    await settle()


async def test_a_channel_signed_by_another_key_does_not_get_the_image(room: Room) -> None:
    await signed_return(room, Phone(), Phone())
    assert not room.open


async def test_a_channel_signed_by_the_same_key_gets_the_image(room: Room) -> None:
    phone = Phone()
    await signed_return(room, phone, phone)
    assert room.open
