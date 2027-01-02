"""Faixa do PC cheia: o que se soma, o que se descarta e o que nunca se perde."""

import asyncio

import pytest

from uniover_agent.core.pc.handlers import MAX_POINTER_DELTA
from uniover_agent.core.process_message import MAX_PENDING_PC

from .support_pc_lane import Lab, build, click, pointer, scroll, settle, start_blocked_down


async def test_a_backlog_merges_the_newest_moves_and_keeps_the_whole_path() -> None:
    lab = Lab()
    process, _ = build(lab)
    await start_blocked_down(lab, process)  # trava a faixa: o DOWN está em execução, fora da fila
    total = MAX_PENDING_PC + 72
    for step in range(total):
        await process(pointer(step + 1))
        assert len(process.lane._queue) <= MAX_PENDING_PC
    lab.pc_gate.set()
    await settle()
    await asyncio.sleep(0.05)
    moved = [int(entry.split(":")[1]) for entry in lab.log if entry.startswith("pointer")]
    # A fila guardou no máximo `MAX_PENDING_PC` movimentos e a soma do caminho não se perdeu.
    assert lab.log[0] == "click:DOWN"
    assert len(moved) == MAX_PENDING_PC
    assert sum(moved) == sum(range(1, total + 1))
    assert all(abs(delta) <= MAX_POINTER_DELTA for delta in moved)
    await process.aclose()


async def test_a_sum_past_the_real_limit_is_not_merged_the_oldest_move_is_dropped_instead(
    caplog: pytest.LogCaptureFixture,
) -> None:
    lab = Lab()
    process, _ = build(lab)
    await start_blocked_down(lab, process)
    total = MAX_PENDING_PC + 40
    big = MAX_POINTER_DELTA * 3 // 4  # dois deles passam do limite do adaptador
    with caplog.at_level("WARNING"):
        for _ in range(total):
            await process(pointer(big))
    assert caplog.text.count("descartando") == 1
    lab.pc_gate.set()
    await settle()
    await asyncio.sleep(0.05)
    moved = [int(entry.split(":")[1]) for entry in lab.log if entry.startswith("pointer")]
    assert moved == [big] * MAX_PENDING_PC  # nenhum passou do limite; sobraram os mais novos
    await process.aclose()


async def test_moves_and_scrolls_are_never_merged_so_their_order_is_kept() -> None:
    lab = Lab()
    process, _ = build(lab)
    await start_blocked_down(lab, process)
    total = MAX_PENDING_PC + 40
    sent = [("pointer" if n % 2 == 0 else "scroll", n + 1) for n in range(total)]
    for kind, value in sent:
        await process(pointer(value) if kind == "pointer" else scroll(value))
    lab.pc_gate.set()
    await settle()
    await asyncio.sleep(0.05)
    expected = [f"{kind}:{value}" for kind, value in sent[-MAX_PENDING_PC:]]
    # Nada se somou (vizinhos de tipos diferentes); o mais antigo saiu e a ordem ficou.
    assert lab.log[1:] == expected
    await process.aclose()


@pytest.mark.parametrize(("before", "after"), [(94, 100), (5, 200)])
async def test_merging_moves_never_carries_motion_across_a_click(before: int, after: int) -> None:
    lab = Lab()
    process, _ = build(lab)
    await start_blocked_down(lab, process)
    for _ in range(before):
        await process(pointer(1))
    await process(click("UP"))
    for _ in range(after):
        await process(pointer(1000))
    lab.pc_gate.set()
    await settle()
    await asyncio.sleep(0.05)
    up = lab.log.index("click:UP")
    moved_before = [int(e.split(":")[1]) for e in lab.log[:up] if e.startswith("pointer")]
    moved_after = [int(e.split(":")[1]) for e in lab.log[up:] if e.startswith("pointer")]
    # Tudo o que veio antes do UP ainda roda antes dele, e tudo o que veio depois, depois.
    assert sum(moved_before) == before
    assert sum(moved_after) == after * 1000
    assert len(moved_before) + 1 + len(moved_after) <= MAX_PENDING_PC
    await process.aclose()


async def test_a_backlog_warns_once_per_overflow(caplog: pytest.LogCaptureFixture) -> None:
    lab = Lab()
    process, _ = build(lab)
    await start_blocked_down(lab, process)
    with caplog.at_level("WARNING"):
        for step in range(MAX_PENDING_PC + 50):
            await process(pointer(step))
    assert caplog.text.count("faixa do PC cheia") == 1
    await process.aclose()


async def test_a_backlog_never_drops_a_command_that_has_an_answer() -> None:
    lab = Lab()
    process, transport = build(lab)
    await start_blocked_down(lab, process)
    await process(click("UP"))
    for step in range(MAX_PENDING_PC + 20):
        await process(pointer(step))
    lab.pc_gate.set()
    await settle()
    await asyncio.sleep(0.05)
    assert "click:UP" in lab.log
    assert lab.log.index("click:DOWN") < lab.log.index("click:UP")
    assert len(transport.sent) == 2  # as respostas do DOWN e do UP; o movimento é silencioso
    await process.aclose()


async def test_finished_pointer_moves_leave_nothing_behind() -> None:
    lab = Lab()
    process, _ = build(lab)
    for step in range(500):
        await process(pointer(step))
        if step % 50 == 0:
            await settle()
    await settle()
    await asyncio.sleep(0.05)
    assert len([entry for entry in lab.log if entry.startswith("pointer")]) == 500
    # Fila vazia e só o consumidor único vivo: nada acumula com o uso do mouse.
    assert len(process.lane._queue) == 0
    assert len(process.lane._tasks) == 1
    await process.aclose()
    assert len(process.lane._tasks) == 0
