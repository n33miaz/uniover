"""Montagem do canal direto do PC (WebRTC) e do processo da tela."""

import logging
import sys
from collections.abc import Callable
from functools import partial
from typing import Any

from uniover_agent.adapters.pc_direct_aiortc import build_peer
from uniover_agent.adapters.pc_input_guard import GUARD
from uniover_agent.adapters.pc_screen_presence import keep_screen_stop
from uniover_agent.adapters.pc_screen_process import ScreenProcess
from uniover_agent.config import Settings, require_pc_direct_extra_ranges
from uniover_agent.core import (
    ClockOffset,
    DirectSettings,
    EnvelopeFactory,
    EnvelopeGate,
    PcDirectService,
)
from uniover_agent.core.pc.devices import DeviceApprovals
from uniover_agent.core.pc.direct_types import ReconcileClaim, TvCounts
from uniover_agent.ports import DirectPeerFactory, Sender, TransportError

_log = logging.getLogger("uniover_agent")


class _LatestScreen:
    """O processo da tela mais novo: cada renovação da tela sobe outro, com outras conexões."""

    def __init__(self) -> None:
        self.process: ScreenProcess | None = None

    def keeping(self, build: Callable[[], ScreenProcess]) -> Callable[[], ScreenProcess]:
        def create() -> ScreenProcess:
            self.process = build()
            return self.process

        return create


def _build_direct(  # noqa: PLR0913, PLR0917 - dependências da montagem
    settings: Settings,
    sender: Sender,
    fire: Callable[[dict[str, Any]], None] | None,
    envelopes: EnvelopeFactory,
    gate: EnvelopeGate,
    agent_id: str,
    clock: ClockOffset,
    factory: DirectPeerFactory | None,
    record: Callable[[str, str, str], None] | None,
    devices: DeviceApprovals | None = None,
    *,
    absolute: bool = False,
    screen: _LatestScreen | None = None,
) -> PcDirectService:
    async def notify_closed(session_id: str, reason: str, tv: TvCounts | None) -> None:
        envelope = envelopes.pc_rtc_closed(
            session_id,
            reason,
            tv.keys if tv is not None else None,
            tv.texts if tv is not None else None,
        )
        if fire is not None:
            fire(envelope)  # o aviso não prende o laço da entrada se o principal estiver parado
            return
        try:
            await sender.send(envelope)
        except TransportError as exc:
            _log.debug("aviso de canal direto fechado não enviado (%s)", exc)

    async def announce_reconcile(claim: ReconcileClaim) -> None:
        envelope = envelopes.pc_rtc_reconcile(claim.session_id, claim.ticket)
        if fire is not None:
            fire(envelope)  # como o aviso de fechamento: não prende o laço da entrada
            return
        await sender.send(envelope)

    # As faixas extras são validadas uma vez, aqui na montagem; a mesma lista vale para o canal de
    # controle (serviço e par) e para a tela (o processo filho a recebe na mensagem de início).
    extra_ranges = require_pc_direct_extra_ranges(settings)
    screen = screen or _LatestScreen()
    service = PcDirectService(
        factory=factory
        or partial(
            build_peer, extra_ranges=extra_ranges, ice_servers=tuple(settings.pc_direct_ice_servers)
        ),
        agent_id=agent_id,
        gate=gate,
        api_clock=clock,
        notify_closed=notify_closed,
        record=record,
        settings=DirectSettings(
            connect_timeout_seconds=settings.pc_direct_connect_timeout_seconds,
            idle_seconds=settings.pc_direct_idle_seconds,
            max_lifetime_seconds=settings.pc_direct_max_lifetime_seconds,
            api_grace_seconds=settings.pc_direct_api_grace_seconds,
            reconcile_seconds=settings.pc_direct_reconcile_seconds,
        ),
        devices=devices,
        announce_reconcile=announce_reconcile,
        screen_factory=(
            screen.keeping(partial(ScreenProcess, record, extra_ranges))
            if sys.platform == "win32" and devices is not None
            else None
        ),
        absolute=absolute,
        extra_ranges=extra_ranges,
        screen_stop_keeper=keep_screen_stop if sys.platform == "win32" else None,
    )
    # A mesma trava que as perguntas de permissão seguram: o app sabe por que a entrada parou.
    service.bind_consent(GUARD)
    return service
