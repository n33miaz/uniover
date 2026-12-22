"""Unlock gate lifecycle: no authorization before a running watch, and the Windows session notice
revokes an unlock that the desktop poll cannot see."""

import threading
import time
from collections.abc import Callable, Iterator

import pytest

from tests.test_unlock_gate import PROOF, Clock, FakeDesktop, _input, _session
from uniover_agent.core.pc.secure_desktop import ERROR_UNLOCK_REQUIRED, SECURE_DESKTOPS
from uniover_agent.core.pc.unlock_gate import (
    MAX_PROOF_SECONDS,
    Challenges,
    DesktopWatch,
    UnlockGate,
)

WTS_SESSION_LOCK = 0x7
WTS_SESSION_UNLOCK = 0x8
WTS_SESSION_LOGOFF = 0x6


class FakeNotices:
    def __init__(self, *, starts: bool = True) -> None:
        self.starts = starts
        self.living = True
        self.changed: Callable[[int], None] | None = None
        self.stopped = False

    def start(self, changed: Callable[[int], None]) -> bool:
        self.changed = changed
        return self.starts

    def alive(self) -> bool:
        return self.living

    def stop(self) -> None:
        self.stopped = True

    def send(self, event: int) -> None:
        assert self.changed is not None
        self.changed(event)


def _unarmed(clock: Clock) -> UnlockGate:
    return UnlockGate(lambda proof: 60.0 if proof == PROOF else None, clock)


def _watch(gate: UnlockGate, desktop: FakeDesktop, notices: FakeNotices) -> DesktopWatch:
    return DesktopWatch(gate, desktop.current, SECURE_DESKTOPS, notices, seconds=0.0)


_RUNNING: list[tuple[threading.Event, threading.Thread]] = []


@pytest.fixture(autouse=True)
def _stop_watches() -> Iterator[None]:
    yield
    while _RUNNING:
        stop, thread = _RUNNING.pop()
        stop.set()
        thread.join(5.0)


def _run(watch: DesktopWatch) -> tuple[threading.Event, threading.Thread]:
    stop = threading.Event()
    thread = threading.Thread(target=watch.run, args=(stop,), daemon=True)
    _RUNNING.append((stop, thread))
    thread.start()
    deadline = time.monotonic() + 5.0
    while not watch.gate.armed and thread.is_alive() and time.monotonic() < deadline:
        time.sleep(0.001)
    return stop, thread


def _finish(stop: threading.Event, thread: threading.Thread) -> None:
    stop.set()
    thread.join(5.0)
    assert not thread.is_alive()


def test_authorize_is_refused_until_a_watch_is_running() -> None:
    gate = _unarmed(Clock())
    assert not gate.armed
    assert not gate.authorize(PROOF, object())


def test_running_watch_arms_the_gate_and_stopping_disarms_it() -> None:
    gate = _unarmed(Clock())
    notices = FakeNotices()
    holder = object()
    stop, thread = _run(_watch(gate, FakeDesktop(), notices))
    assert gate.armed
    assert gate.authorize(PROOF, holder)
    _finish(stop, thread)
    assert not gate.armed
    assert not gate.open(holder)
    assert notices.stopped


def test_watch_without_session_notices_never_arms() -> None:
    gate = _unarmed(Clock())
    notices = FakeNotices(starts=False)
    stop = threading.Event()
    thread = threading.Thread(target=_watch(gate, FakeDesktop(), notices).run, args=(stop,))
    _RUNNING.append((stop, thread))
    thread.start()
    thread.join(1.0)
    ended = not thread.is_alive()
    stopped_armed = gate.armed
    _finish(stop, thread)
    assert ended  # returns at once instead of watching without notices
    assert not stopped_armed
    assert not gate.authorize(PROOF, object())


def test_dead_session_notices_disarm_the_gate() -> None:
    gate = _unarmed(Clock())
    notices = FakeNotices()
    holder = object()
    stop, thread = _run(_watch(gate, FakeDesktop(), notices))
    assert gate.authorize(PROOF, holder)
    notices.living = False
    thread.join(5.0)
    assert not thread.is_alive()
    assert not gate.armed
    assert not gate.open(holder)
    stop.set()


def test_unlock_notice_revokes_a_relock_the_poll_never_saw() -> None:
    clock = Clock()
    gate = _unarmed(clock)
    desktop = FakeDesktop()
    notices = FakeNotices()
    session = _session(clock, gate, desktop)
    watch = DesktopWatch(gate, desktop.current, SECURE_DESKTOPS, notices, seconds=3600.0)
    stop, thread = _run(watch)
    assert gate.authorize(PROOF, session.connection)
    assert _input(session)[0]["ok"]
    notices.send(WTS_SESSION_UNLOCK)  # unlocked and relocked between two polls
    notices.send(WTS_SESSION_LOCK)
    assert desktop.name == "Winlogon"
    assert _input(session)[0] == {"ok": False, "error": ERROR_UNLOCK_REQUIRED}
    assert gate.authorize(b"x", session.connection) is False
    _finish(stop, thread)


@pytest.mark.parametrize(
    "event", [WTS_SESSION_LOCK, WTS_SESSION_UNLOCK, WTS_SESSION_LOGOFF, 0x1, 0x2, 0xFF]
)
def test_every_notice_revokes(event: int) -> None:
    gate = _unarmed(Clock())
    notices = FakeNotices()
    holder = object()
    stop, thread = _run(_watch(gate, FakeDesktop(), notices))
    assert gate.authorize(PROOF, holder)
    notices.send(event)
    assert not gate.open(holder)
    _finish(stop, thread)


