"""Salto grande do ponteiro executado pela faixa em passos."""

import asyncio

import pytest

from uniover_agent.core.pc.lane import PointerSpread, spread_steps

from .support_pc_lane import Probe, make_lane, move, press


@pytest.mark.parametrize(
    ("dx", "dy"), [(60, 0), (-60, 35), (13, 13), (100, -100), (1000, 1), (0, -37), (25, 24)]
)
def test_a_big_jump_becomes_two_to_four_steps_with_the_exact_same_path(dx: int, dy: int) -> None:
    steps = spread_steps(dx, dy, PointerSpread())

    assert 2 <= len(steps) <= 4
    assert sum(sx for sx, _ in steps) == dx and sum(sy for _, sy in steps) == dy
    # Cada passo anda no sentido do salto, sem voltar atrás.
    assert all(sx * dx >= 0 and sy * dy >= 0 for sx, sy in steps)


@pytest.mark.parametrize(("dx", "dy"), [(0, 0), (1, 1), (12, -12), (-5, 0), (0, 12)])
def test_a_small_jump_stays_one_step(dx: int, dy: int) -> None:
    assert spread_steps(dx, dy, PointerSpread()) == [(dx, dy)]


def test_the_number_of_steps_grows_with_the_jump_up_to_the_limit() -> None:
    counts = [len(spread_steps(size, 0, PointerSpread())) for size in (13, 30, 40, 500)]

    assert counts == [2, 3, 4, 4]


async def test_a_big_jump_alone_in_the_queue_is_spread_over_the_configured_time() -> None:
    probe = Probe()
    lane = make_lane(probe, spread=PointerSpread(min_pixels=10, total_seconds=0.06))
    try:
        lane.accept(move(40, 0))
        await asyncio.sleep(0.3)

        assert [m[1] for m in probe.moves] == [10, 10, 10, 10]
        assert probe.times[-1] - probe.times[0] >= 0.04  # espalhados, não de uma vez
    finally:
        await lane.aclose()


async def test_nothing_is_spread_while_something_else_waits_behind_the_move() -> None:
    probe = Probe()
    lane = make_lane(probe, spread=PointerSpread(min_pixels=10, total_seconds=0.2))
    try:
        lane.accept(press("DOWN", "d"))
        lane.accept(move(40, 0))  # o DOWN segura a faixa
        lane.accept(press("UP", "u"))
        await asyncio.sleep(0.05)
        probe.gate.set()
        await asyncio.sleep(0.1)

        assert probe.log == ["click:DOWN", "move:40,0", "click:UP"]  # um passo só, na ordem
    finally:
        await lane.aclose()


async def test_a_command_that_arrives_while_a_jump_is_spread_flushes_the_rest_at_once() -> None:
    probe = Probe()
    lane = make_lane(probe, spread=PointerSpread(min_pixels=10, total_seconds=3.0))
    try:
        lane.accept(move(40, 0))
        await asyncio.sleep(0.05)  # o primeiro passo saiu; o espaçamento de 1 s está correndo
        assert probe.log == ["move:10,0"]
        lane.accept(press("UP", "u"))
        await asyncio.sleep(0.1)

        # O clique não esperou os 3 s: o resto do salto saiu já, ANTES dele (a ordem é a de sempre).
        assert probe.log == ["move:10,0", "move:10,0", "move:10,0", "move:10,0", "click:UP"]
    finally:
        await lane.aclose()


async def test_a_refused_step_stops_the_rest_of_the_jump() -> None:
    probe = Probe()
    probe.refuse_moves = True
    lane = make_lane(probe, spread=PointerSpread(min_pixels=10, total_seconds=0.02))
    try:
        lane.accept(move(40, 0))
        await asyncio.sleep(0.1)

        assert probe.moves == []
        assert lane._consumer is not None and not lane._consumer.done()
    finally:
        await lane.aclose()
