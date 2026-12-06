"""Casos de borda de `core/tv/adb_commands.py`, além de `test_tv_apps*.py` e a marca de pedido."""

import asyncio
import logging
from collections.abc import Sequence
from typing import Any

import pytest

from uniover_agent.adapters.fakes import FakeTvAdb
from uniover_agent.core import (
    AppsAnnouncer,
    Command,
    CommandResult,
    ResultStatus,
    TvApps,
    TvSessionError,
    user_initiated,
)
from uniover_agent.core.tv.apps import AppEntry
from uniover_agent.ports import (
    AdbError,
    AdbTimeout,
    LaunchableApp,
    TransportError,
    current_user_request,
    is_user_initiated,
)

from .test_tv_apps import REQUEST_ID, Env, hot, settle

APP = AppEntry("com.example.player", "Player")


def command() -> Command:
    return Command(REQUEST_ID, "tv.apps.refresh.v1", {})


class RecordingIcons:
    def __init__(self) -> None:
        self.calls: list[tuple[list[AppEntry], bool]] = []

    def request(self, apps: Sequence[AppEntry], *, refresh_versions: bool = True) -> None:
        self.calls.append((list(apps), refresh_versions))


# --- TvApps -------------------------------------------------------------------------------------


async def test_a_failed_refresh_keeps_the_previous_cache() -> None:
    env = Env()
    first = await env.apps.refresh()
    env.adb.errors.append(AdbTimeout("x"))
    with pytest.raises(TvSessionError):
        await env.apps.refresh()
    assert env.apps.cache is first


async def test_an_empty_launchable_list_is_cached_as_empty_and_published() -> None:
    env = Env(FakeTvAdb([]))
    assert await env.apps.refresh() == []
    assert env.apps.cache == []
    await env.apps.publish([])
    (message,) = env.apps_messages()
    assert message["body"]["apps"] == []


async def test_an_unexpected_adb_exception_is_not_swallowed_as_a_session_error() -> None:
    env = Env()

    async def boom() -> list[LaunchableApp]:
        raise OSError("pipe quebrado")

    env.adb.list_apps = boom  # type: ignore[method-assign]
    with pytest.raises(OSError, match="pipe quebrado"):
        await env.apps.refresh()
    assert env.apps.cache is None


async def test_publish_without_an_icon_publisher_only_sends_the_list() -> None:
    env = Env()
    await env.apps.publish([APP])
    assert len(env.apps_messages()) == 1


async def test_publish_requests_icons_after_sending_and_refreshes_versions_only_on_request() -> (
    None
):
    env = Env()
    icons = RecordingIcons()
    apps = TvApps(env.manager, env.adb, env.transport, env.apps._envelopes, icons)
    await apps.publish([APP])
    await apps.publish([APP], REQUEST_ID)
    assert icons.calls == [([APP], False), ([APP], True)]


async def test_a_failed_send_never_requests_icons() -> None:
    env = Env()
    icons = RecordingIcons()
    apps = TvApps(env.manager, env.adb, env.transport, env.apps._envelopes, icons)

    async def refuse(message: dict[str, Any]) -> None:
        raise TransportError("sem rede")

    env.transport.send = refuse  # type: ignore[method-assign]
    with pytest.raises(TransportError):
        await apps.publish([APP])
    assert icons.calls == []


async def test_launch_package_keeps_the_error_code_and_message() -> None:
    env = Env()
    env.adb.errors.append(AdbTimeout("tempo esgotado"))
    with pytest.raises(TvSessionError) as caught:
        await env.apps.launch_package("com.example.player")
    assert caught.value.code == AdbTimeout.code
    assert caught.value.message == "tempo esgotado"
    assert env.adb.launched == []


async def test_a_generic_adb_error_in_refresh_uses_the_default_code() -> None:
    env = Env()
    env.adb.errors.append(AdbError("falhou"))
    with pytest.raises(TvSessionError) as caught:
        await env.apps.refresh()
    assert caught.value.code == AdbError.code


# --- user_initiated -----------------------------------------------------------------------------


async def test_a_command_the_predicate_rejects_is_not_marked() -> None:
    seen: list[bool] = []

    async def inner(cmd: Command) -> CommandResult:
        seen.append(is_user_initiated())
        return CommandResult(cmd.id, ResultStatus.OK)

    handler = user_initiated(inner, when=lambda _command: False)
    assert (await handler(command())).status is ResultStatus.OK
    assert seen == [False]


async def test_the_mark_is_cleared_and_the_request_finished_even_when_the_handler_raises() -> None:
    finished: list[bool] = []

    async def inner(cmd: Command) -> CommandResult:
        request = current_user_request()
        assert request is not None

        async def cleanup() -> None:
            finished.append(True)

        request.on_finish(cleanup)
        raise RuntimeError("boom")

    handler = user_initiated(inner)
    with pytest.raises(RuntimeError, match="boom"):
        await handler(command())
    assert finished == [True]
    assert not is_user_initiated()


async def test_repeated_calls_each_get_a_fresh_mark() -> None:
    seen: list[bool] = []

    async def inner(cmd: Command) -> CommandResult:
        seen.append(is_user_initiated())
        return CommandResult(cmd.id, ResultStatus.OK)

    handler = user_initiated(inner)
    for _ in range(3):
        await handler(command())
        assert not is_user_initiated()
    assert seen == [True, True, True]