def test_an_authorization_from_before_the_lock_does_not_reach_the_lock_screen() -> None:
    clock = Clock()
    gate = _unarmed(clock)
    desktop = FakeDesktop()  # Ctrl+Alt+Del or UAC: already the secure desktop
    notices = FakeNotices()
    session = _session(clock, gate, desktop)
    watch = DesktopWatch(gate, desktop.current, SECURE_DESKTOPS, notices, seconds=3600.0)
    stop, thread = _run(watch)
    assert gate.authorize(PROOF, session.connection)
    assert _input(session)[0]["ok"]
    notices.send(WTS_SESSION_LOCK)  # the desktop never went through the user's own
    assert _input(session)[0] == {"ok": False, "error": ERROR_UNLOCK_REQUIRED}
    _finish(stop, thread)


def test_authorization_lifecycle() -> None:
    """Watch up, authorize, act, unlock notice, refused, new proof, act, watch down, refused."""
    clock = Clock()
    proofs = {PROOF, b"segunda"}
    gate = UnlockGate(lambda proof: 60.0 if proof in proofs else None, clock)
    desktop = FakeDesktop()
    notices = FakeNotices()
    session = _session(clock, gate, desktop)
    assert not gate.authorize(PROOF, session.connection)  # no watch yet
    stop, thread = _run(DesktopWatch(gate, desktop.current, SECURE_DESKTOPS, notices, 3600.0))
    assert gate.authorize(PROOF, session.connection)
    assert _input(session)[0]["ok"]
    notices.send(WTS_SESSION_UNLOCK)
    assert _input(session)[0]["error"] == ERROR_UNLOCK_REQUIRED
    assert gate.authorize(b"segunda", session.connection)
    assert _input(session)[0]["ok"]
    _finish(stop, thread)
    assert _input(session)[0]["error"] == ERROR_UNLOCK_REQUIRED
    assert not gate.authorize(PROOF, session.connection)


def test_a_failing_notice_start_still_leaves_the_gate_disarmed() -> None:
    class Broken(FakeNotices):
        def start(self, changed: Callable[[int], None]) -> bool:
            raise OSError("WTSRegisterSessionNotification")

    gate = _unarmed(Clock())
    notices = Broken()
    with pytest.raises(OSError):
        _watch(gate, FakeDesktop(), notices).run(threading.Event())
    assert not gate.armed
    assert notices.stopped


def test_watch_stopping_during_verify_wins() -> None:
    gate: UnlockGate

    def verify(proof: bytes) -> float | None:
        gate.disarm()  # the watch ends while the proof is being checked
        return 60.0

    gate = UnlockGate(verify, Clock())
    gate.arm()
    holder = object()
    assert not gate.authorize(PROOF, holder)
    assert not gate.open(holder)


class _PausedLock:
    """The gate's lock; the stopping thread waits right after it first lets the lock go."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.stopper: threading.Thread | None = None
        self.let_go = threading.Event()
        self.resume = threading.Event()

    def __enter__(self) -> None:
        self.lock.acquire()

    def __exit__(self, *_error: object) -> None:
        self.lock.release()
        if threading.current_thread() is self.stopper and not self.let_go.is_set():
            self.let_go.set()
            self.resume.wait(5.0)


def test_a_proof_check_ending_while_the_watch_stops_is_refused() -> None:
    lock = _PausedLock()
    gate: UnlockGate

    def verify(_proof: bytes) -> float | None:
        lock.stopper = threading.Thread(target=gate.disarm, daemon=True)
        lock.stopper.start()
        assert lock.let_go.wait(5.0)  # disarmed; anything `disarm` does in a second step is pending
        return 60.0

    gate = UnlockGate(verify, Clock())
    gate.arm()
    gate._lock = lock  # type: ignore[assignment]
    holder = object()
    authorized, opened = gate.authorize(PROOF, holder), gate.open(holder)
    lock.resume.set()
    assert lock.stopper is not None
    lock.stopper.join(5.0)
    assert (authorized, opened) == (False, False)
    assert not gate.armed


def test_no_code_is_given_while_nobody_watches_the_session() -> None:
    clock = Clock()
    challenges = Challenges(clock)
    gate = UnlockGate(lambda _proof: None, clock, challenges=challenges)
    assert gate.challenge() is None  # before the first watch
    stop, thread = _run(_watch(gate, FakeDesktop(), FakeNotices()))
    nonce = gate.challenge()
    assert nonce is not None
    _finish(stop, thread)
    assert gate.challenge() is None  # between two watches
    stop, thread = _run(_watch(gate, FakeDesktop(), FakeNotices()))
    assert challenges.spend(nonce) is None
    assert gate.challenge() is not None
    _finish(stop, thread)


def test_a_code_being_drawn_while_the_watch_stops_does_not_outlive_it() -> None:
    gate: UnlockGate
    stoppers: list[threading.Thread] = []

    def draw(size: int) -> bytes:
        stoppers.append(threading.Thread(target=gate.disarm, daemon=True))
        stoppers[0].start()
        stoppers[0].join(0.2)  # ends here unless the code is drawn under the gate's lock
        return b"\x07" * size

    clock = Clock()
    challenges = Challenges(clock, random=draw)
    gate = UnlockGate(lambda _proof: None, clock, challenges=challenges)
    gate.arm()
    nonce = gate.challenge()
    stoppers[0].join(5.0)
    assert not gate.armed
    gate.arm()  # the watch is back
    assert nonce is None or challenges.spend(nonce) is None


def test_the_gate_window_is_the_longest_a_proof_may_sign() -> None:
    assert UnlockGate(lambda _proof: None, Clock()).max_seconds == MAX_PROOF_SECONDS
