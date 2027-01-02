"""Secure desktop concurrency and connection behavior tests."""

from typing import Any

import pytest

from tests.secure_desktop_test_helpers import (
    SECRET,
    FakeDesktop,
    GateDesktop,
    LoopChannel,
    QueueChannel,
    UnreadableDesktop,
    _session,
)
from uniover_agent.adapters import secure_desktop_client as bridge
from uniover_agent.adapters import secure_desktop_windows as win
from uniover_agent.adapters.pc_screen_probes import STATE_LOCKED, STATE_OK, secure_state
from uniover_agent.composition.secure_desktop import _serve
from uniover_agent.core.pc.secure_desktop import (
    AuditCounters,
    BrokerSession,
    CaptureRequest,
    InputEvent,
    RateLimiter,
)


def test_helper_answers_input_while_another_connection_captures() -> None:
    import threading  # noqa: PLC0415

    from uniover_agent.core.pc.secure_desktop import encode_message, hello_message  # noqa: PLC0415

    desktop = GateDesktop()
    shared = threading.Lock()
    channels = [QueueChannel(), QueueChannel()]
    for channel in channels:
        slots = threading.BoundedSemaphore(1)
        slots.acquire()
        session = _session(desktop)
        threading.Thread(target=_serve, args=(channel, session, shared, slots), daemon=True).start()
        channel.inbound.put(encode_message(hello_message(SECRET)))
        assert channel.outbound.get(timeout=5)
    capture, keys = channels
    capture.inbound.put(encode_message({"op": "capture", "bbox": [0, 0, 2, 2]}))
    assert desktop.grabbing.wait(5)
    try:
        keys.inbound.put(
            encode_message({"op": "input", "events": [["keyboard", 0, 0, 0, 0, 65, 0]]})
        )
        reply = keys.outbound.get(timeout=2)
    finally:
        desktop.gate.set()
        for channel in channels:
            channel.inbound.put(b"")
    assert b'"ok":true' in reply
    assert desktop.sent == [InputEvent("keyboard", 0, vk=65)]


def test_desktop_worker_sends_while_a_grab_is_in_flight() -> None:
    import threading  # noqa: PLC0415

    class Tracker:
        def follow(self) -> str:
            return "Winlogon"

        def release(self) -> None:
            return None

    grabbing, gate = threading.Event(), threading.Event()

    def grab(_request: CaptureRequest) -> tuple[int, int, bytes]:
        grabbing.set()
        assert gate.wait(5)
        return 1, 1, b"\0\0\0"

    worker = win.DesktopWorker(
        Tracker(),  # type: ignore[arg-type]
        len,
        grab,
        capture_tracker=Tracker(),  # type: ignore[arg-type]
    )
    grabbed: list[object] = []

    def run_grab() -> None:
        try:
            grabbed.append(worker.grab(CaptureRequest(0, 0, 1, 1)))
        except Exception as exc:  # checked below, on the test thread
            grabbed.append(exc)

    grabber = threading.Thread(target=run_grab)
    grabber.start()
    try:
        assert grabbing.wait(5)
        sent: list[int] = []
        sender = threading.Thread(
            target=lambda: sent.append(worker.send([InputEvent("keyboard", 0, vk=65)]))
        )
        sender.start()
        sender.join(2)
        assert sent == [1]
    finally:
        gate.set()
        grabber.join(5)
        worker.close()
    assert not grabber.is_alive()
    assert grabbed == [(1, 1, b"\0\0\0")]


def test_state_tolerates_transient_refusals_for_a_time_window_not_a_count() -> None:
    # Polls come every 0.25 s: a 1 s desktop switch is 4+ refusals and must not read as "no helper".
    now = [0.0]
    session = BrokerSession(
        SECRET,
        FakeDesktop(),
        AuditCounters(),
        RateLimiter(1e6, 1e6, lambda: 0.0),
        RateLimiter(1e6, 1e6, lambda: 0.0),
        RateLimiter(1.0, 0.0, lambda: 0.0),
    )
    client = bridge.BrokerClient(
        lambda: (LoopChannel(session), SECRET),
        state_cache_seconds=0,
        monotonic=lambda: now[0],
    )
    seen = []
    for _ in range(6):
        seen.append(client.desktop())
        now[0] += 0.25
    assert seen == [bridge.UNSETTLED_DESKTOP] * 6
    for _ in range(3):
        last = client.desktop()
        now[0] += 0.25
    assert last is None


