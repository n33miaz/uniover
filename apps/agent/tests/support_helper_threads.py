"""Ends the background threads of the secure desktop helper that a test started.

In production they end with the helper process. Tests run `run_helper` many times in one process, so
a loop left alive reaches the later tests (for one, through a replaced `time.sleep`).
"""

import threading
from collections.abc import Callable, Iterator
from typing import Any

import pytest

from uniover_agent.adapters.secure_desktop_worker import DesktopWorker
from uniover_agent.composition import secure_desktop

STARTERS = ("_start_audit", "_watch_sign_in", "_watch_unlock")
THREAD_NAMES = frozenset(
    {"helper-audit", "sign-in-watch", "unlock-watch", "desktop-input", "desktop-capture"}
)
JOIN_SECONDS = 5


class HelperThreads:
    """What was started, and how to end it. Also the check that nothing of it stayed alive."""

    def __init__(self) -> None:
        self._before = set(threading.enumerate())
        self.stops: list[threading.Event] = []
        self.workers: list[DesktopWorker] = []

    def started(self) -> list[threading.Thread]:
        new = set(threading.enumerate()) - self._before
        return [thread for thread in new if thread.name in THREAD_NAMES]

    def end(self) -> list[str]:
        """Ends what was recorded; the names of the helper threads that are still alive."""
        for stop in self.stops:
            stop.set()
        for worker in self.workers:
            worker.close()
        threads = self.started()
        for thread in threads:
            thread.join(JOIN_SECONDS)
        return sorted(thread.name for thread in threads if thread.is_alive())


def _recording(start: Callable[..., Any], threads: HelperThreads) -> Callable[..., Any]:
    def record(*args: Any, **kwargs: Any) -> Any:
        stop = start(*args, **kwargs)
        if stop is not None:
            threads.stops.append(stop)
        return stop

    return record


@pytest.fixture(autouse=True)
def helper_threads(monkeypatch: pytest.MonkeyPatch) -> Iterator[HelperThreads]:
    threads = HelperThreads()
    for name in STARTERS:
        start = getattr(secure_desktop, name, None)
        if start is not None:  # a loop that cannot be ended shows up by its thread name
            monkeypatch.setattr(secure_desktop, name, _recording(start, threads))
    build = DesktopWorker.__init__

    def built(worker: DesktopWorker, *args: Any, **kwargs: Any) -> None:
        build(worker, *args, **kwargs)
        threads.workers.append(worker)

    monkeypatch.setattr(DesktopWorker, "__init__", built)
    yield threads
    alive = threads.end()
    assert not alive, f"the test left helper threads alive: {alive}"
