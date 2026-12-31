"""Adaptador do canal ADB: `argv` exato por operação, estados de conexão, um comando por vez.

O processo é um dublê (`FakeAdbRunner`): nenhum teste roda o `adb` de verdade, exceto o do executor
de processos, que roda o próprio Python para provar tempo esgotado e saída sem passar por shell.
"""

import asyncio
import os
import signal
import sys
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import tv_adb_process as process_module
from uniover_agent.adapters.fakes import FakeClock, FakeTvRemote
from uniover_agent.adapters.process import exec_hidden
from uniover_agent.adapters.tv_adb import AdbTv, locate_adb, run_process
from uniover_agent.adapters.tv_adb_parsing import AdbOutput
from uniover_agent.core import TextReconciler, TvSessionError, TvSessionManager
from uniover_agent.ports import (
    AdbCommandFailed,
    AdbNotReady,
    AdbTimeout,
    AdbUnauthorized,
    AdbUnavailable,
    AdbUnreachable,
    LaunchableApp,
    TextFieldStatus,
    TvUnreachable,
    user_initiated_adb,
)

from .support_adb import (
    ADB,
    CONNECT,
    DISCONNECT,
    GET_STATE,
    HOST,
    LAUNCHER_QUERY,
    LEANBACK_QUERY,
    LEANBACK_SAMPLE,
    NO_ACTIVITIES,
    NOISE,
    PM_THIRD_PARTY,
    SERIAL,
    THIRD_PARTY_SAMPLE,
    FakeAdbRunner,
    ok,
    open_gate,
    shell,
)


class Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


def make(runner: FakeAdbRunner, clock: Clock | None = None, **gate: Any) -> AdbTv:
    return AdbTv(
        ADB,
        HOST,
        5555,
        **open_gate(**gate),
        timeout=1.0,
        runner=runner,
        monotonic=clock or Clock(),
        retry_after=30.0,
        close_wait_seconds=0.05,
    )


def authorized() -> FakeAdbRunner:
    runner = FakeAdbRunner()
    runner.connected()
    return runner


# --- conexão ------------------------------------------------------------------------------------


async def test_connect_runs_connect_then_get_state_and_nothing_else() -> None:
    runner = authorized()
    adb = make(runner)
    assert not adb.connected
    await adb.connect()
    assert adb.connected
    assert runner.calls == [CONNECT, GET_STATE]
    assert runner.executables == {str(ADB)}


async def test_connect_is_idempotent() -> None:
    runner = authorized()
    adb = make(runner)
    await adb.connect()
    await adb.connect()
    assert adb.connected
    assert runner.calls == [CONNECT, GET_STATE, CONNECT, GET_STATE]


async def test_connect_ignores_the_tvs_noise_lines() -> None:
    runner = FakeAdbRunner(
        {
            CONNECT: ok(NOISE + f"already connected to {SERIAL}\r\n"),
            GET_STATE: ok(NOISE + "device\r\n"),
        }
    )
    await make(runner).connect()


async def test_unauthorized_tv_is_a_clear_error() -> None:
    runner = FakeAdbRunner(
        {
            CONNECT: ok(f"connected to {SERIAL}\r\n"),
            GET_STATE: ok("error: device unauthorized.\r\n", returncode=1),
        }
    )
    adb = make(runner)
    with pytest.raises(AdbUnauthorized) as caught:
        await adb.connect()
    assert caught.value.code == "adb_unauthorized"
    assert not adb.connected


async def test_connect_refused_for_authentication_is_unauthorized() -> None:
    runner = FakeAdbRunner({CONNECT: ok(f"failed to authenticate to {SERIAL}\r\n")})
    with pytest.raises(AdbUnauthorized):
        await make(runner).connect()
    # A recusa desfaz a conexão: o servidor do `adb` religa sozinho uma conexão TCP não provada.
    assert runner.calls == [CONNECT, DISCONNECT]


@pytest.mark.parametrize(
    "state_text", ["error: device offline\r\n", f"error: device '{SERIAL}' not found\r\n", ""]
)
async def test_offline_or_missing_tv_is_unreachable(state_text: str) -> None:
    runner = FakeAdbRunner(
        {CONNECT: ok(f"connected to {SERIAL}\r\n"), GET_STATE: ok(state_text, returncode=1)}
    )
    with pytest.raises(AdbUnreachable) as caught:
        await make(runner).connect()
    assert caught.value.code == "adb_unreachable"


async def test_already_connected_but_offline_is_disconnected_and_connected_once_more() -> None:
    runner = FakeAdbRunner(
        {
            CONNECT: [ok(f"already connected to {SERIAL}\r\n"), ok(f"connected to {SERIAL}\r\n")],
            GET_STATE: [ok("offline\r\n", returncode=1), ok("device\r\n")],
            DISCONNECT: ok(f"disconnected {SERIAL}\r\n"),
        }
    )
    adb = make(runner)
    await adb.connect()
    assert adb.connected
    assert runner.calls == [CONNECT, GET_STATE, DISCONNECT, CONNECT, GET_STATE]


UNAUTHORIZED_STATE = ok("error: device unauthorized.\r\n", returncode=1)


async def test_an_unauthorized_tv_is_never_reconnected_to_avoid_a_new_prompt() -> None:
    runner = FakeAdbRunner(
        {
            CONNECT: ok(f"already connected to {SERIAL}\r\n"),
            GET_STATE: UNAUTHORIZED_STATE,
            DISCONNECT: ok(f"disconnected {SERIAL}\r\n"),
        }
    )
    with pytest.raises(AdbUnauthorized):
        await make(runner).connect()
    # Sem segundo `connect`; o único `disconnect` é o que desfaz a conexão recusada.
    assert runner.calls == [CONNECT, GET_STATE, DISCONNECT]