def test_a_transient_refusal_starting_a_second_lock_does_not_close_the_screen() -> None:
    # Nobody asks the helper while the PC is unlocked, so no good answer ends the first streak.
    now = [100.0]
    client = bridge.BrokerClient(
        lambda: (LoopChannel(_session(UnreadableDesktop(100))), SECRET),
        monotonic=lambda: now[0],
    )
    assert secure_state(lambda: client) == STATE_OK
    now[0] += 60.0
    second_lock = []
    for _ in range(12):
        second_lock.append(secure_state(lambda: client))
        now[0] += 0.25
    assert second_lock[:8] == [STATE_OK] * 8
    assert second_lock[8:] == [STATE_LOCKED] * 4


def test_state_and_input_do_not_wait_for_a_capture_in_flight() -> None:
    import threading  # noqa: PLC0415

    desktop = GateDesktop()
    client = bridge.BrokerClient(lambda: (LoopChannel(_session(desktop)), SECRET))
    shots: list[object] = []
    answers: list[object] = []

    def ask() -> None:
        answers.append(client.desktop())
        answers.append(client.send([InputEvent("keyboard", 0, vk=65)]))

    grabber = threading.Thread(
        target=lambda: shots.append(client.capture((0, 0, 1, 1))), daemon=True
    )
    asker = threading.Thread(target=ask, daemon=True)
    grabber.start()
    try:
        assert desktop.grabbing.wait(5)
        asker.start()
        asker.join(2)
        during = list(answers)
    finally:
        desktop.gate.set()
        grabber.join(5)
    assert during == ["winlogon", 1]
    assert shots == [(1, 1, b"\x80" * 3)]


def test_a_lost_capture_connection_keeps_the_state_connection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    channels: list[LoopChannel] = []

    def opener() -> tuple[Any, bytes]:
        channels.append(LoopChannel(_session(FakeDesktop())))
        return channels[-1], SECRET

    client = bridge.BrokerClient(opener, state_cache_seconds=0)
    assert client.desktop() == "winlogon"
    assert client.capture((0, 0, 1, 1)) is not None
    assert len(channels) == 2

    def broken(_data: bytes) -> None:
        raise OSError

    monkeypatch.setattr(channels[1], "write", broken)
    assert client.capture((0, 0, 1, 1)) is None
    assert channels[1].closed
    assert client.desktop() == "winlogon"
    assert not channels[0].closed


def test_a_quiet_connection_is_renewed_before_the_helper_closes_it() -> None:
    from uniover_agent.composition.secure_desktop import IDLE_SECONDS  # noqa: PLC0415
    from uniover_agent.core.pc.unlock_gate import (  # noqa: PLC0415
        MAX_PROOF_SECONDS,
        Challenges,
    )

    # A live approval or code never falls with an idle connection, and the client acts first.
    longest = max(MAX_PROOF_SECONDS, Challenges(lambda: 0.0).seconds)
    assert longest < bridge.RENEW_SECONDS < IDLE_SECONDS

    now = [0.0]
    desktop = FakeDesktop()
    opened: list[LoopChannel] = []

    def opener() -> tuple[LoopChannel, bytes]:
        opened.append(LoopChannel(_session(desktop)))
        return opened[-1], SECRET

    client = bridge.BrokerClient(opener, monotonic=lambda: now[0])
    event = InputEvent("keyboard", 0)
    assert client.send([event]) == 1
    now[0] += bridge.RENEW_SECONDS - 1
    assert client.send([event]) == 1
    assert len(opened) == 1
    now[0] += bridge.RENEW_SECONDS
    assert client.send([event]) == 1  # nothing is lost: a new connection, before writing
    assert [channel.closed for channel in opened] == [True, False]
    assert len(desktop.sent) == 3
