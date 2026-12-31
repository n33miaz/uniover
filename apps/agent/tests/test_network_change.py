import ctypes
import logging
import sys
import threading
from collections.abc import Callable
from unittest.mock import MagicMock

import pytest

from uniover_agent.adapters import network_change
from uniover_agent.adapters.network_change import (
    CHANGED,
    FAILED,
    STOPPED,
    WindowsNetworkChangeWatcher,
)


def test_observer_is_silent_when_windows_api_is_unavailable(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    class Unavailable:
        def __init__(self, on_change: Callable[[], None]) -> None:
            raise OSError("indisponível")

    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(network_change, "WindowsNetworkChangeWatcher", Unavailable)

    with caplog.at_level(logging.INFO):
        assert network_change.network_change_watcher(lambda: None) is None

    assert caplog.records == []


def test_observer_is_disabled_outside_windows(monkeypatch: pytest.MonkeyPatch) -> None:
    class MustNotStart:
        def __init__(self, on_change: Callable[[], None]) -> None:
            raise AssertionError("não deve carregar a API do Windows")

    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(network_change, "WindowsNetworkChangeWatcher", MustNotStart)

    assert network_change.network_change_watcher(lambda: None) is None


class FakeApi:
    """O Windows de mentira: cada espera devolve o próximo resultado do roteiro; sem roteiro, a
    espera só acaba quando o evento de parada é sinalizado."""

    def __init__(self, script: list[str] | None = None, raises: bool = False) -> None:
        self._script = list(script or [])
        self._raises = raises
        self._next = 100
        self.open: set[int] = set()
        self.closed: list[int] = []
        self.stop_signaled = threading.Event()
        self.waiting = threading.Event()
        self.fail_create = False

    def create_event(self) -> int | None:
        if self.fail_create:
            return None
        self._next += 1
        self.open.add(self._next)
        return self._next

    def set_event(self, handle: int) -> None:
        assert handle in self.open, "sinalizou um handle já fechado"
        self.stop_signaled.set()

    def close_handle(self, handle: int) -> None:
        assert handle in self.open, "fechou um handle duas vezes"
        self.open.discard(handle)
        self.closed.append(handle)

    def wait_for_change(self, changed_handle: int, stop_handle: int) -> str:
        if self._raises:
            raise OSError("WinAPI recusou")
        if self._script:
            return self._script.pop(0)
        self.waiting.set()
        self.stop_signaled.wait(timeout=5)
        return STOPPED


def test_a_change_from_the_watch_thread_reaches_the_callback_and_stop_closes_every_handle() -> None:
    api = FakeApi([CHANGED])
    calls: list[int] = []
    got = threading.Event()

    def on_change() -> None:
        calls.append(threading.get_ident())
        got.set()

    watcher = WindowsNetworkChangeWatcher(on_change, api)
    watcher.start()
    assert got.wait(timeout=5)
    assert api.waiting.wait(timeout=5)
    watcher.stop()
    watcher.stop()  # idempotente

    assert calls and calls[0] != threading.get_ident()
    assert api.open == set()
    assert len(api.closed) == len(set(api.closed))
    assert watcher._thread is not None and not watcher._thread.is_alive()


def test_a_winapi_failure_releases_the_stop_handle_without_waiting_for_stop() -> None:
    api = FakeApi([FAILED])
    calls: list[int] = []
    watcher = WindowsNetworkChangeWatcher(lambda: calls.append(1), api)
    watcher.start()
    assert watcher._thread is not None
    watcher._thread.join(timeout=5)

    assert not watcher._thread.is_alive()
    assert api.open == set()
    assert calls == []
    watcher.stop()  # depois da falha, parar não sinaliza handle fechado
    assert api.open == set()


def test_an_exception_in_the_wait_releases_the_stop_handle() -> None:
    api = FakeApi(raises=True)
    watcher = WindowsNetworkChangeWatcher(lambda: None, api)
    watcher.start()
    assert watcher._thread is not None
    watcher._thread.join(timeout=5)

    assert api.open == set()
    watcher.stop()


def test_without_a_stop_event_there_is_no_thread_and_stop_is_harmless() -> None:
    api = FakeApi()
    api.fail_create = True
    watcher = WindowsNetworkChangeWatcher(lambda: None, api)
    watcher.start()

    assert watcher._thread is None
    watcher.stop()
    assert api.open == set()


def _join(watcher: WindowsNetworkChangeWatcher) -> None:
    assert watcher._thread is not None
    watcher._thread.join(timeout=5)
    assert not watcher._thread.is_alive()


def test_a_burst_of_rapid_changes_calls_back_once_per_change_and_leaks_no_handle() -> None:
    api = FakeApi([CHANGED] * 25)
    calls: list[int] = []
    watcher = WindowsNetworkChangeWatcher(lambda: calls.append(1), api)
    watcher.start()
    assert api.waiting.wait(timeout=5)
    watcher.stop()

    assert len(calls) == 25
    assert api.open == set()
    assert len(api.closed) == len(set(api.closed))


def test_with_no_changes_the_callback_never_runs_and_stop_still_releases_everything() -> None:
    api = FakeApi([])
    calls: list[int] = []
    watcher = WindowsNetworkChangeWatcher(lambda: calls.append(1), api)
    watcher.start()
    assert api.waiting.wait(timeout=5)
    watcher.stop()

    assert calls == []
    assert api.open == set()


def test_a_change_that_arrives_after_stop_was_requested_is_not_delivered() -> None:
    holder: list[WindowsNetworkChangeWatcher] = []

    class StopsDuringWait(FakeApi):
        def wait_for_change(self, changed_handle: int, stop_handle: int) -> str:
            holder[0]._stopped.set()
            return CHANGED

    api = StopsDuringWait()
    calls: list[int] = []
    watcher = WindowsNetworkChangeWatcher(lambda: calls.append(1), api)
    holder.append(watcher)
    watcher.start()
    _join(watcher)

    assert calls == []
    assert api.open == set()
    watcher.stop()


def test_stop_before_start_makes_the_thread_exit_at_once_and_release_the_handle() -> None:
    api = FakeApi()
    calls: list[int] = []
    watcher = WindowsNetworkChangeWatcher(lambda: calls.append(1), api)
    watcher.stop()
    watcher.start()
    _join(watcher)

    assert calls == []
    assert api.open == set()
    assert not api.waiting.is_set()
    watcher.stop()
    assert api.open == set()


def test_losing_the_event_source_mid_run_ends_the_watch_and_keeps_earlier_callbacks() -> None:
    class RunsOutOfEvents(FakeApi):
        def create_event(self) -> int | None:
            # 1st call is the stop event; the watch loop then gets two more before "removal".
            if self._next >= 103:
                return None
            return super().create_event()

    api = RunsOutOfEvents([CHANGED, CHANGED])
    calls: list[int] = []
    watcher = WindowsNetworkChangeWatcher(lambda: calls.append(1), api)
    watcher.start()
    _join(watcher)

    assert len(calls) == 2
    assert api.open == set()
    watcher.stop()
    assert api.open == set()


def test_a_failure_after_several_changes_stops_the_watch_without_extra_callbacks() -> None:
    api = FakeApi([CHANGED, CHANGED, FAILED, CHANGED])
    calls: list[int] = []
    watcher = WindowsNetworkChangeWatcher(lambda: calls.append(1), api)
    watcher.start()
    _join(watcher)

    assert len(calls) == 2
    assert api.open == set()


def test_an_unexpected_wait_outcome_ends_the_watch_like_a_failure() -> None:
    api = FakeApi(["unknown", CHANGED])
    calls: list[int] = []
    watcher = WindowsNetworkChangeWatcher(lambda: calls.append(1), api)
    watcher.start()
    _join(watcher)

    assert calls == []
    assert api.open == set()


def test_a_change_event_is_closed_per_round_even_when_the_wait_raises() -> None:
    api = FakeApi(raises=True)
    watcher = WindowsNetworkChangeWatcher(lambda: None, api)
    watcher.start()
    _join(watcher)

    assert api.open == set()
    assert len(api.closed) == 2  # the per-wait event and the stop event


def test_stop_from_several_threads_closes_each_handle_once() -> None:
    api = FakeApi()
    watcher = WindowsNetworkChangeWatcher(lambda: None, api)
    watcher.start()
    assert api.waiting.wait(timeout=5)
    stoppers = [threading.Thread(target=watcher.stop) for _ in range(4)]
    for stopper in stoppers:
        stopper.start()
    for stopper in stoppers:
        stopper.join(timeout=5)

    assert api.open == set()
    assert len(api.closed) == len(set(api.closed))


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (None, None),
        (0, None),
        (7, 7),
        (ctypes.c_void_p(9), 9),
        (ctypes.c_void_p(None), None),
        ("12", None),
    ],
)
def test_handle_value_normalizes_every_shape_ctypes_can_return(
    value: object, expected: int | None
) -> None:
    assert network_change._handle_value(value) == expected


def test_a_failed_wait_cancels_the_pending_notification(monkeypatch: pytest.MonkeyPatch) -> None:
    kernel32, iphlpapi = MagicMock(), MagicMock()
    libraries = {"kernel32": kernel32, "iphlpapi": iphlpapi}
    monkeypatch.setattr(ctypes, "WinDLL", lambda name, **_: libraries[name], raising=False)
    iphlpapi.NotifyAddrChange.return_value = 997  # ERROR_IO_PENDING
    kernel32.WaitForMultipleObjects.return_value = 0xFFFFFFFF  # WAIT_FAILED

    outcome = network_change.CtypesWindowsApi().wait_for_change(11, 22)

    assert outcome == FAILED
    iphlpapi.CancelIPChangeNotify.assert_called_once()
    pending = iphlpapi.NotifyAddrChange.call_args.args[1]._obj
    assert iphlpapi.CancelIPChangeNotify.call_args.args[0]._obj is pending
    assert pending.hEvent == 11
    assert list(kernel32.WaitForMultipleObjects.call_args.args[1]) == [11, 22]
