"""As tarefas de fundo da instalação e dos aparelhos: o alarme de disco, a TV e o PC."""

import shutil
from pathlib import Path

from uniover_agent.adapters.tv_use_marker import MARKER_FILE as TV_USE_MARKER_FILE
from uniover_agent.adapters.tv_use_marker import PC_MARKER_FILE as PC_USE_MARKER_FILE
from uniover_agent.adapters.tv_use_marker import TvUseMarker
from uniover_agent.composition.pc import PcSetup
from uniover_agent.composition.tv import TvSetup
from uniover_agent.composition.tv_lane import Job, TvLaneHop
from uniover_agent.config import Settings
from uniover_agent.core.diagnostics import DiagnosticsRecorder
from uniover_agent.core.disk_alarm import DiskAlarm
from uniover_agent.core.loop_progress import LoopProgress
from uniover_agent.ports import Clock


def background_jobs(  # noqa: PLR0913 - o que as tarefas usam, nomeado
    settings: Settings,
    root: Path,
    recorder: DiagnosticsRecorder,
    clock: Clock,
    *,
    tv: TvSetup | None,
    tv_hop: TvLaneHop,
    arrival_progress: LoopProgress | None,
    pc: PcSetup | None,
    use_marker: type[TvUseMarker],
) -> tuple[list[Job], list[Job]]:
    """As tarefas do laço principal e as da TV quando ela tem laço próprio (sobem nele).

    `root` é a pasta da instalação."""
    tv_jobs: list[Job] = []
    # O disco da instalação: um diagnóstico quando o espaço piora de nível e outro quando volta.
    jobs: list[Job] = [
        DiskAlarm(
            lambda: shutil.disk_usage(root).free,
            recorder,
            clock,
            warn_bytes=settings.disk_warn_mb * 1024 * 1024,
            critical_bytes=settings.disk_critical_mb * 1024 * 1024,
        ).run,
    ]
    if tv is not None:
        # A atualização do agente espera a TV ficar parada: a marca de último uso é o que ela lê.
        marker = use_marker(
            root / "runtime" / TV_USE_MARKER_FILE, tv.manager.seconds_since_use, clock
        )
        jobs = [*jobs, marker.run]
        if tv_hop.host is None:
            jobs = [*jobs, tv.manager.watch, *tv.background]
        else:
            # A sessão e as tarefas da TV rodam no laço da faixa; aqui fica só o relógio das
            # paradas deste laço, que a idade das teclas da nuvem também desconta.
            tv_jobs = [tv.manager.watch, *tv.background]
            if arrival_progress is not None:
                jobs = [*jobs, arrival_progress.run]
    if pc is not None:
        # Uma sessão do touchpad também adia a atualização: reiniciar o agente a cortaria no meio.
        pc_marker = use_marker(
            root / "runtime" / PC_USE_MARKER_FILE, pc.use.seconds_since_use, clock
        )
        jobs = [*jobs, pc_marker.run]
        if pc.volume is not None:
            # A leitura periódica: o volume que mudou por fora (o teclado do PC) chega à API.
            jobs = [*jobs, pc.volume.run]
    return jobs, tv_jobs
