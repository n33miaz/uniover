"""Key sending, extra channels and closing of the TV session."""

import asyncio
from collections.abc import Callable

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTvChannel, FakeTvRemote
from uniover_agent.core import (
    TV_UNREACHABLE,
    SessionState,
    TvSessionError,
    TvSessionManager,
    TvState,
)
from uniover_agent.ports import TvUnreachable

from .support_tv_session import Rig, state_of


class FlakyRemote(FakeTvRemote):
    """Perde o canal uma vez no momento do envio (a tecla é descartada)."""

    def __init__(self) -> None:
        super().__init__()
        self.failures = 1

    async def send_key(
        self, key: str, direction: str = "SHORT", *, before_send: Callable[[], None] | None = None
    ) -> None:
        if self.failures:
            self.failures -= 1
            self._connected = False
            raise TvUnreachable("canal fechado")
        await super().send_key(key, direction, before_send=before_send)


async def test_key_is_retried_once_when_the_channel_drops_during_the_send() -> None:
    clock, remote = FakeClock(), FlakyRemote()
    manager = TvSessionManager(clock, remote)
    await manager.send_key("HOME")
    assert remote.keys == ["HOME"]
    assert remote.connects == 2


async def test_key_fails_with_tv_unreachable_when_the_retry_also_fails() -> None:
    clock, remote = FakeClock(), FlakyRemote()
    remote.failures = 2
    manager = TvSessionManager(clock, remote)
    with pytest.raises(TvSessionError) as caught:
        await manager.send_key("HOME")
    assert caught.value.code == TV_UNREACHABLE
    await manager.settle()


async def test_link_goes_through_the_session() -> None:
    rig = Rig()
    await rig.manager.launch_link("https://www.youtube.com/watch?v=x")
    assert rig.remote.links == ["https://www.youtube.com/watch?v=x"]


async def test_extra_channels_open_and_close_with_the_session() -> None:
    rig = Rig()
    adb = FakeTvChannel()
    rig.manager.add_channel(adb)
    await rig.manager.wake()
    assert adb.connected
    rig.clock.advance(300)
    await rig.manager.hibernate_if_idle()
    assert adb.disconnects == 1
    assert not adb.connected


async def test_deferred_optional_channel_never_delays_remote_keys() -> None:
    rig = Rig()
    adb = FakeTvChannel()
    rig.manager.add_channel(adb, connect_on_warm=False)

    await rig.manager.send_key("HOME")
    assert rig.remote.keys == ["HOME"]
    assert adb.connects == 0

    await adb.connect()
    rig.clock.advance(300)
    await rig.manager.hibernate_if_idle()
    assert adb.disconnects == 1


def test_required_channel_cannot_be_deferred() -> None:
    rig = Rig()
    with pytest.raises(ValueError, match="canal obrigatório"):
        rig.manager.add_channel(FakeTvChannel(), required=True, connect_on_warm=False)


async def test_optional_channel_failure_does_not_block_the_remote() -> None:
    rig = Rig()
    adb = FakeTvChannel()
    adb.connect_error = TvUnreachable("adb fora")
    rig.manager.add_channel(adb)
    await rig.manager.send_key("HOME")
    assert state_of(rig.manager) is SessionState.HOT
    assert rig.remote.keys == ["HOME"]


async def test_required_channel_failure_counts_as_a_failed_attempt() -> None:
    rig = Rig()
    adb = FakeTvChannel()
    adb.connect_error = TvUnreachable("adb fora")
    rig.manager.add_channel(adb, required=True)
    with pytest.raises(TvSessionError):
        await rig.manager.wake()
    assert rig.remote.connects == 4
    # O canal já aberto (o remoto) é fechado a cada tentativa que falha.
    assert not rig.remote.connected


async def test_watch_loop_hibernates_an_idle_session() -> None:
    rig = Rig()
    await rig.manager.wake()
    watcher = asyncio.create_task(rig.manager.watch())
    for _ in range(300):
        await asyncio.sleep(0)
    watcher.cancel()
    await asyncio.gather(watcher, return_exceptions=True)
    assert state_of(rig.manager) is SessionState.HIBERNATING
    assert rig.clock.monotonic() >= 300


async def test_aclose_closes_the_channels() -> None:
    rig = Rig()
    await rig.manager.wake()
    await rig.manager.aclose()
    assert not rig.remote.connected
    assert state_of(rig.manager) is SessionState.HIBERNATING
    assert rig.manager.snapshot().connection == "hibernating"


async def test_aclose_keeps_the_repairing_state() -> None:
    rig = Rig()
    rig.manager.mark_repairing()
    await rig.manager.aclose()
    assert state_of(rig.manager) is SessionState.REPAIRING


async def test_a_listener_that_raises_does_not_stop_the_others() -> None:
    rig = Rig()

    def broken(state: TvState) -> None:
        raise RuntimeError("ouvinte quebrado")

    rig.manager.subscribe(broken)
    await rig.manager.wake()
    assert rig.states[-1].connection == "hot"


async def test_unexpected_error_while_opening_does_not_leave_the_session_warming() -> None:
    rig = Rig()
    rig.remote.connect_errors = [RuntimeError("defeito inesperado")]
    with pytest.raises(RuntimeError):
        await rig.manager.wake()
    assert state_of(rig.manager) is SessionState.HIBERNATING
    await rig.manager.wake()  # a próxima tentativa segue normalmente
    assert state_of(rig.manager) is SessionState.HOT
