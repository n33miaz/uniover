"""Tarefa de início automático no Agendador do Windows de verdade (nome único, sempre removida).

A tarefa é da máquina inteira: o teste usa a fixture `scheduler_tasks`, nunca toca na do agente e
confere no fim, pelo nome, que a sua não sobrou.
"""

import asyncio
from pathlib import Path

import pytest

from uniover_agent.adapters.self_care_checks import query_task, startup_task_check

from .scheduler_tasks import POWERSHELL, SchedulerTasks

windows_only = pytest.mark.skipif(not POWERSHELL.is_file(), reason="precisa do Windows")


@windows_only
async def test_the_real_scheduler_task_is_seen_flagged_repaired_and_always_removed(
    scheduler_tasks: SchedulerTasks, tmp_path: Path
) -> None:

    name = scheduler_tasks.name()
    anchor = tmp_path / "ancora"
    root = tmp_path / "dados"
    anchor.mkdir()
    root.mkdir()
    (anchor / "launcher.ps1").write_text("# l\n", encoding="ascii")
    # Tarefa inofensiva que não é o lançador: roda um script vazio, e só em 2099.
    done = await asyncio.to_thread(scheduler_tasks.register, name, anchor / "other.vbs")
    assert done.returncode == 0, done.stderr
    seen = await asyncio.to_thread(query_task, name)
    assert seen is not None and seen.present and seen.execute.lower().endswith("wscript.exe")

    (anchor / "launcher.vbs").write_text("' v\n", encoding="ascii")
    check = startup_task_check(root, anchor, name=name)
    flagged = await check.run()
    assert not flagged.ok and flagged.fixable and "não aponta" in flagged.detail

    assert check.repair is not None
    assert await check.repair() is None
    fixed = await check.run()
    assert fixed.ok, fixed.detail
    again = await asyncio.to_thread(query_task, name)
    assert again is not None and again.enabled and again.triggers == 2
    assert again.execute.lower().endswith("wscript.exe")


@windows_only
async def test_asking_about_a_task_that_does_not_exist_says_so() -> None:

    state = await asyncio.to_thread(query_task, "UniOver teste inexistente-xyz")
    assert state is not None and not state.present
