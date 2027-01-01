"""Soma, na hora de executar, dos movimentos que se atrasaram na faixa."""

import asyncio

from .support_pc_lane import Probe, make_lane, move, press


async def test_a_backlog_of_late_moves_is_summed_into_one_and_keeps_the_path() -> None:
    probe = Probe()
    lane = make_lane(probe, pointer_stale=lambda command: command.sent_at == "velho")
    try:
        lane.accept(press("DOWN", "d"))  # a faixa fica presa (o laço engasgou)
        for index in range(1, 11):
            lane.accept(move(index, -index, f"m{index}"))
        lane.accept(press("UP", "u"))
        await asyncio.sleep(0.02)
        probe.gate.set()
        await asyncio.sleep(0.1)

        assert probe.log == ["click:DOWN", "move:55,-55", "click:UP"]  # a soma, e antes do UP
        assert probe.moves[0][0] == "m10"  # o `id` é o do mais novo
    finally:
        await lane.aclose()


async def test_moves_too_old_to_count_are_not_summed_in() -> None:
    probe = Probe()
    lane = make_lane(probe, pointer_stale=lambda command: command.sent_at == "velho")
    try:
        lane.accept(press("DOWN", "d"))
        lane.accept(move(100, 0, "m1", sent_at="velho"))
        lane.accept(move(2, 0, "m2"))
        lane.accept(move(3, 0, "m3"))
        await asyncio.sleep(0.02)
        probe.gate.set()
        await asyncio.sleep(0.1)

        # O velho sai sozinho (o handler de verdade o descarta); os que valem se somam entre si.
        assert probe.log == ["click:DOWN", "move:100,0", "move:5,0"]
    finally:
        await lane.aclose()


async def test_the_sum_never_crosses_a_click_or_mixes_the_cloud_with_the_direct_channel() -> None:
    probe = Probe()
    lane = make_lane(probe, pointer_stale=lambda command: False)
    try:
        lane.accept(press("DOWN", "d"))
        lane.accept(move(1, 0, "a"))
        lane.accept(move(2, 0, "b"))
        lane.accept(press("UP", "u"))
        lane.accept(move(4, 0, "c"))
        lane.submit_direct(move(8, 0, "x"), None)
        lane.submit_direct(move(16, 0, "y"), None)
        await asyncio.sleep(0.02)
        probe.gate.set()
        await asyncio.sleep(0.1)

        assert probe.log == ["click:DOWN", "move:3,0", "click:UP", "move:4,0", "move:24,0"]
    finally:
        await lane.aclose()


async def test_without_the_staleness_hook_the_lane_does_not_sum_when_it_executes() -> None:
    probe = Probe()
    lane = make_lane(probe)
    try:
        lane.accept(press("DOWN", "d"))
        lane.accept(move(1, 0, "a"))
        lane.accept(move(2, 0, "b"))
        await asyncio.sleep(0.02)
        probe.gate.set()
        await asyncio.sleep(0.1)

        assert probe.log == ["click:DOWN", "move:1,0", "move:2,0"]
    finally:
        await lane.aclose()