async def test_a_blocked_unauthorized_tv_notices_the_acceptance_without_connecting() -> None:
    clock = Clock()
    runner = FakeAdbRunner(
        {
            CONNECT: ok(f"already connected to {SERIAL}\r\n"),
            GET_STATE: [UNAUTHORIZED_STATE, UNAUTHORIZED_STATE, ok("device\r\n")],
        }
    )
    adb = make(runner, clock, keeps_channel=True)  # permissão provada: o `device` serve ao canal
    with pytest.raises(AdbUnauthorized):
        await adb.list_apps()
    clock.now = 5  # ainda no bloqueio de 30 s
    with pytest.raises(AdbUnauthorized):
        await adb.list_apps()
    assert runner.calls.count(CONNECT) == 1
    clock.now = 10
    runner.script[shell(LEANBACK_QUERY)] = ok(NO_ACTIVITIES)
    runner.script[shell(LAUNCHER_QUERY)] = ok(NO_ACTIVITIES)
    assert await adb.list_apps() == []
    assert runner.calls.count(CONNECT) == 1  # a aceitação foi vista pelo `get-state`, sem conectar


async def test_a_blocked_tv_whose_device_is_not_proven_is_not_adopted_by_automatic_paths() -> None:
    clock = Clock()
    runner = FakeAdbRunner(
        {
            CONNECT: ok(f"already connected to {SERIAL}\r\n"),
            GET_STATE: [UNAUTHORIZED_STATE, ok("device\r\n")],
        }
    )
    adb = make(runner, clock)  # sem prova: um `device` pode ser um "Permitir" de uma vez só
    with pytest.raises(AdbUnauthorized):
        await adb.list_apps()
    clock.now = 10
    with pytest.raises(AdbUnauthorized):
        await adb.list_apps()
    assert runner.calls.count(CONNECT) == 1
    assert runner.calls.count(DISCONNECT) == 2  # o da recusa e o do transporte sem prova
    assert not adb.connected


DEVICES = ("devices",)
KILL = ("kill-server",)


def make_killing(runner: FakeAdbRunner, clock: Clock | None = None, **extra: Any) -> AdbTv:
    return AdbTv(
        ADB,
        HOST,
        5555,
        **open_gate(),
        timeout=1.0,
        runner=runner,
        monotonic=clock or Clock(),
        kill_server=True,
        **extra,
    )


async def time_out(adb: AdbTv, times: int) -> None:
    for _ in range(times):
        with pytest.raises(AdbTimeout):
            await adb._exec("version")


async def test_the_adb_server_is_never_killed_unless_the_owner_opts_in() -> None:
    runner = FakeAdbRunner({("version",): TimeoutError(), DEVICES: TimeoutError(), KILL: ok("")})
    await time_out(make(runner), 6)
    assert KILL not in runner.calls
    assert DEVICES not in runner.calls


async def test_a_slow_or_off_tv_does_not_kill_a_server_that_still_answers() -> None:
    runner = FakeAdbRunner({("version",): TimeoutError(), DEVICES: ok("List of devices")})
    await time_out(make_killing(runner), 6)
    assert KILL not in runner.calls
    assert runner.calls.count(DEVICES) == 2  # uma conferência a cada 3 tempos esgotados


async def test_a_hung_server_is_killed_once_within_the_cooldown() -> None:
    clock = Clock()
    runner = FakeAdbRunner({("version",): TimeoutError(), DEVICES: TimeoutError(), KILL: ok("")})
    adb = make_killing(runner, clock)
    await time_out(adb, 4)
    assert runner.calls.count(KILL) == 1
    clock.now = 601
    await time_out(adb, 3)
    assert runner.calls.count(KILL) == 2


async def test_the_kill_cooldown_can_be_disabled() -> None:
    runner = FakeAdbRunner({("version",): TimeoutError(), DEVICES: TimeoutError(), KILL: ok("")})
    await time_out(make_killing(runner, kill_server_cooldown=0), 6)
    assert runner.calls.count(KILL) == 2


async def test_failed_connect_is_unreachable_and_does_not_leak_adb_output() -> None:
    runner = FakeAdbRunner(
        {CONNECT: ok(f"failed to connect to '{SERIAL}': Connection refused\r\n", returncode=1)}
    )
    with pytest.raises(AdbUnreachable) as caught:
        await make(runner).connect()
    assert SERIAL not in caught.value.message
    assert "refused" not in caught.value.message


async def test_timeout_while_connecting_means_the_tv_did_not_answer() -> None:
    runner = FakeAdbRunner({CONNECT: TimeoutError()})
    with pytest.raises(AdbUnreachable):
        await make(runner).connect()


async def test_missing_adb_executable_is_unavailable_without_the_path() -> None:
    runner = FakeAdbRunner({CONNECT: FileNotFoundError(str(ADB))})
    with pytest.raises(AdbUnavailable) as caught:
        await make(runner).connect()
    assert caught.value.code == "adb_unavailable"
    assert str(ADB) not in caught.value.message
    assert isinstance(caught.value, AdbNotReady)


async def test_disconnect_only_drops_this_tv_and_never_kills_the_server() -> None:
    runner = authorized()
    adb = make(runner)
    await adb.connect()
    await adb.disconnect()
    assert not adb.connected
    assert runner.calls[-1] == DISCONNECT


