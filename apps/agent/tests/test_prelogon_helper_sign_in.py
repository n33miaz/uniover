"""The helper when someone signs in (ADR 0046, required test 5)."""

import threading
import time
from types import SimpleNamespace
from typing import Any

from tests.support_prelogon_helper import (
    SCREEN,
    SIGN_IN_SCREEN,
    SOMEONE,
    TYPING,
    Bench,
)
from tests.support_prelogon_helper import bench as bench  # noqa: PLC0414 - fixture
from uniover_agent.composition import secure_desktop
from uniover_agent.core.pc.prelogon import (
    SessionReading,
    SignInScreen,
)
from uniover_agent.core.pc.unlock_gate import (
    UnlockGate,
)

# --- someone signs in (5) ---------------------------------------------------------------------


def test_after_a_sign_in_every_request_is_refused_and_the_connection_closes(bench: Bench) -> None:
    bench.greet()
    bench.prove()
    bench.alone = False
    for message in (TYPING, SCREEN, {"op": "state"}, {"op": "challenge"}):
        assert bench.ask(message) == ({"ok": False, "error": "signed_in"}, False)
    bench.alone = True  # signing out again does not bring the approval back
    assert bench.ask(TYPING)[0]["error"] == "unlock_required"
    assert (bench.grabs, bench.typed) == (0, [])


def test_a_request_already_queued_when_someone_signs_in_is_not_served(bench: Bench) -> None:
    bench.greet()
    bench.prove()
    bench.held = threading.Event()
    replies: list[dict[str, Any]] = []
    grab = threading.Thread(target=lambda: replies.append(bench.ask(SCREEN)[0]))
    grab.start()
    assert bench.started.wait(5)
    # The desktop thread is busy with the capture: this one waits in its queue.
    current = bench.worker.current
    bench.worker.current = lambda: "Winlogon"  # type: ignore[method-assign]
    typing = threading.Thread(target=lambda: replies.append(bench.ask(TYPING)[0]))
    typing.start()
    deadline = time.monotonic() + 5
    while bench.worker._input._jobs.empty() and time.monotonic() < deadline:
        time.sleep(0.001)
    assert not bench.worker._input._jobs.empty()
    bench.alone = False
    bench.held.set()
    grab.join(5)
    typing.join(5)
    bench.worker.current = current  # type: ignore[method-assign]
    assert bench.typed == []
    assert len(replies) == 2
    assert all(reply["ok"] is False for reply in replies)  # nor the image taken meanwhile


def test_a_sign_in_during_the_state_is_told_as_a_sign_in(bench: Bench) -> None:
    bench.greet()
    bench.prove()
    readings = iter([True])  # alone when the request arrives, and no longer right after
    bench.broker.sign_in = SignInScreen(lambda: next(readings, False), list)
    assert bench.ask({"op": "state"}) == ({"ok": False, "error": "signed_in"}, False)
    assert not bench.gate.open(bench.broker.connection)


def test_the_helper_leaves_when_someone_signs_in_or_the_reading_fails() -> None:
    for answer in ([SOMEONE], None, OSError(5, "denied")):
        readings: list[Any] = [[SIGN_IN_SCREEN], answer]

        def read(answers: list[Any] = readings) -> list[SessionReading] | None:
            value = answers.pop(0) if len(answers) > 1 else answers[0]
            if isinstance(value, Exception):
                raise value
            return value  # type: ignore[no-any-return]

        gate = UnlockGate(lambda _proof: 1.0, lambda: 0.0)
        gate.arm()
        connection = object()
        assert gate.authorize(b"proof", connection)
        left = threading.Event()
        alone = secure_desktop._alone(SimpleNamespace(read_sessions=read))
        screen = SignInScreen(alone, list)
        secure_desktop._watch_sign_in(screen, gate, left.set, pause=0.001)
        assert left.wait(5)
        assert not gate.open(connection)


def test_ending_the_sign_in_watch_neither_closes_the_lock_nor_leaves() -> None:
    gate = UnlockGate(lambda _proof: 1.0, lambda: 0.0)
    gate.arm()
    connection = object()
    assert gate.authorize(b"proof", connection)
    left = threading.Event()
    before = set(threading.enumerate())
    screen = SignInScreen(lambda: True, list)
    stop = secure_desktop._watch_sign_in(screen, gate, left.set, pause=60)
    (watch,) = set(threading.enumerate()) - before
    assert stop is not None
    stop.set()
    watch.join(5)
    assert not watch.is_alive()
    assert gate.open(connection)
    assert not left.is_set()
