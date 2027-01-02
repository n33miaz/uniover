"""Handlers do ponteiro e do clique, e a soma dos movimentos pendentes."""

import pytest

from uniover_agent.core import Command, ResultStatus
from uniover_agent.core.pc.handlers import merge_pointer_commands

from .support_pc_handlers import build, run


async def test_pointer_moves_and_scrolls_in_one_command() -> None:
    handlers, pc, _, _ = build()
    status = await run(handlers["pc.pointer.v1"], {"dx": 3, "dy": -2, "scrollY": 120})
    assert status is ResultStatus.OK
    assert pc.calls == [("move", 3, -2), ("scroll", 0, 120)]


async def test_an_empty_pointer_message_still_reaches_the_input_as_traffic() -> None:
    # O app a manda para manter um arrasto vivo: o adaptador a conta sem enviar evento nenhum.
    handlers, pc, _, _ = build()
    await run(handlers["pc.pointer.v1"], {"dx": 0, "dy": 0})
    assert pc.calls == [("move", 0, 0)]


async def test_click_defaults_to_a_single_click() -> None:
    handlers, pc, _, _ = build()
    await run(handlers["pc.click.v1"], {"button": "RIGHT"})
    await run(handlers["pc.click.v1"], {"button": "LEFT", "action": "DOWN"})
    assert pc.calls == [("click", "RIGHT", "CLICK"), ("click", "LEFT", "DOWN")]


def _move(dx: int, dy: int = 0, **extra: int) -> Command:
    return Command("n", "pc.pointer.v1", {"dx": dx, "dy": dy, **extra}, sent_at="ts-novo")


def test_two_moves_are_summed_and_keep_the_id_and_timestamp_of_the_newer() -> None:
    merged = merge_pointer_commands(
        Command("a", "pc.pointer.v1", {"dx": 3, "dy": -1}, sent_at="ts-velho"), _move(4, 5)
    )
    assert merged is not None
    assert (merged.id, merged.sent_at) == ("n", "ts-novo")
    assert merged.body == {"dx": 7, "dy": 4, "scrollX": 0, "scrollY": 0}


def test_two_scrolls_are_summed() -> None:
    merged = merge_pointer_commands(_move(0, scrollY=120), _move(0, scrollY=-240))
    assert merged is not None
    assert merged.body["scrollY"] == -120


def test_an_empty_move_merges_into_a_move() -> None:
    merged = merge_pointer_commands(_move(0, 0), _move(9, 9))
    assert merged is not None
    assert (merged.body["dx"], merged.body["dy"]) == (9, 9)


def test_a_move_and_a_scroll_are_not_merged_in_either_direction() -> None:
    assert merge_pointer_commands(_move(5), _move(0, scrollY=120)) is None
    assert merge_pointer_commands(_move(0, scrollY=120), _move(5)) is None


def test_a_command_with_both_move_and_scroll_is_not_merged_with_anything() -> None:
    mixed = _move(5, scrollY=120)
    assert merge_pointer_commands(mixed, _move(1)) is None
    assert merge_pointer_commands(_move(1), mixed) is None
    assert merge_pointer_commands(mixed, mixed) is None


@pytest.mark.parametrize(
    ("older", "newer"),
    [
        (_move(1500), _move(600)),
        (_move(-1500), _move(-600)),
        (_move(0, 1500), _move(0, 600)),
        (_move(0, scrollY=700), _move(0, scrollY=600)),
        (_move(0, scrollX=-700), _move(0, scrollX=-600)),
    ],
)
def test_a_sum_past_the_adapter_limits_is_not_merged(older: Command, newer: Command) -> None:
    assert merge_pointer_commands(older, newer) is None


def test_a_sum_exactly_at_the_limit_is_merged() -> None:
    merged = merge_pointer_commands(_move(1000), _move(1000))
    assert merged is not None
    assert merged.body["dx"] == 2000


async def test_click_v2_passes_the_modifiers_to_the_input() -> None:
    handlers, pc, _, _ = build()
    await run(handlers["pc.click.v2"], {"button": "LEFT", "modifiers": ["CTRL", "SHIFT"]})
    await run(handlers["pc.click.v2"], {"button": "LEFT", "action": "DOUBLE"})
    await run(handlers["pc.click.v2"], {"button": "RIGHT", "modifiers": ["ALT"], "gapMs": 0})
    assert pc.calls == [
        ("click", "LEFT", "CLICK", ("CTRL", "SHIFT")),
        ("click", "LEFT", "DOUBLE"),
        ("click", "RIGHT", "CLICK", ("ALT",)),
    ]


async def test_click_v2_refused_by_the_input_is_reported_not_raised() -> None:
    handlers, pc, _, _ = build()
    pc.error = ValueError("só CTRL, ALT e SHIFT")
    result = await handlers["pc.click.v2"](Command("1", "pc.click.v2", {"button": "LEFT"}))
    assert (result.status, result.code) == (ResultStatus.REJECTED, "invalid_message")