async def test_disconnect_returns_without_waiting_for_a_long_adb_operation() -> None:
    runner = authorized()
    adb = make(runner)
    await adb.connect()
    await adb._lock.acquire()
    try:
        await asyncio.wait_for(adb.disconnect(), 0.01)
        assert not adb.connected
    finally:
        adb._lock.release()
    task = adb._disconnect_task
    assert task is not None
    await task
    assert runner.calls[-1] == DISCONNECT
    assert not any("kill-server" in part for call in runner.calls for part in call)


async def test_disconnect_survives_a_failing_adb() -> None:
    runner = FakeAdbRunner({DISCONNECT: OSError("boom")})
    await make(runner).disconnect()


# --- conexão preguiçosa e pausa depois de falhar ------------------------------------------------


async def test_a_command_without_an_open_channel_connects_first() -> None:
    runner = authorized()
    runner.script[shell("input text 'oi'")] = ok("")
    adb = make(runner)
    await adb.input_text("oi")
    assert runner.calls == [CONNECT, GET_STATE, shell("input text 'oi'")]


async def test_after_a_connection_failure_commands_wait_before_trying_again() -> None:
    clock = Clock()
    runner = FakeAdbRunner({CONNECT: ok("failed to connect\r\n", returncode=1)})
    adb = make(runner, clock)
    with pytest.raises(AdbUnreachable):
        await adb.input_text("a")
    calls_after_first = len(runner.calls)
    with pytest.raises(AdbUnreachable):
        await adb.input_text("b")
    # Dentro da pausa, nenhum processo novo (digitar letra a letra não paga reconexão por tecla).
    assert len(runner.calls) == calls_after_first
    clock.now = 31.0
    with pytest.raises(AdbUnreachable):
        await adb.input_text("c")
    assert len(runner.calls) > calls_after_first


async def test_explicit_connect_always_tries_even_during_the_pause() -> None:
    clock = Clock()
    runner = FakeAdbRunner({CONNECT: ok("failed to connect\r\n", returncode=1)})
    adb = make(runner, clock)
    with pytest.raises(AdbUnreachable):
        await adb.connect()
    runner.connected()
    await adb.connect()
    assert adb.connected


async def test_a_dropped_channel_is_noticed_by_the_failing_command_and_reopened_next_time() -> None:
    runner = authorized()
    runner.script[shell("input text 'a'")] = [
        ok(f"error: device '{SERIAL}' not found\r\n", returncode=1),
        ok(""),
    ]
    adb = make(runner)
    await adb.connect()
    with pytest.raises(AdbUnreachable):
        await adb.input_text("a")
    assert not adb.connected
    # O pedido seguinte reconecta sozinho (a pausa só vale para quem falhou ao conectar).
    await adb.input_text("a")
    assert adb.connected
    assert runner.calls.count(CONNECT) == 2


async def test_unauthorized_in_the_middle_of_a_command() -> None:
    runner = authorized()
    runner.script[shell("input text 'a'")] = ok("error: device unauthorized.\r\n", returncode=1)
    adb = make(runner)
    await adb.connect()
    with pytest.raises(AdbUnauthorized):
        await adb.input_text("a")


async def test_command_timeout_is_typed_and_closes_the_channel_state() -> None:
    runner = authorized()
    runner.script[shell("input text 'a'")] = TimeoutError()
    adb = make(runner)
    await adb.connect()
    with pytest.raises(AdbTimeout) as caught:
        await adb.input_text("a")
    assert caught.value.code == "adb_timeout"
    assert not isinstance(caught.value, AdbNotReady)
    assert not adb.connected


# --- um comando por vez -------------------------------------------------------------------------


async def test_input_text_records_how_long_it_waited_for_the_lock() -> None:
    clock = Clock()
    runner = authorized()
    runner.script[shell("input text 'a'")] = ok("")
    adb = make(runner, clock)
    await adb.connect()
    assert adb.last_input_wait_seconds == 0.0
    # A lista de apps (ou uma consulta de ícones) segurando a trava enquanto alguém digita.
    async with adb._lock:
        pending = asyncio.create_task(adb.input_text("a"))
        await asyncio.sleep(0)
        clock.now = 2.5
    await pending
    assert adb.last_input_wait_seconds == 2.5
    await adb.input_text("a")
    assert adb.last_input_wait_seconds == 0.0


class RecoveryRemote(FakeTvRemote):
    """Campo local compartilhado com o dublê do processo ADB."""

    def __init__(self) -> None:
        super().__init__()
        self.field = "abc"
        self.lose_delete = True
        self.fail_text = True
        self.erased = asyncio.Event()

    async def send_key(
        self, key: str, direction: str = "SHORT", *, before_send: Callable[[], None] | None = None
    ) -> None:
        await super().send_key(key, direction, before_send=before_send)
        assert key == "DEL"
        if not self.lose_delete:
            self.field = self.field[:-1]
            if not self.field:
                self.erased.set()

    async def send_text(self, text: str, *, before_send: Callable[[], None] | None = None) -> None:
        if self.fail_text:
            raise TvUnreachable("caiu")
        await super().send_text(text, before_send=before_send)
        self.field += text


async def owned_adb_editor(
    adb: AdbTv, *, resumed: bool = True
) -> tuple[TextReconciler, RecoveryRemote]:
    clock = FakeClock()
    remote = RecoveryRemote()
    session = TvSessionManager(clock, remote, backoff=())
    editor = TextReconciler(session, monotonic=clock.monotonic, remote_settle_seconds=0.0)
    editor.observe_app("app.um")
    editor.observe_field(TextFieldStatus("abc", 3, 3, "", counter=1))
    if resumed:
        with pytest.raises(TvSessionError):
            await editor.set_text("abd")
        editor.forget_field()
    remote.lose_delete = remote.fail_text = False
    editor.use_adb(adb)
    return editor, remote


