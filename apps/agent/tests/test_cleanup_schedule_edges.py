"""Boundary and failure tests for automatic TV cleanup scheduling."""

import asyncio
from unittest.mock import AsyncMock

import pytest

from uniover_agent.core.tv.cleanup_schedule import (
    COMMAND_QUIET_SECONDS,
    REPEAT_SECONDS,
    SLOW_SESSION_SECONDS,
)
from uniover_agent.ports import AdbError, TransportError

from .test_tv_cleanup_schedule import HOME, MemoryDayStore, make


async def test_memory_equal_to_the_threshold_marks_the_daily_check_without_cleaning() -> None:
    store = MemoryDayStore()
    scheduler, adb, transport, clock = make(day_store=store)
    adb.memory_mb = [160]
    scheduler.configure(True, False, 160)
    scheduler.note_session_opened(1)

    await scheduler.run_pending()

    assert adb.cleanup_log == ["memory"]
    assert transport.sent == []
    assert store.saved == [clock.now().astimezone().date()]


async def test_light_cleanup_repeats_at_the_cooldown_boundary() -> None:
    scheduler, _, transport, clock = make()
    scheduler.configure(True, False, 160)
    scheduler.note_session_opened(1)
    await scheduler.run_pending()
    assert len(transport.sent) == 1

    clock.advance(REPEAT_SECONDS - 1)
    scheduler.note_session_opened(SLOW_SESSION_SECONDS + 1)
    await scheduler.run_pending()
    assert len(transport.sent) == 1

    # O gatilho bloqueado pelo intervalo continua pendente.
    clock.advance(1)
    await scheduler.run_pending()
    assert [message["body"]["result"] for message in transport.sent] == ["completed", "completed"]


@pytest.mark.parametrize("invalid_command", ["", "tv.keys.press.v1"])
async def test_invalid_commands_do_not_extend_the_quiet_window(invalid_command: str) -> None:
    scheduler, adb, transport, clock = make(foreground=HOME)
    scheduler.configure(False, True, 160, True)
    scheduler.note_session_opened(SLOW_SESSION_SECONDS)
    await scheduler.run_pending()
    assert adb.cleanup_log == []

    clock.advance(1)
    scheduler.note_message("tv.key.press.v1")
    clock.advance(COMMAND_QUIET_SECONDS - 1)
    scheduler.note_message(invalid_command)
    clock.advance(1)
    scheduler.note_session_opened(SLOW_SESSION_SECONDS + 1)
    await scheduler.run_pending()

    assert [message["body"]["result"] for message in transport.sent] == ["completed"]


@pytest.mark.parametrize(
    ("failed_step", "reason"),
    [
        ("memory", "memory-unavailable"),
        ("home-packages", "state-unavailable"),
        ("media", "state-unavailable"),
    ],
)
async def test_deep_cleanup_waits_for_an_adb_read_to_recover(failed_step: str, reason: str) -> None:
    scheduler, adb, transport, clock = make(foreground=HOME)
    scheduler.configure(False, True, 160, True)
    adb.cleanup_errors[failed_step] = AdbError("ADB read failed")
    clock.advance(COMMAND_QUIET_SECONDS)
    scheduler.note_session_opened(SLOW_SESSION_SECONDS + 1)

    await scheduler.run_pending()

    (skipped,) = transport.sent
    assert (skipped["body"]["result"], skipped["body"]["reason"]) == ("skipped", reason)
    assert "kill-background" not in adb.cleanup_log

    adb.cleanup_errors.clear()
    clock.advance(REPEAT_SECONDS)
    await scheduler.run_pending()

    assert transport.sent[-1]["body"]["result"] == "completed"
    assert "kill-background" in adb.cleanup_log


@pytest.mark.xfail(
    strict=True,
    raises=AssertionError,
    reason="A slow session permits deep cleanup even when ADB returns no memory reading. (#1873)",
)
async def test_deep_cleanup_requires_a_memory_reading_even_after_a_slow_session() -> None:
    scheduler, adb, transport, clock = make(foreground=HOME)
    scheduler.configure(False, True, 160, True)
    adb.memory_mb = [None]
    clock.advance(COMMAND_QUIET_SECONDS)
    scheduler.note_session_opened(SLOW_SESSION_SECONDS + 1)

    await scheduler.run_pending()

    assert "kill-background" not in adb.cleanup_log
    (skipped,) = transport.sent
    assert (skipped["body"]["result"], skipped["body"]["reason"]) == (
        "skipped",
        "memory-unavailable",
    )


