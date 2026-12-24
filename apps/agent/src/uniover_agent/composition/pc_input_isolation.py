"""Fiação do laço próprio da entrada do PC: a thread dela e o caminho de volta ao do agente."""

import asyncio
from collections.abc import Callable
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from typing import Any

from uniover_agent.adapters import windows_scheduling
from uniover_agent.adapters.loop_lag import LagRecorder, LoopLagMonitor
from uniover_agent.adapters.pc_input_thread import (
    ExceptionHandler,
    MainLoopCaller,
    MainLoopSender,
    PcInputThread,
)
from uniover_agent.adapters.stall_dump import StallDumper
from uniover_agent.core import EnvelopeFactory, EnvelopeGate
from uniover_agent.ports import Clock, Sender, Transport
from uniover_agent.ports.diagnostics import Severity


@dataclass(frozen=True, slots=True)
class _MainLoopLagRecorder:
    """Leva o diagnóstico do atraso ao laço do agente, onde vive a escrita da fila dele."""

    recorder: LagRecorder
    call: Callable[..., None]

    def record(
        self, kind: str, severity: Severity, detail: str, *, component: str | None = None
    ) -> None:
        self.call(partial(self.recorder.record, kind, severity, detail, component=component))


@dataclass(frozen=True, slots=True)
class InputIsolation:
    """Fiação do laço próprio da entrada quando `isolate_input` está ligado."""

    host: PcInputThread | None
    main_call: Callable[..., None] | None
    sender: Sender
    fire: Callable[[dict[str, Any]], None] | None
    lane_gate: EnvelopeGate | None
    lane_envelopes: EnvelopeFactory


def hop_to_main(
    main_call: Callable[..., None] | None, callback: Callable[..., None] | None
) -> Callable[..., None] | None:
    """O aviso de quem roda no laço da entrada, levado ao laço do agente (sem esperar)."""
    if callback is None or main_call is None:
        return callback

    def hop(*args: Any) -> None:
        main_call(callback, *args)

    return hop


def build_input_isolation(  # noqa: PLR0913
    *,
    isolate_input: bool,
    transport: Transport,
    envelopes: EnvelopeFactory,
    gate: EnvelopeGate | None,
    agent_id: str,
    clock_now: Clock,
    prioritize: Callable[[], bool] | None,
    exception_handler: ExceptionHandler | None,
    lag_recorder: LagRecorder | None,
    stall_logs: Path | None,
) -> InputIsolation:
    if not isolate_input:
        return InputIsolation(
            host=None,
            main_call=None,
            sender=transport,
            fire=None,
            lane_gate=gate,
            lane_envelopes=envelopes,
        )
    main_loop = asyncio.get_running_loop()
    main_call = MainLoopCaller(main_loop)
    main_sender = MainLoopSender(main_loop, transport)
    host = PcInputThread(
        prioritize=prioritize or windows_scheduling.raise_thread_priority,
        exception_handler=exception_handler,
        background=[
            LoopLagMonitor(
                name="entrada",
                recorder=(
                    _MainLoopLagRecorder(lag_recorder, main_call)
                    if lag_recorder is not None
                    else None
                ),
            ).run,
            # O cão das paradas só roda onde há pasta de registros (os testes não passam).
            *([StallDumper(stall_logs).run] if stall_logs is not None else []),
        ],
    )
    # O laço da entrada tem o seu próprio portão e a sua própria fábrica de envelopes: o que os
    # dois laços compartilham é só o que é imutável.
    lane_gate = EnvelopeGate(agent_id)
    lane_envelopes = EnvelopeFactory(agent_id, lane_gate, clock_now)
    return InputIsolation(
        host=host,
        main_call=main_call,
        sender=main_sender,
        fire=main_sender.fire,
        lane_gate=lane_gate,
        lane_envelopes=lane_envelopes,
    )
