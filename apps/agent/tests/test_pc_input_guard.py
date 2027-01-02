"""Who listens to the guard of the remote input hears a prompt open and close, and only hears."""

import threading
import time
from collections.abc import Callable

import pytest

from uniover_agent.adapters.pc_input_guard import InputGuard
from uniover_agent.ports.pc import PcInputRefused

_WAIT = 5.0


def wait_for(condition: Callable[[], bool]) -> None:
    deadline = time.monotonic() + _WAIT
    while not condition():
        assert time.monotonic() < deadline, "the listener was not told"
        time.sleep(0.001)


def test_the_listener_hears_the_first_prompt_open_and_the_last_one_close() -> None:
    guard = InputGuard()
    heard: list[bool] = []
    guard.listen(lambda: heard.append(guard.asking))

    first = guard.hold()
    wait_for(lambda: heard == [True])
    second = guard.hold()
    guard.release(first)
    assert guard.asking is True
    guard.release(second)
    wait_for(lambda: len(heard) > 1)

    assert heard == [True, False]


def test_a_listener_that_left_is_not_told() -> None:
    guard = InputGuard()
    gone: list[None] = []
    stays = threading.Event()
    leave = guard.listen(lambda: gone.append(None))
    guard.listen(stays.set)
    leave()
    leave()  # twice is harmless

    guard.hold()

    assert stays.wait(_WAIT)
    assert gone == []


def test_a_listener_that_raises_changes_nothing_and_the_next_one_hears() -> None:
    guard = InputGuard()
    heard = threading.Event()

    def broken() -> None:
        raise RuntimeError("listener")

    guard.listen(broken)
    guard.listen(heard.set)

    mark = guard.hold()

    assert heard.wait(_WAIT)
    with pytest.raises(PcInputRefused):
        guard.send(lambda: None)
    assert guard.release(mark) is True
    guard.send(lambda: None)


def test_a_listener_that_never_returns_delays_neither_the_prompt_nor_the_input() -> None:
    guard = InputGuard()
    stuck, leave = threading.Event(), threading.Event()
    done: list[str] = []

    def slow() -> None:
        stuck.set()
        leave.wait(_WAIT)

    guard.listen(slow)

    def work() -> None:
        mark = guard.hold()
        assert stuck.wait(_WAIT)
        with pytest.raises(PcInputRefused):
            guard.send(lambda: None)
        guard.release(mark)
        guard.send(lambda: done.append("sent"))

    worker = threading.Thread(target=work, daemon=True)
    worker.start()
    worker.join(_WAIT / 2)
    finished = not worker.is_alive()
    leave.set()

    assert finished
    assert done == ["sent"]


def test_without_a_thread_for_the_listener_the_block_still_holds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    guard = InputGuard()
    guard.listen(lambda: None)

    def refuse(_self: threading.Thread) -> None:
        raise RuntimeError("can't start new thread")

    monkeypatch.setattr(threading.Thread, "start", refuse)

    mark = guard.hold()
    with pytest.raises(PcInputRefused):
        guard.send(lambda: None)
    assert guard.release(mark) is True