@pytest.mark.parametrize("resumed", [True, False])
async def test_input_text_rechecks_validation_after_waiting_for_the_adb_lock(
    resumed: bool,
) -> None:
    runner = authorized()
    runner.script[shell("input text 'xyz'")] = ok("")
    adb = make(runner)
    await adb.connect()
    editor, remote = await owned_adb_editor(adb, resumed=resumed)
    revoked = False

    def validate() -> None:
        if revoked:
            raise TvSessionError("revoked", "canal revogado")

    async with adb._lock:
        typing = asyncio.create_task(editor.set_text("xyz", validate=validate))
        await asyncio.wait_for(remote.erased.wait(), timeout=1)
        if resumed:
            editor.observe_app("app.dois")
        else:
            revoked = True
    with pytest.raises(TvSessionError) as caught:
        await typing

    assert caught.value.code == ("text_resync_abandoned" if resumed else "revoked")
    assert runner.shell_commands() == []


async def test_recovery_rechecks_focus_after_opening_the_adb_connection() -> None:
    runner = authorized()
    adb = make(runner)
    editor, _ = await owned_adb_editor(adb)

    def connected() -> AdbOutput:
        editor.observe_app("app.dois")
        return ok("device\r\n")

    runner.script[GET_STATE] = connected
    runner.script[shell("input text 'xyz'")] = ok("")
    with pytest.raises(TvSessionError) as caught:
        await editor.set_text("xyz")

    assert caught.value.code == "text_resync_abandoned"
    assert runner.calls == [CONNECT, GET_STATE]


async def test_recovery_rechecks_focus_before_recording_a_completed_adb_group() -> None:
    runner = authorized()
    adb = make(runner)
    editor, remote = await owned_adb_editor(adb)

    def typed() -> AdbOutput:
        remote.field += "xyz"
        editor.observe_app("app.dois")
        return ok("")

    runner.script[shell("input text 'xyz'")] = typed
    with pytest.raises(TvSessionError) as caught:
        await editor.set_text("xyz")

    assert caught.value.code == "text_resync_abandoned"
    assert remote.field == "xyz"
    assert editor.last_text == ""


@pytest.mark.parametrize("resumed", [True, False])
async def test_cancelled_adb_group_after_deletion_stays_in_the_erase_ceiling(
    monkeypatch: pytest.MonkeyPatch,
    resumed: bool,
) -> None:
    runner = authorized()
    adb = make(runner)
    editor, remote = await owned_adb_editor(adb, resumed=resumed)

    initial = "klmnopqrst"
    first_group = shell(f"input text '{initial}'")
    runner.script[first_group] = ok("")
    sent, reply = asyncio.Event(), asyncio.Event()

    async def run(argv: Sequence[str], seconds: float) -> AdbOutput:
        output = await runner(argv, seconds)
        if tuple(argv[1:]) == first_group:
            remote.field += initial
            sent.set()
            await reply.wait()
        return output

    monkeypatch.setattr(adb, "_run", run)
    typing = asyncio.create_task(editor.set_text(initial))
    await asyncio.wait_for(sent.wait(), timeout=1)
    typing.cancel()
    with pytest.raises(asyncio.CancelledError):
        await typing
    assert remote.field == initial

    def typed() -> AdbOutput:
        remote.field += "xyz"
        return ok("")

    runner.script[shell("input text 'xyz'")] = typed
    await editor.set_text("xyz")
    assert remote.field == editor.last_text == "xyz"


async def test_recovery_excludes_an_adb_group_cancelled_while_waiting_for_the_lock() -> None:
    runner = authorized()
    adb = make(runner)
    editor, remote = await owned_adb_editor(adb)

    async with adb._lock:
        typing = asyncio.create_task(editor.set_text("klmnopqrst"))
        await asyncio.wait_for(remote.erased.wait(), timeout=1)
        typing.cancel()
        with pytest.raises(asyncio.CancelledError):
            await typing
    assert runner.calls == []

    remote.keys.clear()
    runner.script[shell("input text 'xyz'")] = ok("")
    await editor.set_text("xyz")
    assert remote.keys == ["DEL"] * 3
    assert editor.last_text == "xyz"


async def test_commands_never_overlap() -> None:
    runner = authorized()
    runner.delay = 0.01
    for text in ("a", "b", "c", "d"):
        runner.script[shell(f"input text '{text}'")] = ok("")
    adb = make(runner)
    await asyncio.gather(*(adb.input_text(text) for text in "abcd"))
    assert runner.max_running == 1


async def test_typing_goes_ahead_of_the_app_list_waiting_for_the_lock() -> None:
    runner = authorized()
    runner.script[shell(LEANBACK_QUERY)] = ok(LEANBACK_SAMPLE)
    runner.script[shell(PM_THIRD_PARTY)] = ok(THIRD_PARTY_SAMPLE)
    runner.script[shell("input text 'a'")] = ok("")
    adb = make(runner)
    await adb.connect()
    # Uma consulta segura a trava; a lista chega antes da digitação, mas a digitação passa.
    async with adb._lock:
        listing = asyncio.create_task(adb.list_apps())
        await asyncio.sleep(0)
        typing = asyncio.create_task(adb.input_text("a"))
        await asyncio.sleep(0)
    await asyncio.gather(listing, typing)
    commands = runner.shell_commands()
    assert commands.index("input text 'a'") < commands.index(LEANBACK_QUERY)
    assert runner.max_running == 1


