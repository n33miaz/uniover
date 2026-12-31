"""Regressions of the agent connection and its startup wiring."""

import asyncio
import logging
import threading
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any
from unittest.mock import Mock

import httpx
import pytest
from websockets.asyncio.server import ServerConnection

from uniover_agent import care_setup
from uniover_agent.adapters import pairing_http, startup_trace, transport_ws
from uniover_agent.adapters.absence_diary import AbsenceDiary
from uniover_agent.adapters.fakes import FakeClock, FakeSecretStore, FakeTransport
from uniover_agent.adapters.loop_watchdog import LoopWatchdog
from uniover_agent.adapters.ssl_contexts import ssl_contexts
from uniover_agent.adapters.system_clock import SystemClock
from uniover_agent.adapters.tray_status import TrayStatus
from uniover_agent.composition import connection as connection_module
from uniover_agent.composition.diagnostics_delivery import DiagnosticsDelivery
from uniover_agent.config import Settings
from uniover_agent.core import ConnectionSupervisor, EnvelopeFactory, EnvelopeGate
from uniover_agent.core.diagnostics import DiagnosticsRecorder, DiagnosticsShipper
from uniover_agent.core.self_care import Check, CheckResult, SelfCare
from uniover_agent.ports import TransportError
from uniover_agent.ports.diagnostics import DiagnosticEvent

from .support import AGENT_ID, TOKEN, FakeApi
from .test_diagnostics import make_event


class QueuedStore:
    """A store whose appended events only become available once the queued writes are awaited."""

    def __init__(self) -> None:
        self.writing = [make_event()]
        self.written: list[DiagnosticEvent] = []

    async def flush_appends(self) -> None:
        self.written, self.writing = self.written + self.writing, []

    def append(self, event: DiagnosticEvent) -> None:
        self.writing.append(event)

    def take(self, limit: int) -> list[DiagnosticEvent]:
        taken, self.written = self.written[:limit], self.written[limit:]
        return taken

    def confirm(self, events: list[DiagnosticEvent]) -> None: ...

    def put_back(self, events: list[DiagnosticEvent]) -> None: ...


async def test_shipping_waits_for_the_diagnostics_still_being_written() -> None:
    """PR #399: appends left the event loop, so a flush has to wait for them before taking."""
    store, clock, transport = QueuedStore(), FakeClock(), FakeTransport()
    envelopes = EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock)
    shipper = DiagnosticsShipper(
        store, DiagnosticsRecorder(store, clock), transport, envelopes, clock
    )

    assert await shipper.flush() == 1
    assert len(transport.sent) == 1


