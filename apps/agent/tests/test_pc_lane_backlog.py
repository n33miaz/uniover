"""O atraso do ponteiro na fila do PC: o que se soma, o que se descarta e o que nunca se perde."""

from collections import deque
from collections.abc import Callable
from datetime import UTC, datetime

import pytest

from uniover_agent.core.domain import Command
from uniover_agent.core.pc.absolute import ABS_POINTER_TYPE
from uniover_agent.core.pc.handlers import MAX_POINTER_DELTA, POINTER_TYPE
from uniover_agent.core.pc.lane_backlog import PointerBacklog

NOW = datetime(2026, 1, 1, tzinfo=UTC).isoformat()


def move(command_id: str, dx: int) -> Command:
    return Command(id=command_id, type=POINTER_TYPE, body={"dx": dx, "dy": 0}, sent_at=NOW)


def position(command_id: str) -> Command:
    return Command(id=command_id, type=ABS_POINTER_TYPE, body={}, sent_at=NOW)


def click(command_id: str) -> Command:
    return Command(id=command_id, type="pc.click.v1", body={"action": "UP"}, sent_at=NOW)


def build(
    *commands: Command,
    direct: set[str] | None = None,
    stale: Callable[[Command], bool] | None = lambda _: False,
) -> tuple[PointerBacklog, deque[tuple[Command, float]]]:
    queue = deque((command, float(at)) for at, command in enumerate(commands))
    backlog = PointerBacklog(
        queue,
        direct if direct is not None else set(),
        silent_types=frozenset({POINTER_TYPE, ABS_POINTER_TYPE}),
        pointer_stale=stale,
        limit=4,
    )
    return backlog, queue


def ids(queue: deque[tuple[Command, float]]) -> list[str]:
    return [command.id for command, _ in queue]


def test_shrinking_sums_the_newest_pair_and_keeps_the_time_of_the_older() -> None:
    direct = {"a", "b", "c"}
    backlog, queue = build(move("a", 1), move("b", 2), move("c", 4), direct=direct)
    backlog.shrink()
    assert [(c.id, c.body["dx"], at) for c, at in queue] == [("a", 1, 0.0), ("c", 6, 1.0)]
    assert direct == {"a", "c"}


def test_shrinking_keeps_only_the_newest_of_two_neighbouring_positions() -> None:
    direct = {"a", "b"}
    backlog, queue = build(position("a"), position("b"), direct=direct)
    backlog.shrink()
    assert list(queue) == [(position("b"), 1.0)]
    assert direct == {"b"}


def test_shrinking_drops_the_oldest_move_when_no_pair_can_be_summed() -> None:
    direct = {"a", "b"}
    backlog, queue = build(
        click("x"), move("a", MAX_POINTER_DELTA), move("b", MAX_POINTER_DELTA), direct=direct
    )
    backlog.shrink()
    assert ids(queue) == ["x", "b"]
    assert direct == {"b"}


def test_shrinking_never_drops_a_command_that_has_an_answer() -> None:
    backlog, queue = build(click("x"), click("y"))
    backlog.shrink()
    assert ids(queue) == ["x", "y"]


def test_the_overflow_is_reported_again_only_after_the_queue_empties(
    caplog: pytest.LogCaptureFixture,
) -> None:
    backlog, _ = build(*(move(str(n), 1) for n in range(6)))
    with caplog.at_level("WARNING"):
        backlog.shrink()
        backlog.shrink()
        assert caplog.text.count("faixa do PC cheia (4 comandos esperando)") == 1
        backlog.emptied()
        backlog.shrink()
    assert caplog.text.count("faixa do PC cheia (4 comandos esperando)") == 2


def test_coalescing_sums_the_neighbours_up_to_the_first_click() -> None:
    direct = {"a", "b", "c", "d"}
    backlog, queue = build(move("b", 2), move("c", 4), click("x"), move("d", 8), direct=direct)
    merged = backlog.coalesce(move("a", 1))
    assert (merged.id, merged.body["dx"]) == ("c", 7)
    assert ids(queue) == ["x", "d"]
    assert direct == {"c", "d"}


def test_coalescing_stops_at_another_origin_and_at_a_stale_move() -> None:
    backlog, queue = build(move("b", 2), direct={"b"})
    assert backlog.coalesce(move("a", 1)).id == "a"
    assert ids(queue) == ["b"]

    backlog, queue = build(move("b", 2), stale=lambda command: command.id == "b")
    assert backlog.coalesce(move("a", 1)).id == "a"
    assert ids(queue) == ["b"]


def test_without_the_staleness_hook_only_positions_are_coalesced() -> None:
    backlog, queue = build(move("b", 2), stale=None)
    assert backlog.coalesce(move("a", 1)).id == "a"
    assert ids(queue) == ["b"]

    direct = {"p", "q", "r"}
    backlog, queue = build(position("q"), position("r"), click("x"), direct=direct, stale=None)
    assert backlog.coalesce(position("p")).id == "r"
    assert ids(queue) == ["x"]
    assert direct == {"r"}