# --- lista de apps ------------------------------------------------------------------------------


async def test_list_apps_asks_the_tv_launcher_category_and_marks_what_the_owner_installed() -> None:
    runner = authorized()
    runner.script[shell(LEANBACK_QUERY)] = ok(NOISE + LEANBACK_SAMPLE)
    runner.script[shell(PM_THIRD_PARTY)] = ok(NOISE + THIRD_PARTY_SAMPLE)
    apps = await make(runner).list_apps()
    assert runner.shell_commands() == [LEANBACK_QUERY, PM_THIRD_PARTY]
    by_package = {app.package: app for app in apps}
    assert len(apps) == 7
    assert by_package["com.cnvs.apptv"].user_installed
    assert by_package["com.spotify.tv.android"].user_installed
    assert not by_package["com.android.vending"].user_installed
    assert not by_package["com.google.android.youtube.tv"].user_installed


async def test_list_apps_falls_back_to_the_phone_launcher_when_the_tv_one_is_empty() -> None:
    runner = authorized()
    runner.script[shell(LEANBACK_QUERY)] = ok(NO_ACTIVITIES)
    runner.script[shell(LAUNCHER_QUERY)] = ok("1 activities found:\r\n  a.b/.Main\r\n")
    runner.script[shell(PM_THIRD_PARTY)] = ok("")
    apps = await make(runner).list_apps()
    assert apps == [LaunchableApp("a.b", ".Main", user_installed=False)]
    assert runner.shell_commands() == [LEANBACK_QUERY, LAUNCHER_QUERY, PM_THIRD_PARTY]


async def test_list_apps_is_empty_when_neither_category_has_apps() -> None:
    runner = authorized()
    runner.script[shell(LEANBACK_QUERY)] = ok(NO_ACTIVITIES)
    runner.script[shell(LAUNCHER_QUERY)] = ok(NO_ACTIVITIES)
    assert await make(runner).list_apps() == []


async def test_list_apps_survives_a_slow_third_party_query() -> None:
    runner = authorized()
    runner.script[shell(LEANBACK_QUERY)] = ok(LEANBACK_SAMPLE)
    runner.script[shell(PM_THIRD_PARTY)] = TimeoutError()
    apps = await make(runner).list_apps()
    assert len(apps) == 7
    assert not any(app.user_installed for app in apps)


# --- abrir por pacote ---------------------------------------------------------------------------

SPOTIFY_COMPONENT = "'com.spotify.tv.android/.SpotifyTVActivity'"


async def test_launch_resolves_the_activity_and_uses_am_start() -> None:
    runner = authorized()
    runner.script[shell(LEANBACK_QUERY)] = ok(LEANBACK_SAMPLE)
    runner.script[shell(PM_THIRD_PARTY)] = ok(THIRD_PARTY_SAMPLE)
    runner.script[shell(f"am start -n {SPOTIFY_COMPONENT}")] = ok(
        "Starting: Intent { cmp=com.spotify.tv.android/.SpotifyTVActivity }\r\n"
    )
    await make(runner).launch_package("com.spotify.tv.android")
    assert runner.shell_commands()[-1] == f"am start -n {SPOTIFY_COMPONENT}"
    assert not any(command.startswith("monkey") for command in runner.shell_commands())


async def test_launch_with_a_known_activity_skips_the_lookup() -> None:
    runner = authorized()
    runner.script[shell("am start -n 'com.x.app/.Main'")] = ok("Starting: Intent { }\r\n")
    await make(runner).launch_package("com.x.app", ".Main")
    assert runner.shell_commands() == ["am start -n 'com.x.app/.Main'"]


async def test_launch_falls_back_to_monkey_when_am_start_reports_an_error() -> None:
    runner = authorized()
    runner.script[shell("am start -n 'com.x.app/.Main'")] = ok(
        "Starting: Intent { }\r\nError type 3\r\nError: Activity class does not exist.\r\n"
    )
    monkey = "monkey -p 'com.x.app' -c android.intent.category.LAUNCHER 1"
    runner.script[shell(monkey)] = ok("Events injected: 1\r\n")
    await make(runner).launch_package("com.x.app", ".Main")
    assert runner.shell_commands() == ["am start -n 'com.x.app/.Main'", monkey]


async def test_launch_of_an_unknown_package_uses_monkey_and_reports_when_it_fails() -> None:
    runner = authorized()
    runner.script[shell(LEANBACK_QUERY)] = ok(LEANBACK_SAMPLE)
    runner.script[shell(PM_THIRD_PARTY)] = ok("")
    monkey = "monkey -p 'com.nao.existe' -c android.intent.category.LAUNCHER 1"
    runner.script[shell(monkey)] = ok("** No activities found to run, monkey aborted.\r\n")
    with pytest.raises(AdbCommandFailed) as caught:
        await make(runner).launch_package("com.nao.existe")
    assert caught.value.code == "adb_failed"
    assert "monkey" not in caught.value.message


@pytest.mark.parametrize(
    "package",
    ["", "com.app; reboot", "com.app$(id)", "com.app`id`", "com.app && id", "x", "com.app'"],
)
async def test_launch_rejects_packages_that_could_reach_the_shell(package: str) -> None:
    runner = authorized()
    with pytest.raises(ValueError, match="pacote"):
        await make(runner).launch_package(package)
    assert runner.calls == []


