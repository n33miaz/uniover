import logging
import threading

import pytest

from uniover_agent.adapters.network_change import (
    CHANGED,
    STOPPED,
    WindowsNetworkChangeWatcher,
)


class ScriptedApi:
    """Windows de mentira: cada espera devolve o próximo resultado do roteiro."""

    def __init__(self, script: list[str]) -> None:
        self._script = list(script)
        self._next = 100

    def create_event(self) -> int | None:
        self._next += 1
        return self._next

    def set_event(self, handle: int) -> None:
        return None

    def close_handle(self, handle: int) -> None:
        return None

    def wait_for_change(self, changed_handle: int, stop_handle: int) -> str:
        return self._script.pop(0)


def test_callback_exception_does_not_end_the_watch_loop(
    caplog: pytest.LogCaptureFixture,
) -> None:
    calls: list[int] = []
    second_call = threading.Event()

    def on_change() -> None:
        calls.append(len(calls) + 1)
        if len(calls) == 1:
            raise RuntimeError("segredo-do-callback")
        second_call.set()

    watcher = WindowsNetworkChangeWatcher(on_change, ScriptedApi([CHANGED, CHANGED, STOPPED]))

    with caplog.at_level(logging.WARNING):
        watcher.start()
        reached = second_call.wait(timeout=5)
        watcher.stop()

    assert reached, "o laço morreu depois da exceção do callback"
    assert calls == [1, 2]
    assert caplog.records
    assert "segredo-do-callback" not in caplog.text
