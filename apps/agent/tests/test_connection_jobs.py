"""As tarefas de fundo da instalação e dos aparelhos: quais saem, em que ordem e em qual laço."""

import asyncio
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.adapters.tv_use_marker import TvUseMarker
from uniover_agent.composition.connection_jobs import background_jobs
from uniover_agent.composition.pc import build_pc
from uniover_agent.composition.tv import build_tv
from uniover_agent.composition.tv_lane import build_tv_lane
from uniover_agent.config import Settings
from uniover_agent.core import EnvelopeFactory, EnvelopeGate
from uniover_agent.core.diagnostics import DiagnosticsRecorder
from uniover_agent.core.loop_progress import LoopProgress

from .support import AGENT_ID, FakeAudio
from .support_pc_composition import FakeInput, FakeLauncher, FakePower
from .test_disk_alarm import Store

DISK = "DiskAlarm.run"
TV_JOBS = ["TvSessionManager.watch", "tv_work"]
PC_JOBS = ["pc-last-use", "PcVolumeAnnouncer.run"]


async def tv_work() -> None:
    """Uma tarefa de fundo da TV, no lugar das que o aparelho traz."""


def name_of(job: Any) -> str:
    """O nome da tarefa; o das marcas de uso é o do arquivo que cada uma grava."""
    owner = getattr(job, "__self__", None)
    return owner._path.name if isinstance(owner, TvUseMarker) else job.__qualname__


@pytest.mark.parametrize(
    ("devices", "own_loop", "main", "on_tv_loop"),
    [
        (False, False, [DISK], []),
        (True, False, [DISK, "tv-last-use", *TV_JOBS, *PC_JOBS], []),
        (True, True, [DISK, "tv-last-use", "LoopProgress.run", *PC_JOBS], TV_JOBS),
    ],
    ids=["both-off", "both-on", "both-on-tv-loop"],
)
async def test_the_jobs_follow_the_devices_that_are_on(
    tmp_path: Path, devices: bool, own_loop: bool, main: list[str], on_tv_loop: list[str]
) -> None:
    clock, transport = FakeClock(), FakeTransport()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
    settings = Settings(
        tv_kind="roku", tv_host="192.168.0.4" if devices else None, pc_control=devices
    )
    tv = build_tv(settings, clock, transport, envelopes)
    pc = build_pc(
        settings,
        transport,
        envelopes,
        platform="win32",
        pc_input=FakeInput(),
        power=FakePower(),
        launcher=FakeLauncher(),
        audio=FakeAudio(),
    )
    assert (tv is not None, pc is not None) == (devices, devices)
    if tv is not None:
        tv.background = [tv_work]

    jobs, tv_jobs = background_jobs(
        settings,
        tmp_path,
        DiagnosticsRecorder(Store(), clock),  # type: ignore[arg-type]
        clock,
        tv=tv,
        tv_hop=build_tv_lane(asyncio.get_running_loop(), enabled=own_loop),
        arrival_progress=LoopProgress() if own_loop else None,
        pc=pc,
        use_marker=TvUseMarker,
    )

    assert [name_of(job) for job in jobs] == main
    assert [name_of(job) for job in tv_jobs] == on_tv_loop