@pytest.mark.parametrize("activity", ["a b", ".Main;id", "$(id)", "../x", "a'b"])
async def test_launch_rejects_activities_that_could_reach_the_shell(activity: str) -> None:
    runner = authorized()
    with pytest.raises(ValueError, match="atividade"):
        await make(runner).launch_package("com.x.app", activity)
    assert runner.calls == []


async def test_an_inner_class_activity_stays_inert_inside_single_quotes() -> None:
    runner = authorized()
    runner.script[shell("am start -n 'com.x.app/.Main$Inner'")] = ok("Starting: Intent { }\r\n")
    await make(runner).launch_package("com.x.app", ".Main$Inner")


# --- digitar ------------------------------------------------------------------------------------


async def test_input_text_argv_is_exact() -> None:
    runner = authorized()
    runner.script[shell("input text 'ola%smundo'")] = ok("")
    await make(runner).input_text("ola mundo")
    assert runner.calls[-1] == ("-s", SERIAL, "shell", "input text 'ola%smundo'")


async def test_input_text_quotes_shell_metacharacters() -> None:
    runner = authorized()
    hostile = "a;rm -rf /|b&c$(id)`id`'x'"
    quoted = "input text 'a;rm%s-rf%s/|b&c$(id)`id`'\\''x'\\'''"
    runner.script[shell(quoted)] = ok("")
    await make(runner).input_text(hostile)
    assert runner.shell_commands()[-1] == quoted


@pytest.mark.parametrize("text", ["", "ação", "a%sb", "a\nb", "x" * 201])
async def test_input_text_refuses_what_it_cannot_type_faithfully(text: str) -> None:
    runner = authorized()
    with pytest.raises(ValueError, match="texto"):
        await make(runner).input_text(text)
    assert runner.calls == []


async def test_input_text_types_a_percent_text_as_is_and_a_jvm_error_is_a_failure() -> None:
    runner = authorized()
    runner.script[shell("input text '%ab'")] = ok("")
    runner.script[shell("input text 'x'")] = ok("java.lang.IllegalStateException: boom\r\n")
    adb = make(runner)
    await adb.input_text("%ab")
    with pytest.raises(AdbCommandFailed):
        await adb.input_text("x")


async def test_input_text_with_a_bad_exit_and_empty_output_is_a_failure() -> None:
    runner = authorized()
    runner.script[shell("input text 'x'")] = ok("", returncode=1)
    adb = make(runner)
    with pytest.raises(AdbCommandFailed) as caught:
        await adb.input_text("x")
    assert caught.value.may_have_executed


async def test_a_client_reply_of_device_offline_means_the_command_did_not_run() -> None:
    runner = authorized()
    runner.script[shell("input text 'x'")] = ok("error: device offline\r\n", returncode=1)
    adb = make(runner)
    with pytest.raises(AdbUnreachable) as caught:
        await adb.input_text("x")
    # O próprio cliente `adb` respondeu antes de abrir o shell: nada foi digitado.
    assert not caught.value.may_have_executed


async def test_a_timeout_while_connecting_is_not_ambiguous_but_one_in_the_shell_is() -> None:
    runner = FakeAdbRunner({CONNECT: TimeoutError()})
    with pytest.raises(AdbUnreachable) as connecting:
        await make(runner).input_text("x")
    assert not connecting.value.may_have_executed
    runner = authorized()
    runner.script[shell("input text 'x'")] = TimeoutError()
    with pytest.raises(AdbTimeout) as typing:
        await make(runner).input_text("x")
    assert typing.value.may_have_executed


async def test_a_channel_that_never_opened_did_not_type() -> None:
    runner = FakeAdbRunner({CONNECT: ok("failed to connect\r\n", returncode=1)})
    adb = make(runner)
    with pytest.raises(AdbUnreachable) as caught:
        await adb.input_text("x")
    assert not caught.value.may_have_executed
    assert runner.shell_commands() == []


