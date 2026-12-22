"""Unlock gate checked on the input-desktop thread: a revoke that lands while a request waits in
the lane queue stops that request before it touches the desktop."""

import threading
import time
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pytest

from tests.test_unlock_gate import PROOF, Clock, FakeDesktop, _capture, _gate, _input, _session
from uniover_agent.adapters import secure_desktop_windows as win
from uniover_agent.core.pc.secure_desktop import ERROR_UNLOCK_REQUIRED, CaptureRequest, InputEvent
from uniover_agent.core.pc.unlock_gate import MAX_HOLDERS


def test_the_default_cap_is_the_number_of_connections_the_helper_serves() -> None:
    assert MAX_HOLDERS == win.PIPE_INSTANCES


class Tracker:
    def follow(self) -> str:
        return "Winlogon"

    def release(self) -> None:
        return None


def _wait(condition: Callable[[], bool]) -> None:
    deadline = time.monotonic() + 5
    while not condition():
        assert time.monotonic() < deadline, "timed out"
        time.sleep(0.005)


def _real_worker() -> tuple[Any, list[str]]:
    touched: list[str] = []

    def send(events: Sequence[InputEvent]) -> int:
        touched.append("send")
        return len(events)

    def grab(_request: CaptureRequest) -> tuple[int, int, bytes]:
        touched.append("grab")
        return 2, 2, b"\x01" * 12

    # Two lanes, as `run_helper` builds it.
    worker = win.DesktopWorker(
        Tracker(),  # type: ignore[arg-type]
        send,
        grab,
        capture_tracker=Tracker(),  # type: ignore[arg-type]
    )
    return worker, touched


@pytest.mark.parametrize("operation", ["input", "capture"])
def test_a_revoke_while_queued_on_the_desktop_thread_stops_the_request(operation: str) -> None:
    clock = Clock()
    gate = _gate(clock)
    worker, touched = _real_worker()
    session = _session(clock, gate, FakeDesktop())
    session.desktop.send = worker.send  # type: ignore[method-assign]
    session.desktop.grab = worker.grab  # type: ignore[method-assign]
    assert gate.authorize(PROOF, session.connection)
    busy, release = threading.Event(), threading.Event()

    def hold() -> None:
        busy.set()
        release.wait(5)

    assert worker._capture is not worker._input
    lane = worker._input if operation == "input" else worker._capture
    act = _input if operation == "input" else _capture
    with ThreadPoolExecutor(2) as pool:
        holder = pool.submit(lane.call, hold)
        _wait(busy.is_set)
        pending = pool.submit(act, session)
        _wait(lambda: lane._jobs.qsize() == 1)
        gate.revoke()  # the session unlocked while the request waited
        release.set()
        holder.result(5)
        reply, body, keep = pending.result(5)
    worker.close()
    assert touched == []
    assert reply == {"ok": False, "error": ERROR_UNLOCK_REQUIRED}
    assert body == b""
    assert keep


def test_an_open_gate_still_acts_through_the_desktop_thread() -> None:
    clock = Clock()
    gate = _gate(clock)
    worker, touched = _real_worker()
    session = _session(clock, gate, FakeDesktop())
    session.desktop.send = worker.send  # type: ignore[method-assign]
    session.desktop.grab = worker.grab  # type: ignore[method-assign]
    assert gate.authorize(PROOF, session.connection)
    try:
        assert _input(session)[0] == {"ok": True, "sent": 1}
        assert _capture(session)[0] == {"ok": True, "w": 2, "h": 2}
    finally:
        worker.close()
    assert touched == ["send", "grab"]
    assert session.audit.input_batches == session.audit.captures == 1


def test_without_a_gate_the_desktop_thread_acts_as_before() -> None:
    clock = Clock()
    worker, touched = _real_worker()
    session = _session(clock, None, FakeDesktop())
    session.desktop.send = worker.send  # type: ignore[method-assign]
    try:
        assert _input(session)[0] == {"ok": True, "sent": 1}
    finally:
        worker.close()
    assert touched == ["send"]