async def test_every_connection_to_the_api_reuses_the_tls_context(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """PR #399: building a TLS context on the loop at every reconnection stalled the agent."""
    used: list[Any] = []

    async def refused_socket(url: str, **options: Any) -> None:
        used.append(options.get("ssl"))
        raise OSError("offline")

    def refused_client(**options: Any) -> None:
        used.append(options.get("verify"))
        raise httpx.ConnectError("offline")

    monkeypatch.setattr(transport_ws, "connect", refused_socket)
    monkeypatch.setattr(httpx, "AsyncClient", refused_client)

    channel = transport_ws.WebSocketTransport(
        "wss://api.invalid/ws", lambda: TOKEN, user_agent="test"
    )
    with pytest.raises(TransportError):
        await channel.connect()
    assert await pairing_http.probe_api("https://api.invalid") is False
    assert await pairing_http.fetch_api_features("https://api.invalid") is None

    shared = await ssl_contexts.verified()
    assert len(used) == 3
    assert all(context is shared for context in used)


async def test_a_self_care_check_that_never_answers_does_not_hold_the_others() -> None:
    """PR #377: a step without a deadline could stop the agent until someone restarted it."""

    async def never() -> CheckResult:
        await asyncio.Event().wait()
        raise AssertionError("unreachable")

    async def fine() -> CheckResult:
        return CheckResult(True, "ok")

    store, clock = QueuedStore(), FakeClock()
    care = SelfCare(
        [Check("stuck", never), Check("fine", fine)],
        DiagnosticsRecorder(store, clock),
        clock,
        check_timeout=0,
    )

    outcomes = await asyncio.wait_for(care.run_once(), timeout=5)

    assert [(o.name, o.result.ok) for o in outcomes] == [("stuck", False), ("fine", True)]


def test_recording_a_logged_error_never_writes_on_the_calling_thread(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """PR #377: with a slow or full disk, writing from the loop thread froze the connection."""
    writers: list[threading.Thread] = []

    class Disk(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            writers.append(threading.current_thread())

    monkeypatch.setenv("UNIOVER_HOME", str(tmp_path))
    kit = care_setup.build_diagnostics(FakeClock())
    monkeypatch.setattr(care_setup, "DiagnosticsLogHandler", lambda _recorder: Disk())
    handler = care_setup.attach_log_handler(kit)
    try:
        logging.getLogger("uniover_agent").error("disk write")
    finally:
        logging.getLogger("uniover_agent").removeHandler(handler)
        handler.close()

    assert len(writers) == 1
    assert writers[0] is not threading.current_thread()


async def run_until_revoked(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    kit: care_setup.DiagnosticsKit | None = None,
    on_revoke: Callable[[], None] | None = None,
    before_revoke: Callable[[], Awaitable[None]] | None = None,
) -> None:
    """Runs the composed agent until the API takes the `hello` and revokes the credential.

    `on_revoke` runs just before the fake API closes the connection, marking where the
    shutdown phase starts.
    """

    async def script(connection: ServerConnection) -> None:
        await connection.recv()
        if before_revoke is not None:
            await before_revoke()
        if on_revoke is not None:
            on_revoke()
        await connection.close(4403, "revoked")

    monkeypatch.setenv("UNIOVER_HOME", str(tmp_path))
    store = FakeSecretStore()
    store.set(AGENT_ID, TOKEN)
    async with FakeApi(script) as api:
        settings = Settings(api_url=api.http_url, agent_id=AGENT_ID, allow_insecure=True)
        await asyncio.wait_for(connection_module.run(settings, lambda: store, kit), timeout=15)


async def test_a_connected_agent_no_longer_counts_failures_as_startup_failures(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """PR #367: what drops after the first `hello` is not a failure to start."""
    monkeypatch.setitem(startup_trace._session, "started", False)

    await run_until_revoked(monkeypatch, tmp_path)

    assert startup_trace.session_started()


async def test_the_composed_agent_traces_connections_that_fail_before_the_first_hello(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """PR #367: a PC that never connected left no trace unless the loop reports the failures."""
    build = Mock(wraps=ConnectionSupervisor)
    monkeypatch.setattr(connection_module, "ConnectionSupervisor", build)

    await run_until_revoked(monkeypatch, tmp_path)

    hook = build.call_args.kwargs.get("on_startup_failure")
    assert getattr(hook, "__func__", None) is DiagnosticsDelivery.connection_failed


@pytest.mark.parametrize(
    "owner",
    [
        pytest.param(TrayStatus, id="PR-363-tray-state-rewrite"),
        pytest.param(LoopWatchdog, id="PR-377-loop-watchdog"),
    ],
)
async def test_the_composed_agent_keeps_its_background_guard_running(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, owner: type
) -> None:
    """PR #363 (a stale tray state is rewritten) and PR #377 (a stalled loop is dumped)."""
    started: list[object] = []

    async def run(self: object) -> None:
        started.append(self)
        await asyncio.Event().wait()

    monkeypatch.setattr(owner, "run", run)

    await run_until_revoked(monkeypatch, tmp_path)

    assert len(started) == 1


async def test_the_composed_agent_ties_its_pulse_to_the_connection_loop(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """PR #377: a stalled connection loop has to stop the pulse the supervisor watches."""
    healthy: list[Callable[[], bool]] = []
    monkeypatch.setattr(AbsenceDiary, "require_healthy", lambda _self, check: healthy.append(check))

    await run_until_revoked(monkeypatch, tmp_path)

    (check,) = healthy
    for stalled in (False, True):
        monkeypatch.setattr(ConnectionSupervisor, "is_stalled", lambda _self, s=stalled: s)
        assert check() is not stalled


async def test_a_stuck_folder_cleanup_does_not_keep_the_agent_from_starting(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """PR #377: a full or contended disk must not hold the startup forever."""
    release = threading.Event()
    monkeypatch.setattr(connection_module, "tidy", lambda _base: release.wait(60))
    monkeypatch.setattr(connection_module, "TIDY_TIMEOUT_SECONDS", 0)
    try:
        await run_until_revoked(monkeypatch, tmp_path)
        assert not release.is_set()
    finally:
        release.set()


async def test_the_agent_waits_for_queued_diagnostics_before_it_exits(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """PR #399: events appended off the loop were lost when the process left right after."""
    monkeypatch.setenv("UNIOVER_HOME", str(tmp_path))
    kit = care_setup.build_diagnostics(SystemClock())
    calls: list[str] = []
    shutting_down = False
    post_hello_flush = asyncio.Event()
    revoked = asyncio.Event()
    late_send_done = asyncio.Event()
    after_hello = DiagnosticsDelivery.after_hello
    shutdown = connection_module._shutdown

    async def after_connect_send_runs_late(self: DiagnosticsDelivery) -> None:
        """The first `hello` sends the queue from two tasks; this one lands after the revocation."""
        task = asyncio.current_task()
        if task is None or task.get_name() != "after-connect":
            await after_hello(self)
            return
        await revoked.wait()
        await after_hello(self)
        late_send_done.set()

    async def shutdown_after_late_send(*args: Any, **kwargs: Any) -> None:
        nonlocal shutting_down
        await asyncio.wait_for(late_send_done.wait(), timeout=5)
        shutting_down = True
        await shutdown(*args, **kwargs)

    async def flush_appends() -> None:
        if shutting_down:
            calls.append("appends")
        post_hello_flush.set()

    async def wait_for_post_hello_flush() -> None:
        await asyncio.wait_for(post_hello_flush.wait(), timeout=5)

    def flush_pending() -> None:
        if shutting_down:
            calls.append("pending")

    monkeypatch.setattr(kit.recorder, "flush_pending", flush_pending)
    monkeypatch.setattr(kit.store, "flush_appends", flush_appends)
    monkeypatch.setattr(DiagnosticsDelivery, "after_hello", after_connect_send_runs_late)
    monkeypatch.setattr(connection_module, "_shutdown", shutdown_after_late_send)

    await run_until_revoked(
        monkeypatch,
        tmp_path,
        kit,
        on_revoke=revoked.set,
        before_revoke=wait_for_post_hello_flush,
    )

    assert calls == ["pending", "appends"]
