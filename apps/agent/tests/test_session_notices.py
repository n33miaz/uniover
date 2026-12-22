"""Windows session notices for the unlock watch: a dedicated thread with a message-only window,
fail-closed on every error, and the real Win32 path on Windows."""

import sys
import threading
import time
from collections.abc import Callable, Iterator

import pytest

from uniover_agent.adapters.session_notices_windows import (
    WM_WTSSESSION_CHANGE,
    WtsSessionNotices,
)
from uniover_agent.core.pc.secure_desktop import SECURE_DESKTOPS
from uniover_agent.core.pc.unlock_gate import WTS_SESSION_LOCK, DesktopWatch, UnlockGate

WTS_SESSION_UNLOCK = 0x8
WINDOW = 0x1234


class FakeApi:
    def __init__(
        self,
        *,
        opens: bool = True,
        registers: bool = True,
        pump_ok: bool = True,
        register_wait: float = 0.0,
    ) -> None:
        self.opens = opens
        self.registers = registers
        self.pump_ok = pump_ok
        self.register_wait = register_wait
        self.on_message: Callable[[int, int], None] | None = None
        self.woken = threading.Event()
        self.pumping = threading.Event()
        self.calls: list[str] = []
        self.threads: set[int] = set()

    def _mark(self, name: str) -> None:
        self.calls.append(name)
        self.threads.add(threading.get_ident())

    def open(self, on_message: Callable[[int, int], None]) -> int | None:
        self._mark("open")
        self.on_message = on_message
        return WINDOW if self.opens else None

    def register(self, window: int) -> bool:
        self._mark("register")
        time.sleep(self.register_wait)
        return self.registers

    def pump(self, window: int) -> bool:
        self._mark("pump")
        self.pumping.set()
        if not self.pump_ok:
            return False
        self.woken.wait(10.0)
        return True

    def wake(self, window: int) -> None:
        self.calls.append("wake")
        self.woken.set()

    def unregister(self, window: int) -> None:
        self._mark("unregister")

    def close(self, window: int) -> None:
        self._mark("close")

    def send(self, message: int, code: int) -> None:
        assert self.on_message is not None
        self.on_message(message, code)


_STARTED: list[WtsSessionNotices] = []


@pytest.fixture(autouse=True)
def _stop_all() -> Iterator[None]:
    yield
    while _STARTED:
        _STARTED.pop().stop()


def _notices(api: object, **kwargs: float) -> WtsSessionNotices:
    notices = WtsSessionNotices(api, **kwargs)  # type: ignore[arg-type]
    _STARTED.append(notices)
    return notices


def _wait(condition: Callable[[], bool], seconds: float = 5.0) -> bool:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if condition():
            return True
        time.sleep(0.005)
    return condition()


def test_start_registers_on_its_own_thread_and_forwards_session_codes() -> None:
    api = FakeApi()
    seen: list[int] = []
    notices = _notices(api)
    assert notices.start(seen.append)
    assert notices.alive()
    assert api.calls[:2] == ["open", "register"]
    assert threading.get_ident() not in api.threads
    api.send(WM_WTSSESSION_CHANGE, WTS_SESSION_UNLOCK)
    api.send(0x0010, 99)  # another message: ignored
    assert seen == [WTS_SESSION_UNLOCK]


def test_stop_ends_the_loop_and_unregisters_on_the_window_thread() -> None:
    api = FakeApi()
    notices = _notices(api)
    assert notices.start(lambda code: None)
    notices.stop()
    assert not notices.alive()
    assert api.calls[-2:] == ["unregister", "close"]
    assert len(api.threads) == 1


@pytest.mark.parametrize(
    "api",
    [FakeApi(opens=False), FakeApi(registers=False)],
    ids=["window", "registration"],
)
def test_a_failed_start_reports_false_and_never_comes_alive(api: FakeApi) -> None:
    notices = _notices(api)
    assert not notices.start(lambda code: None)
    assert not notices.alive()
    assert "pump" not in api.calls


def test_a_slow_registration_is_a_failed_start() -> None:
    api = FakeApi(register_wait=0.3)
    notices = _notices(api, start_seconds=0.05)
    assert not notices.start(lambda code: None)
    assert _wait(lambda: "close" in api.calls)
    assert not notices.alive()
    assert "pump" not in api.calls


def test_a_loop_error_leaves_the_notices_dead() -> None:
    api = FakeApi(pump_ok=False)
    notices = _notices(api)
    notices.start(lambda code: None)
    assert _wait(lambda: "close" in api.calls)
    assert not notices.alive()


def test_a_failing_handler_leaves_the_notices_dead_and_ends_the_loop() -> None:
    api = FakeApi()
    notices = _notices(api)

    def broken(code: int) -> None:
        raise RuntimeError(code)

    assert notices.start(broken)
    api.send(WM_WTSSESSION_CHANGE, WTS_SESSION_UNLOCK)
    assert not notices.alive()
    assert _wait(lambda: "close" in api.calls)


def test_notices_start_only_once() -> None:
    api = FakeApi()
    notices = _notices(api)
    assert notices.start(lambda code: None)
    assert not notices.start(lambda code: None)
    assert api.calls.count("open") == 1


def test_stop_before_start_is_harmless() -> None:
    notices = _notices(FakeApi())
    notices.stop()
    assert not notices.alive()
    assert not notices.start(lambda code: None)


def test_watch_with_real_thread_revokes_on_unlock_and_disarms_on_loop_error() -> None:
    api = FakeApi()
    now = [0.0]
    gate = UnlockGate(lambda proof: 60.0 if proof == b"p" else None, lambda: now[0])
    watch = DesktopWatch(gate, lambda: "Winlogon", SECURE_DESKTOPS, _notices(api), seconds=0.01)
    stop = threading.Event()
    thread = threading.Thread(target=watch.run, args=(stop,), daemon=True)
    thread.start()
    try:
        assert _wait(lambda: gate.armed)
        holder = object()
        assert gate.authorize(b"p", holder)
        api.send(WM_WTSSESSION_CHANGE, WTS_SESSION_LOCK)
        assert gate.open(holder)
        api.send(WM_WTSSESSION_CHANGE, WTS_SESSION_UNLOCK)
        assert not gate.open(holder)
        api.woken.set()  # the loop ends on its own: the watch must stop and disarm
        thread.join(5.0)
        assert not thread.is_alive()
        assert not gate.armed
    finally:
        stop.set()
        thread.join(5.0)


windows_only = pytest.mark.skipif(sys.platform != "win32", reason="Win32 only")


@windows_only
def test_real_message_only_window_delivers_session_codes_and_stops() -> None:
    from uniover_agent.adapters import session_notices_windows as win  # noqa: PLC0415

    seen: list[int] = []
    notices = _notices(win.Win32NoticeApi())
    assert notices.start(seen.append)
    window = notices.window
    assert window is not None
    assert not win.window_visible(window)
    assert win.post(window, WM_WTSSESSION_CHANGE, WTS_SESSION_UNLOCK)
    assert _wait(lambda: seen == [WTS_SESSION_UNLOCK])
    notices.stop()
    assert not notices.alive()
    assert not win.window_exists(window)
