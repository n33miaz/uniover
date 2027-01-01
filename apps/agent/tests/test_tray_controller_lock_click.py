"""O clique no item da trava: um pedido por vez, e a recusa ou a falha são ditas."""

import threading

import pytest

from uniover_agent.adapters.tray_controller import LOCK_FAILED, LOCK_TITLE

from .support_tray_controller import World
from .support_tray_controller import world as world  # noqa: PLC0414 - fixture


def _finish_lock() -> None:
    for thread in threading.enumerate():
        if thread.name == "tray-lock":
            thread.join(10)
            assert not thread.is_alive()


@pytest.mark.parametrize(("step", "state"), [("on", "on"), ("update", "on"), ("off", "off")])
def test_a_click_on_the_lock_item_asks_once_and_says_nothing_when_done(
    world: World, step: str, state: str
) -> None:
    world.controller().handle("lock", step)
    _finish_lock()
    assert world.lock_requests == [state]
    assert world.balloons == []


def test_a_second_click_does_nothing_while_the_request_is_open(world: World) -> None:
    opened, answered = threading.Event(), threading.Event()

    def wait() -> str:
        opened.set()
        assert answered.wait(10)
        return ""

    world.switch_lock = wait
    controller = world.controller()
    try:
        controller.handle("lock", "on")
        assert opened.wait(10)
        controller.handle("lock", "on")
        controller.handle("open")  # the rest of the menu still answers
        controller.refresh()
        assert world.opened_urls == ["https://uniover.example"]
        assert world.lock_requests == ["on"]
    finally:
        answered.set()
        _finish_lock()
    controller.handle("lock", "off")
    _finish_lock()
    assert world.lock_requests == ["on", "off"]


def test_a_refused_lock_request_is_said_and_can_be_tried_again(world: World) -> None:
    refusal = "Permissão recusada. Nada mudou neste PC."
    world.switch_lock = lambda: refusal
    controller = world.controller()
    for _ in range(2):
        controller.handle("lock", "on")
        _finish_lock()
    assert world.lock_requests == ["on", "on"]
    assert world.balloons == [(refusal, LOCK_TITLE)] * 2


def test_a_lock_request_that_breaks_is_said_recorded_and_frees_the_item(world: World) -> None:
    def broken() -> str:
        raise OSError("sem processo")

    world.switch_lock = broken
    controller = world.controller()
    controller.handle("lock", "on")
    _finish_lock()
    assert world.balloons == [(LOCK_FAILED, LOCK_TITLE)]
    assert [kind for kind, _, _ in world.records] == ["tray.action_failed"]
    controller.handle("lock", "on")
    _finish_lock()
    assert world.lock_requests == ["on", "on"]


@pytest.mark.parametrize("shown", [None, "F1RR-8H6R-KZVK-EY10"])
def test_the_lock_item_takes_nothing_but_its_three_steps(world: World, shown: str | None) -> None:
    world.controller().handle("lock", shown)
    _finish_lock()
    assert world.lock_requests == []