@pytest.mark.parametrize("kind", ["light", "deep"])
async def test_cleanup_reports_an_adb_failure_after_the_initial_memory_check(
    kind: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = MemoryDayStore()
    scheduler, adb, transport, clock = make(foreground=HOME, day_store=store)
    read_memory = AsyncMock(side_effect=[100, AdbError("ADB disconnected")])
    monkeypatch.setattr(adb, "memory_available_mb", read_memory)
    scheduler.configure(kind == "light", kind == "deep", 160, True)
    clock.advance(COMMAND_QUIET_SECONDS)
    scheduler.note_session_opened(SLOW_SESSION_SECONDS + 1)

    await scheduler.run_pending()

    assert read_memory.await_count == 2
    (skipped,) = transport.sent
    body = skipped["body"]
    assert (body["kind"], body["result"], body["reason"]) == (kind, "skipped", "adb_failed")
    assert "kill-background" not in adb.cleanup_log
    if kind == "light":
        assert store.saved == [clock.now().astimezone().date()]


async def test_report_survives_a_failed_process_count_read() -> None:
    scheduler, adb, transport, _ = make()
    adb.memory_mb = [None]
    adb.cleanup_errors["running"] = AdbError("Process count unavailable")
    scheduler.configure(True, False, 160)
    scheduler.note_session_opened(1)

    await scheduler.run_pending()

    (skipped,) = transport.sent
    assert skipped["body"]["reason"] == "memory-unavailable"
    assert "backgroundProcesses" not in skipped["body"]


async def test_transport_failure_does_not_repeat_the_daily_light_cleanup(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = MemoryDayStore()
    scheduler, adb, transport, clock = make(day_store=store)
    send = AsyncMock(side_effect=TransportError("Connection lost"))
    monkeypatch.setattr(transport, "send", send)
    scheduler.configure(True, False, 160)
    scheduler.note_session_opened(1)
    await scheduler.run_pending()
    steps = adb.cleanup_log.copy()

    clock.advance(REPEAT_SECONDS)
    scheduler.note_session_opened(1)
    await scheduler.run_pending()

    send.assert_awaited_once()
    assert adb.cleanup_log == steps
    assert store.saved == [clock.now().astimezone().date()]


async def test_an_unchanged_deep_skip_is_suppressed_after_the_cooldown() -> None:
    scheduler, adb, transport, clock = make(foreground=HOME)
    scheduler.configure(False, True, 160, True)
    adb.media_playing_value = True
    clock.advance(COMMAND_QUIET_SECONDS)
    scheduler.note_session_opened(SLOW_SESSION_SECONDS + 1)
    await scheduler.run_pending()
    assert adb.cleanup_log.count("media") == 1

    clock.advance(REPEAT_SECONDS - 1)
    await scheduler.run_pending()
    assert adb.cleanup_log.count("media") == 1

    clock.advance(1)
    await scheduler.run_pending()
    assert adb.cleanup_log.count("media") == 2
    assert [message["body"]["reason"] for message in transport.sent] == ["media-in-use"]

    # Uma reavaliação com o mesmo motivo não reinicia o intervalo.
    adb.media_playing_value = False
    await scheduler.run_pending()
    assert [message["body"]["result"] for message in transport.sent] == ["skipped", "completed"]


async def test_scheduler_recovers_after_an_unexpected_failure_in_its_loop(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    scheduler, _, transport, _ = make()
    failed_report = asyncio.Event()
    send = transport.send

    async def fail_once(message: dict[str, object]) -> None:
        if not failed_report.is_set():
            failed_report.set()
            raise OSError("Unexpected report failure")
        await send(message)
        await scheduler.aclose()

    monkeypatch.setattr(transport, "send", fail_once)
    scheduler.configure(True, False, 160)
    scheduler.note_session_opened(1)

    async with asyncio.timeout(5), asyncio.TaskGroup() as tasks:
        tasks.create_task(scheduler.run())
        await failed_report.wait()
        scheduler.configure(False, True, 160)
        scheduler.note_session_opened(SLOW_SESSION_SECONDS + 1)

    assert any(record.exc_info and record.exc_info[0] is OSError for record in caplog.records)
    assert [message["body"]["reason"] for message in transport.sent] == ["app-closing-disabled"]


async def test_quiet_window_uses_one_alarm_and_shutdown_cancels_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scheduler, adb, transport, clock = make(foreground=HOME)
    alarm_started = asyncio.Event()
    alarm_stopped = asyncio.Event()

    async def sleep_until_cancelled(delay: float) -> None:
        clock.sleeps.append(delay)
        alarm_started.set()
        try:
            await asyncio.Future[None]()
        finally:
            alarm_stopped.set()

    monkeypatch.setattr(clock, "sleep", sleep_until_cancelled)
    scheduler.configure(False, True, 160, True)
    scheduler.note_session_opened(SLOW_SESSION_SECONDS + 1)

    async with asyncio.timeout(5), asyncio.TaskGroup() as tasks:
        tasks.create_task(scheduler.run())
        await alarm_started.wait()
        await scheduler.run_pending()
        assert adb.cleanup_log.count("media") == 2
        await scheduler.aclose()
        await alarm_stopped.wait()

    assert clock.sleeps == [COMMAND_QUIET_SECONDS]
    assert [message["body"]["reason"] for message in transport.sent] == ["recent-command"]


@pytest.mark.xfail(
    strict=True,
    raises=AssertionError,
    reason="Closing a waiting scheduler starts one more cleanup cycle before it exits. (#2084)",
)
async def test_closing_a_waiting_scheduler_does_not_start_pending_cleanup() -> None:
    scheduler, adb, transport, _ = make()

    async with asyncio.timeout(5), asyncio.TaskGroup() as tasks:
        tasks.create_task(scheduler.run())
        # Deixa o agendador chegar à espera pelo primeiro gatilho.
        await asyncio.sleep(0)
        scheduler.configure(True, False, 160)
        scheduler.note_session_opened(1)
        await scheduler.aclose()

    assert adb.cleanup_log == []
    assert transport.sent == []
