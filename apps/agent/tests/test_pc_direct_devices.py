"""Canal direto do PC: aprovação do aparelho e tela de um aparelho aprovado."""

import asyncio
from collections.abc import AsyncIterator

import pytest

from uniover_agent.core import Command, pc_rtc_handlers
from uniover_agent.core.pc.devices import DeviceDecision
from uniover_agent.core.pc.direct import REFUSED_CLOSED
from uniover_agent.core.pc.direct_types import DirectRefused
from uniover_agent.ports.pc_direct import (
    SCREEN_MAX_LIFETIME_SECONDS,
    SCREEN_PROCESS_MAX_SECONDS,
    ScreenPeer,
)

from .support_pc_direct import SDP, SESSION, TOKEN, Lab, _Approvals


@pytest.fixture
async def lab() -> AsyncIterator[Lab]:
    instance = Lab()
    yield instance
    await instance.aclose()


# ---- aparelho novo: a oferta de um aparelho que o dono não aprovou é recusada ----------------------


class FakeScreenPeer:
    def __init__(self) -> None:
        self.started = asyncio.Event()
        self.accepted = asyncio.Event()
        self.stopped = asyncio.Event()
        self.exited = asyncio.Event()
        self.reaped = asyncio.Event()

    async def accept_offer(
        self,
        sdp: str,
        token: str,
        ttl_seconds: int,
        lifetime_seconds: int,
        *,
        viewing: object = None,
    ) -> str:
        assert (sdp, token, ttl_seconds) == (SDP, TOKEN, 30)
        # O processo vive até o fim do canal de controle; o agente conta cada período.
        assert SCREEN_MAX_LIFETIME_SECONDS < lifetime_seconds <= SCREEN_PROCESS_MAX_SECONDS
        self.started.set()
        await self.accepted.wait()
        return "SCREEN-ANSWER"

    def stop(self) -> None:
        self.stopped.set()

    def stop_reported(self) -> bool:
        return False

    async def wait(self) -> None:
        await self.exited.wait()
        self.reaped.set()


DEVICE_ID = "3fa9c10d7be2465a"


async def open_screen(lab: Lab, screen_id: str) -> str:
    return await lab.open(
        session=screen_id, scopes=["screen"], device_id=DEVICE_ID, parent_session_id=SESSION
    )


async def test_a_new_screen_waits_for_the_previous_process_to_exit(lab: Lab) -> None:
    lab.service._devices = _Approvals(DeviceDecision.APPROVED)  # type: ignore[assignment]
    first, second = FakeScreenPeer(), FakeScreenPeer()
    factory = iter((first, second))
    lab.service._screen_factory = lambda: next(factory)
    first.accepted.set()
    second.accepted.set()
    await lab.open_authenticated(device_id=DEVICE_ID)
    assert await open_screen(lab, "first-screen") == "SCREEN-ANSWER"

    replacement = asyncio.create_task(open_screen(lab, "second-screen"))
    try:
        await asyncio.wait_for(first.stopped.wait(), timeout=1)
        assert not second.started.is_set()
        first.exited.set()
        assert await asyncio.wait_for(replacement, timeout=1) == "SCREEN-ANSWER"
        assert first.reaped.is_set()
        await lab.service.close("first-screen")
        assert not second.stopped.is_set()
        assert lab.service.authenticated
    finally:
        first.exited.set()
        second.exited.set()
        replacement.cancel()
        await asyncio.gather(replacement, return_exceptions=True)


async def test_screen_rechecks_approval_while_the_parent_is_still_authenticated(lab: Lab) -> None:
    approvals = _Approvals(DeviceDecision.APPROVED)
    lab.service._devices = approvals  # type: ignore[assignment]

    def unexpected_screen() -> ScreenPeer:
        pytest.fail("O processo de tela não deve ser criado.")

    lab.service._screen_factory = unexpected_screen
    await lab.open_authenticated(device_id=DEVICE_ID, device_name="iPhone")
    approvals.decision = DeviceDecision.DENIED

    with pytest.raises(DirectRefused) as refused:
        await open_screen(lab, "screen")

    assert refused.value.code == "device_denied"
    assert approvals.checked == [(DEVICE_ID, "iPhone"), (DEVICE_ID, "iPhone")]
    assert lab.service.authenticated