async def test_a_text_in_several_groups_runs_the_gate_once_per_request(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runner = authorized()
    runner.script[shell("input text 'abc'")] = ok("")
    runner.script[shell("input text 'def'")] = ok("")
    runner.script[shell("input text 'gh'")] = ok("")
    adb = make(runner)
    await adb.connect()
    proofs: list[int] = []
    original = adb._needs_proof

    async def counting() -> bool:
        proofs.append(1)
        return await original()

    monkeypatch.setattr(adb, "_needs_proof", counting)
    with user_initiated_adb():
        for group in ("abc", "def", "gh"):
            await adb.input_text(group)
    assert len(proofs) == 1
    # Outro pedido da pessoa confere de novo.
    with user_initiated_adb():
        await adb.input_text("abc")
    assert len(proofs) == 2


# --- executor de processos de verdade (o próprio Python faz de `adb`) ---------------------------


async def test_run_process_collects_output_without_a_shell() -> None:
    # `&&` e `$HOME` chegam ao programa como texto puro: nada interpretou o argv.
    output = await run_process(
        [
            sys.executable,
            "-c",
            "import sys; print(sys.argv[1]); print('erro', file=sys.stderr)",
            "a && $HOME",
        ],
        10.0,
    )
    assert output.returncode == 0
    assert "a && $HOME" in output.text
    assert "erro" in output.text


async def test_run_process_kills_the_process_when_time_runs_out() -> None:
    with pytest.raises(TimeoutError):
        await run_process([sys.executable, "-c", "import time; time.sleep(30)"], 0.5)


async def test_run_process_ends_in_time_while_the_process_still_writes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def never_reads(_process: asyncio.subprocess.Process) -> None:
        await asyncio.Event().wait()

    # Com o cano cheio na hora em que o tempo acaba.
    monkeypatch.setattr(process_module, "_read_output", never_reads, raising=False)
    endless = "import os\nwhile True: os.write(1, b'x' * 65536)"
    async with asyncio.timeout(10):
        with pytest.raises(TimeoutError):
            await run_process([sys.executable, "-c", endless], 0.5)


@pytest.mark.parametrize(
    ("written", "seconds", "error"),
    [(0, 0.5, TimeoutError), (200_001, 5.0, process_module.ProcessOutputTooLarge)],
    ids=["time", "output"],
)
async def test_run_process_ends_in_time_while_another_process_holds_the_pipes(
    written: int,
    seconds: float,
    error: type[OSError],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    holder = tmp_path / "holder"
    started: list[asyncio.subprocess.Process] = []
    script = f"""
import os, pathlib, subprocess, sys, time
held = subprocess.Popen(
    [sys.executable, "-c", "import time; time.sleep(30)"], stdout=sys.stdout, stderr=sys.stderr
)
pathlib.Path(sys.argv[1]).write_text(str(held.pid))
os.write(1, b"x" * {written})
time.sleep(30)
"""

    async def start_with_holder(*args: str, **kwargs: Any) -> asyncio.subprocess.Process:
        # O tempo só começa a contar com o outro processo já segurando os canos.
        process = await exec_hidden(*args, **kwargs)
        started.append(process)
        while not (holder.exists() and holder.read_text()):  # noqa: ASYNC110 - outro processo escreve
            await asyncio.sleep(0.01)
        return process

    monkeypatch.setattr(process_module, "exec_hidden", start_with_holder)
    monkeypatch.setattr(process_module, "PROCESS_OUTPUT_MAX_BYTES", 200_000)
    try:
        async with asyncio.timeout(15):
            with pytest.raises(error):
                await run_process([sys.executable, "-c", script, str(holder)], seconds)
    finally:
        os.kill(int(holder.read_text()), signal.SIGTERM)
        # Os canos fecham com o laço ainda vivo; senão o aviso deles cai num teste qualquer.
        async with asyncio.timeout(15):
            await started[0].communicate()


@pytest.mark.parametrize("descriptor", [1, 2])
async def test_run_process_kills_the_process_that_writes_too_much(
    descriptor: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(process_module, "PROCESS_OUTPUT_MAX_BYTES", 200_000, raising=False)
    # Só um pouco além do limite, e depois fica vivo: é o limite que o encerra, não o fim dele.
    script = f"import os, time; os.write({descriptor}, b'x' * 200_001); time.sleep(30)"
    with pytest.raises(OSError, match="grande demais"):
        await run_process([sys.executable, "-c", script], 5.0)


async def test_run_process_keeps_an_output_as_large_as_the_limit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(process_module, "PROCESS_OUTPUT_MAX_BYTES", 200_000, raising=False)
    script = "import os; os.write(1, b'x' * 150_000); os.write(2, b'y' * 50_000)"
    output = await run_process([sys.executable, "-c", script], 10.0)
    assert (output.text.count("x"), output.text.count("y")) == (150_000, 50_000)


async def test_run_process_reports_the_exit_code() -> None:
    output = await run_process([sys.executable, "-c", "raise SystemExit(3)"], 10.0)
    assert output.returncode == 3


async def test_run_process_with_a_missing_executable_raises_file_not_found(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError):
        await run_process([str(tmp_path / "nao-existe.exe")], 5.0)


# --- onde está o adb ----------------------------------------------------------------------------


def test_locate_adb_prefers_the_configured_file(tmp_path: Path) -> None:
    fake = tmp_path / "meu-adb.exe"
    fake.write_text("x")
    assert locate_adb(str(fake)) == fake


def test_a_wrong_configured_path_does_not_fall_back_to_the_search(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("shutil.which", lambda name: str(tmp_path / "adb"))
    assert locate_adb(str(tmp_path / "nao-existe")) is None


def test_locate_adb_searches_the_path_then_the_android_sdk(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("shutil.which", lambda name: None)
    assert locate_adb(None) is None
    sdk = tmp_path / "localappdata" / "Android" / "Sdk" / "platform-tools"
    sdk.mkdir(parents=True)
    exe = sdk / ("adb.exe" if sys.platform == "win32" else "adb")
    exe.write_text("x")
    assert locate_adb(None) == exe
    on_path = tmp_path / "bin-adb"
    monkeypatch.setattr("shutil.which", lambda name: str(on_path))
    assert locate_adb(None) == on_path


def test_locate_adb_finds_the_copy_the_installer_downloads(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("shutil.which", lambda name: None)
    base = tmp_path / "UniOver"
    tools = base / "tools" / "platform-tools"
    tools.mkdir(parents=True)
    exe = tools / ("adb.exe" if sys.platform == "win32" else "adb")
    exe.write_text("x")
    assert locate_adb(None, base) == exe


def test_locate_adb_finds_the_winget_package(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("shutil.which", lambda name: None)
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "local"))
    package = (
        tmp_path
        / "local"
        / "Microsoft"
        / "WinGet"
        / "Packages"
        / "Google.PlatformTools_Microsoft.Winget.Source_8wekyb3d8bbwe"
        / "platform-tools"
    )
    package.mkdir(parents=True)
    exe = package / ("adb.exe" if sys.platform == "win32" else "adb")
    exe.write_text("x")
    assert locate_adb(None, tmp_path / "sem-uniover") == exe


# --- religar o serviço do controle (vigia) -------------------------------------------------------

REMOTE_SERVICE = "com.google.android.tv.remote.service"
SHIELD = (
    f"dumpsys deviceidle whitelist +{REMOTE_SERVICE}",
    f"cmd appops set {REMOTE_SERVICE} RUN_ANY_IN_BACKGROUND allow",
    f"am set-standby-bucket {REMOTE_SERVICE} active",
)
START = (
    "am start-foreground-service -a com.android.athome.START_SERVICE "
    f"-n {REMOTE_SERVICE}/.RemoteService"
)


def restart_script(start_reply: AdbOutput | None = None) -> FakeAdbRunner:
    runner = authorized()
    for command in SHIELD:
        runner.script[shell(command)] = ok("")
    runner.script[shell(START)] = start_reply or ok("Starting service: Intent { act=x }\r\n")
    return runner


async def test_restart_remote_service_reconnects_then_shields_then_starts_it() -> None:
    runner = restart_script()
    adb = make(runner)
    await adb.restart_remote_service()
    assert runner.calls == [CONNECT, GET_STATE, *(shell(c) for c in (*SHIELD, START))]
    assert runner.executables == {str(ADB)}


async def test_restart_remote_service_does_not_trust_a_connection_from_before_a_reboot() -> None:
    runner = restart_script()
    adb = make(runner)
    await adb.connect()
    runner.calls.clear()
    await adb.restart_remote_service()
    assert runner.calls[:2] == [CONNECT, GET_STATE]


async def test_restart_remote_service_ignores_a_shield_that_fails_but_not_a_failed_start() -> None:
    runner = restart_script(ok("Error: Not found; no service started.\r\n"))
    runner.script[shell(SHIELD[1])] = ok("Unknown option: RUN_ANY_IN_BACKGROUND", returncode=255)
    with pytest.raises(AdbCommandFailed):
        await make(runner).restart_remote_service()
    assert runner.shell_commands() == [*SHIELD, START]


async def test_restart_remote_service_without_authorization_runs_no_shell_command() -> None:
    runner = FakeAdbRunner(
        {CONNECT: ok(f"failed to authenticate to {SERIAL}\r\n"), GET_STATE: ok("unauthorized")}
    )
    with pytest.raises(AdbUnauthorized):
        await make(runner).restart_remote_service()
    assert runner.shell_commands() == []


def unauthorized_runner() -> FakeAdbRunner:
    return FakeAdbRunner(
        {CONNECT: ok(f"failed to authenticate to {SERIAL}\r\n"), GET_STATE: ok("unauthorized")}
    )


@pytest.mark.parametrize("state", ["unauthorized", "device not found"])
async def test_restart_remote_service_never_reconnects_while_the_authorization_is_pending(
    state: str,
) -> None:
    runner = unauthorized_runner()
    adb = make(runner)
    with pytest.raises(AdbUnauthorized):
        await adb.connect()
    runner.calls.clear()
    runner.script[GET_STATE] = ok(state, returncode=1 if "not found" in state else 0)
    for _ in range(2):
        with pytest.raises(AdbUnauthorized):
            await adb.restart_remote_service()
    # Só se lê o estado: `adb connect` faria a TV mostrar o aviso "Permitir depuração USB".
    assert runner.calls == [GET_STATE, GET_STATE]
    assert runner.shell_commands() == []


async def test_restart_remote_service_resumes_once_the_owner_accepted_the_prompt() -> None:
    runner = restart_script()
    runner.script[CONNECT] = [
        ok(f"failed to authenticate to {SERIAL}\r\n"),
        ok(f"connected to {SERIAL}\r\n"),
    ]
    adb = make(runner)
    with pytest.raises(AdbUnauthorized):
        await adb.connect()
    runner.calls.clear()
    runner.script[GET_STATE] = ok("device\r\n")
    await adb.restart_remote_service()  # o dono aceitou na TV: `get-state` já diz `device`
    assert runner.calls[:3] == [GET_STATE, CONNECT, GET_STATE]
    assert runner.shell_commands() == [*SHIELD, START]


async def test_an_explicit_connect_still_reconnects_after_a_refusal() -> None:
    runner = unauthorized_runner()
    adb = make(runner)
    with pytest.raises(AdbUnauthorized):
        await adb.connect()
    runner.connected()
    await adb.connect()  # o caminho pedido pelo dono (partida do agente) continua conectando
    assert adb.connected
    assert runner.calls.count(CONNECT) == 2


async def test_a_deferred_disconnect_does_not_drop_a_connection_opened_meanwhile() -> None:
    runner = authorized()
    adb = make(runner)
    await adb.connect()
    await adb._lock.acquire()
    await adb.disconnect()  # a trava está ocupada: o `adb disconnect` fica agendado
    adb._connected = True  # outra abertura acontece antes dele
    adb._lock.release()
    task = adb._disconnect_task
    assert task is not None
    await task
    assert DISCONNECT not in runner.calls
    assert adb.connected


async def test_closing_the_adb_cancels_a_pending_deferred_disconnect() -> None:
    runner = authorized()
    adb = make(runner)
    await adb.connect()
    await adb._lock.acquire()
    await adb.disconnect()
    task = adb._disconnect_task
    assert task is not None
    await adb.aclose()
    assert task.cancelled()
    adb._lock.release()
    # O adiado foi cancelado, mas o encerramento esperou a trava só o prazo curto e desfez a
    # conexão não provada mesmo assim (o servidor do `adb` sobrevive ao agente e a religaria).
    assert runner.calls.count(DISCONNECT) == 1
