"""Bordas e recusas do salto espalhado; o caminho comum pela faixa está em `test_pc_lane.py`."""

import asyncio
from typing import Any

import pytest

from uniover_agent.core import Command, CommandResult, ResultStatus
from uniover_agent.core.pc.lane_spread import PointerSpread, run_spread, spread_steps

# Espaçamento que nenhum teste chega a esperar: só termina se o salto não esperar.
NEVER = PointerSpread(min_pixels=10, total_seconds=3600.0)
NOW = PointerSpread(min_pixels=10, total_seconds=0.0)
GUARD = 5.0


class Runner:
    """Executor falso: anota cada comando e responde o que o teste mandar, na ordem."""

    def __init__(self, *statuses: ResultStatus | None) -> None:
        self.statuses = list(statuses)
        self.commands: list[Command] = []
        self.ran = asyncio.Event()

    async def __call__(self, command: Command) -> CommandResult | None:
        self.commands.append(command)
        self.ran.set()
        status = self.statuses.pop(0) if self.statuses else ResultStatus.OK
        return None if status is None else CommandResult(command.id, status)


def pointer(**body: Any) -> Command:
    return Command("c1", "pc.pointer.v1", body, sent_at="agora", device_id="phone")


@pytest.mark.parametrize("max_steps", [1, 0, -1])
def test_fewer_than_two_steps_allowed_keeps_the_jump_whole(max_steps: int) -> None:
    assert spread_steps(500, -500, PointerSpread(max_steps=max_steps)) == [(500, -500)]


@pytest.mark.parametrize(
    ("dx", "dy", "expected"),
    [
        (13, 0, [(6, 0), (7, 0)]),
        (0, -13, [(0, -6), (0, -7)]),
        (-13, 1, [(-6, 0), (-7, 1)]),
    ],
)
def test_the_first_size_above_the_minimum_splits_in_two(
    dx: int, dy: int, expected: list[tuple[int, int]]
) -> None:
    assert spread_steps(dx, dy, PointerSpread()) == expected


async def test_each_step_keeps_the_command_identity_and_carries_only_its_move() -> None:
    command = pointer(dx=20, dy=-10, scrollX=0, scrollY=0)
    run = Runner()

    result = await run_spread(command, NOW, [], asyncio.Event(), run)

    assert [c.body for c in run.commands] == [{"dx": 10, "dy": -5}, {"dx": 10, "dy": -5}]
    assert {(c.id, c.type, c.sent_at, c.device_id) for c in run.commands} == {
        ("c1", "pc.pointer.v1", "agora", "phone")
    }
    assert result == CommandResult("c1", ResultStatus.OK)
    assert command.body == {"dx": 20, "dy": -10, "scrollX": 0, "scrollY": 0}


async def test_a_missing_axis_counts_as_zero() -> None:
    run = Runner()

    await run_spread(pointer(dy=20), NOW, [], asyncio.Event(), run)

    assert [c.body for c in run.commands] == [{"dx": 0, "dy": 10}, {"dx": 0, "dy": 10}]


@pytest.mark.parametrize(
    ("command", "spread", "queue"),
    [
        (pointer(dx=500, dy=0), None, []),
        (Command("k1", "pc.key.v1", {"dx": 500, "dy": 0}), NEVER, []),
        (pointer(dx=500, dy=0, scrollX=1), NEVER, []),
        (pointer(dx=500, dy=0, scrollY=-120), NEVER, []),
        (pointer(dx=500, dy=0), NEVER, ["waiting"]),
        (pointer(dx=10, dy=-10), NEVER, []),
    ],
    ids=["disabled", "other-type", "scroll-x", "scroll-y", "busy-queue", "small-jump"],
)
async def test_what_is_not_worth_spreading_runs_once_as_it_came(
    command: Command, spread: PointerSpread | None, queue: list[str]
) -> None:
    run = Runner(ResultStatus.REJECTED)

    result = await run_spread(command, spread, queue, asyncio.Event(), run)

    assert len(run.commands) == 1
    assert run.commands[0] is command
    assert result == CommandResult(command.id, ResultStatus.REJECTED)


@pytest.mark.parametrize("status", [ResultStatus.REJECTED, ResultStatus.FAILED, None])
async def test_a_step_that_does_not_succeed_midway_ends_the_jump(
    status: ResultStatus | None,
) -> None:
    run = Runner(ResultStatus.OK, status)

    result = await run_spread(pointer(dx=40, dy=0), NOW, [], asyncio.Event(), run)

    assert len(run.commands) == 2
    assert result == (None if status is None else CommandResult("c1", status))


async def test_an_error_from_a_step_reaches_the_caller_and_ends_the_jump() -> None:
    seen: list[Command] = []

    async def broken(command: Command) -> CommandResult:
        seen.append(command)
        raise OSError("input blocked")

    with pytest.raises(OSError, match="input blocked"):
        await run_spread(pointer(dx=40, dy=0), NOW, [], asyncio.Event(), broken)

    assert len(seen) == 1


async def test_an_old_arrival_signal_does_not_rush_the_steps() -> None:
    arrival = asyncio.Event()
    arrival.set()  # sobra de um comando que já saiu da fila
    run = Runner()
    task = asyncio.create_task(run_spread(pointer(dx=20, dy=0), NEVER, [], arrival, run))

    await asyncio.wait_for(run.ran.wait(), GUARD)

    assert len(run.commands) == 1
    assert not task.done() and not arrival.is_set()

    arrival.set()
    await asyncio.wait_for(task, GUARD)
    assert len(run.commands) == 2


async def test_something_queued_during_a_step_drops_the_spacing() -> None:
    queue: list[str] = []
    run = Runner()

    async def run_and_queue(command: Command) -> CommandResult | None:
        queue.append("click")
        return await run(command)

    await asyncio.wait_for(
        run_spread(pointer(dx=40, dy=0), NEVER, queue, asyncio.Event(), run_and_queue), GUARD
    )

    assert [c.body["dx"] for c in run.commands] == [10, 10, 10, 10]


async def test_cancelling_during_the_spacing_sends_no_further_step() -> None:
    run = Runner()
    task = asyncio.create_task(run_spread(pointer(dx=40, dy=0), NEVER, [], asyncio.Event(), run))
    await asyncio.wait_for(run.ran.wait(), GUARD)

    task.cancel()

    with pytest.raises(asyncio.CancelledError):
        await task
    assert len(run.commands) == 1