async def test_screen_closed_during_acceptance_waits_for_process_exit(lab: Lab) -> None:
    lab.service._devices = _Approvals(DeviceDecision.APPROVED)  # type: ignore[assignment]
    screen = FakeScreenPeer()
    lab.service._screen_factory = lambda: screen
    await lab.open_authenticated(device_id=DEVICE_ID)

    opening = asyncio.create_task(open_screen(lab, "screen"))
    try:
        await asyncio.wait_for(screen.started.wait(), timeout=1)
        await lab.service.close("screen")
        assert screen.stopped.is_set()
        screen.accepted.set()
        with pytest.raises(DirectRefused) as refused:
            await asyncio.wait_for(opening, timeout=1)
        assert refused.value.code == REFUSED_CLOSED
        screen.exited.set()
        await asyncio.wait_for(screen.reaped.wait(), timeout=1)
    finally:
        screen.exited.set()
        opening.cancel()
        await asyncio.gather(opening, return_exceptions=True)


@pytest.mark.parametrize(
    ("decision", "code"),
    [(DeviceDecision.PENDING, "device_pending"), (DeviceDecision.DENIED, "device_denied")],
)
async def test_an_offer_from_a_device_the_owner_has_not_approved_is_refused(
    lab: Lab, decision: DeviceDecision, code: str
) -> None:
    approvals = _Approvals(decision)
    lab.service._devices = approvals  # type: ignore[assignment]

    with pytest.raises(DirectRefused) as refused:
        await lab.service.open(
            SESSION, SDP, TOKEN, 30, device_id="3fa9c10d7be2465a", device_name="iPhone"
        )

    assert refused.value.code == code
    assert lab.peers == []  # nenhum par foi criado: nada de negociar com quem não foi aprovado
    assert lab.service.session_id is None
    assert approvals.checked == [("3fa9c10d7be2465a", "iPhone")]


async def test_an_approved_device_opens_the_channel(lab: Lab) -> None:
    approvals = _Approvals(DeviceDecision.APPROVED)
    lab.service._devices = approvals  # type: ignore[assignment]

    await lab.service.open(SESSION, SDP, TOKEN, 30, device_id="3fa9c10d7be2465a", device_name="x")

    assert lab.service.session_id == SESSION
    assert approvals.checked == [("3fa9c10d7be2465a", "x")]


async def test_an_offer_without_a_device_is_decided_by_the_approval_not_waved_through(
    lab: Lab,
) -> None:
    # Sem aparelho a decisão é de `DeviceApprovals.check(None, ...)`: passa só se a API confirmou que
    # não faz a aprovação, e do contrário falha fechado (`device_unknown`).
    closed_gate = _Approvals(DeviceDecision.UNKNOWN)
    lab.service._devices = closed_gate  # type: ignore[assignment]
    with pytest.raises(DirectRefused) as refused:
        await lab.service.open(SESSION, SDP, TOKEN, 30)
    assert refused.value.code == "device_unknown"
    assert closed_gate.checked == [(None, None)] and lab.peers == []

    legacy = _Approvals(DeviceDecision.APPROVED)
    lab.service._devices = legacy  # type: ignore[assignment]
    await lab.service.open(SESSION, SDP, TOKEN, 30)
    assert lab.service.session_id == SESSION


async def test_the_offer_handler_passes_the_device_of_the_envelope_and_answers_with_the_code(
    lab: Lab,
) -> None:
    lab.service._devices = _Approvals(DeviceDecision.DENIED)  # type: ignore[assignment]
    handlers = pc_rtc_handlers(lab.service, lab.transport, lab.envelopes)
    command = Command(
        "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e77",
        "pc.rtc.offer.v1",
        {
            "sessionId": SESSION,
            "sdp": SDP,
            "token": TOKEN,
            "tokenTtlSeconds": 30,
            "maxLifetimeSeconds": 600,
        },
        device_id="3fa9c10d7be2465a",
        device_name="iPhone",
    )

    result = await handlers["pc.rtc.offer.v1"](command)

    assert (result.status.value, result.code) == ("rejected", "device_denied")
    assert lab.transport.sent == []  # nenhuma resposta SDP saiu
