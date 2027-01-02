"""Os avisos da trava da tela e do ajudante desatualizado, e o item que a trava mostra."""

import pytest

from uniover_agent.adapters.installed_helper import (
    HELPER_CHANGE_FILE,
    HELPER_DIFFERENT_MESSAGE,
    HELPER_MESSAGE,
)
from uniover_agent.adapters.tray_controller import (
    HELPER_TITLE,
    LOCK_MENU_MESSAGE,
    LOCK_MESSAGE,
    LOCK_TITLE,
)
from uniover_agent.adapters.unlock_candidates import LOCK_CHANGE_FILE, LOCK_OFF, LOCK_UP_TO_DATE

from .support_tray_controller import World
from .support_tray_controller import world as world  # noqa: PLC0414 - fixture

LOCK_BALLOON = (LOCK_MESSAGE, LOCK_TITLE)


def _lock_change(world: World, change: str) -> None:
    runtime = world.base / "runtime"
    runtime.mkdir(exist_ok=True)
    (runtime / LOCK_CHANGE_FILE).write_text(change, encoding="ascii")


def test_a_lock_to_turn_on_again_warns_once_even_after_a_restart(world: World) -> None:
    _lock_change(world, "a" * 64)
    controller = world.controller()
    controller.refresh(announce=False)
    assert world.balloons == []  # the icon is not there yet
    controller.refresh()
    controller.refresh()
    assert world.balloons == [LOCK_BALLOON]

    world.controller().refresh()
    assert world.balloons == [LOCK_BALLOON]

    _lock_change(world, "b" * 64)
    world.controller().refresh()
    assert world.balloons == [LOCK_BALLOON] * 2


def test_a_lock_warning_nobody_saw_is_tried_again(world: World) -> None:
    _lock_change(world, "a" * 64)
    controller = world.controller()
    world.deliver = False
    controller.refresh()
    world.deliver = True
    controller.refresh()
    assert world.balloons == [LOCK_BALLOON]


@pytest.mark.parametrize("change", [LOCK_UP_TO_DATE, LOCK_OFF, "", "a" * 63, "pc-casa"])
def test_a_lock_in_order_or_an_unfinished_file_warns_nothing(world: World, change: str) -> None:
    _lock_change(world, change)
    world.controller().refresh()
    assert world.balloons == []


def test_only_a_lock_in_order_lets_the_same_change_warn_again(world: World) -> None:
    controller = world.controller()
    _lock_change(world, "a" * 64)
    controller.refresh()
    # Half written, turned off, then gone (feature off in the server).
    for silent in ("", LOCK_OFF, None):
        if silent is None:
            (world.base / "runtime" / LOCK_CHANGE_FILE).unlink()
        else:
            _lock_change(world, silent)
        controller.refresh()
        _lock_change(world, "a" * 64)
        controller.refresh()
    assert world.balloons == [LOCK_BALLOON]

    _lock_change(world, LOCK_UP_TO_DATE)
    controller.refresh()
    _lock_change(world, "a" * 64)
    world.controller().refresh()
    assert world.balloons == [LOCK_BALLOON] * 2


@pytest.mark.parametrize(
    ("change", "step"),
    [(LOCK_OFF, "on"), ("a" * 64, "update"), (LOCK_UP_TO_DATE, "off"), ("", None), (None, None)],
)
def test_the_lock_item_needs_the_feature_and_the_service(
    world: World, change: str | None, step: str | None
) -> None:
    if change is not None:
        _lock_change(world, change)
    assert world.controller().refresh().lock is None
    world.lock_installed = True
    assert world.controller().refresh().lock == step


def test_the_balloon_points_to_the_item_when_it_is_there(world: World) -> None:
    world.lock_installed = True
    _lock_change(world, "a" * 64)
    controller = world.controller()
    controller.refresh()
    controller.refresh()
    assert world.balloons == [(LOCK_MENU_MESSAGE, LOCK_TITLE)]
    assert '"Atualizar a trava da tela"' in LOCK_MENU_MESSAGE
    assert "secure-desktop" not in LOCK_MENU_MESSAGE
    assert len(LOCK_MENU_MESSAGE) <= 255  # what Windows shows of a balloon


def test_an_older_helper_warns_once_for_each_version_of_its_code(world: World) -> None:
    balloon = (HELPER_MESSAGE, HELPER_TITLE)
    note = world.base / "runtime" / HELPER_CHANGE_FILE
    note.parent.mkdir()
    note.write_text("a" * 64, encoding="ascii")
    controller = world.controller()
    world.deliver = False
    controller.refresh()
    world.deliver = True
    controller.refresh()
    controller.refresh()
    world.controller().refresh()
    assert world.balloons == [balloon]
    for change in ("", "b" * 63, "b" * 64):
        note.write_text(change, encoding="ascii")
        world.controller().refresh()
    assert world.balloons == [balloon] * 2
    assert "uniover-agent secure-desktop install" in HELPER_MESSAGE
    assert len(HELPER_MESSAGE) <= 255  # what Windows shows of a balloon


def test_a_helper_not_proven_older_is_told_as_different(world: World) -> None:
    note = world.base / "runtime" / HELPER_CHANGE_FILE
    note.parent.mkdir()
    for change in ("different:" + "a" * 64, "different:" + "a" * 64, "different:", "other:x"):
        note.write_text(change, encoding="ascii")
        world.controller().refresh()
    assert world.balloons == [(HELPER_DIFFERENT_MESSAGE, HELPER_TITLE)]
    note.write_text("a" * 64, encoding="ascii")  # the same code, now proven older
    world.controller().refresh()
    assert world.balloons[1:] == [(HELPER_MESSAGE, HELPER_TITLE)]
    assert "secure-desktop install" not in HELPER_DIFFERENT_MESSAGE
    assert len(HELPER_DIFFERENT_MESSAGE) <= 255  # what Windows shows of a balloon