async def test_the_predicate_receives_the_command() -> None:
    received: list[Command] = []

    def when(cmd: Command) -> bool:
        received.append(cmd)
        return False

    async def inner(cmd: Command) -> CommandResult:
        return CommandResult(cmd.id, ResultStatus.OK)

    cmd = command()
    await user_initiated(inner, when=when)(cmd)
    assert received == [cmd]


# --- AppsAnnouncer ------------------------------------------------------------------------------


class StubApps:
    def __init__(self, cache: list[AppEntry] | None = None) -> None:
        self.cache = cache
        self.refreshes = 0
        self.published: list[tuple[list[AppEntry], str | None]] = []
        self.refresh_errors: list[Exception] = []
        self.publish_errors: list[Exception] = []

    async def refresh(self) -> list[AppEntry]:
        self.refreshes += 1
        if self.refresh_errors:
            raise self.refresh_errors.pop(0)
        self.cache = [APP]
        return self.cache

    async def publish(self, apps: list[AppEntry], correlation_id: str | None = None) -> None:
        if self.publish_errors:
            raise self.publish_errors.pop(0)
        self.published.append((apps, correlation_id))


async def test_not_hot_and_without_a_cache_publishes_nothing() -> None:
    stub = StubApps()
    announcer = AppsAnnouncer(stub, lambda: False)
    await announcer._announce_once()
    assert stub.refreshes == 0
    assert stub.published == []


async def test_a_cached_empty_list_is_resent_not_refreshed() -> None:
    stub = StubApps([])
    announcer = AppsAnnouncer(stub, lambda: True)
    await announcer._announce_once()
    assert stub.refreshes == 0
    assert stub.published == [([], None)]


async def test_a_paused_announcement_is_deferred_then_resumed_only_once() -> None:
    stub = StubApps([APP])
    paused = [True]
    announcer = AppsAnnouncer(stub, lambda: True, is_paused=lambda: paused[0])
    task = asyncio.create_task(announcer.run())
    try:
        await announcer.after_hello()
        await settle()
        assert stub.published == []
        paused[0] = False
        announcer.resume()
        announcer.resume()
        await settle()
        assert len(stub.published) == 1
    finally:
        task.cancel()


async def test_resume_without_a_deferred_announcement_does_nothing() -> None:
    stub = StubApps([APP])
    announcer = AppsAnnouncer(stub, lambda: True)
    announcer.resume()
    assert not announcer._trigger.is_set()


async def test_on_state_ignores_every_connection_but_hot() -> None:
    announcer = AppsAnnouncer(StubApps(), lambda: True)
    for connection in ("cold", "warm", ""):
        announcer.on_state(hot(connection))
        assert not announcer._trigger.is_set()
    announcer.on_state(hot())
    assert announcer._trigger.is_set()


async def test_after_hello_twice_publishes_once_per_announcement() -> None:
    stub = StubApps([APP])
    announcer = AppsAnnouncer(stub, lambda: True)
    task = asyncio.create_task(announcer.run())
    try:
        await announcer.after_hello()
        await announcer.after_hello()
        await settle()
        assert len(stub.published) == 1
        await announcer.after_hello()
        await settle()
        assert len(stub.published) == 2
    finally:
        task.cancel()


async def test_without_a_clock_a_failed_refresh_is_retried_on_the_next_event() -> None:
    stub = StubApps()
    stub.refresh_errors.append(TvSessionError("adb_timeout", "x"))
    announcer = AppsAnnouncer(stub, lambda: True)
    await announcer._announce_once()
    assert stub.published == []
    await announcer._announce_once()
    assert stub.refreshes == 2
    assert len(stub.published) == 1


async def test_the_first_list_retry_backoff_stops_growing_at_the_last_step() -> None:
    now = [0.0]
    stub = StubApps()
    stub.refresh_errors.extend(TvSessionError("adb_timeout", "x") for _ in range(5))
    announcer = AppsAnnouncer(stub, lambda: True, monotonic=lambda: now[0])
    waits: list[float] = []
    for _ in range(5):
        before = now[0]
        await announcer._announce_once()
        waits.append(announcer._retry_at - before)
        now[0] = announcer._retry_at
    assert waits == [120.0, 300.0, 900.0, 900.0, 900.0]


async def test_a_transport_error_keeps_the_announcement_pending_and_the_failures_untouched() -> (
    None
):
    stub = StubApps([APP])
    stub.publish_errors.append(TransportError("sem rede"))
    announcer = AppsAnnouncer(stub, lambda: True)
    await announcer._announce_once()
    assert stub.published == []
    await announcer._announce_once()
    assert len(stub.published) == 1
    assert announcer._failures == 0


async def test_a_success_resets_the_failure_count_and_stops_republishing() -> None:
    stub = StubApps()
    stub.refresh_errors.append(TvSessionError("adb_timeout", "x"))
    announcer = AppsAnnouncer(stub, lambda: True)
    await announcer._announce_once()
    assert announcer._failures == 1
    await announcer._announce_once()
    assert announcer._failures == 0
    await announcer._announce_once()
    assert len(stub.published) == 1


async def test_an_unexpected_error_in_run_is_logged_and_the_loop_keeps_going(
    caplog: pytest.LogCaptureFixture,
) -> None:
    stub = StubApps([APP])
    stub.publish_errors.append(ValueError("inesperado"))
    announcer = AppsAnnouncer(stub, lambda: True)
    task = asyncio.create_task(announcer.run())
    try:
        with caplog.at_level(logging.ERROR):
            await announcer.after_hello()
            await settle()
            await announcer.after_hello()
            await settle()
        assert len(stub.published) == 1
        assert any("lista de apps" in record.message for record in caplog.records)
    finally:
        task.cancel()
