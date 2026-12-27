"""When the TV session stays open, and what it tells the caller when it cannot open."""

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTvRemote
from uniover_agent.core import (
    TV_NOT_PAIRED,
    SessionState,
    TvSessionError,
    TvSessionManager,
)
from uniover_agent.ports import TvNotPaired


async def test_only_an_idle_session_that_nobody_holds_hibernates() -> None:
    clock, remote = FakeClock(), FakeTvRemote()
    manager = TvSessionManager(clock, remote, hibernate_seconds=60)
    await manager.wake()

    assert await manager.hibernate_if_idle() is False
    clock.advance(60)
    manager.set_keep_hot(True)
    assert await manager.hibernate_if_idle() is False
    assert (manager.state, remote.disconnects) == (SessionState.HOT, 0)

    manager.set_keep_hot(False)
    assert await manager.hibernate_if_idle() is True
    assert await manager.hibernate_if_idle() is False
    assert (manager.state, remote.disconnects) == (SessionState.HIBERNATING, 1)


async def test_a_tv_that_is_not_paired_says_how_to_pair_it() -> None:
    remote = FakeTvRemote()
    remote.connect_errors = [TvNotPaired("refused")] * 5
    manager = TvSessionManager(FakeClock(), remote)

    with pytest.raises(TvSessionError) as raised:
        await manager.send_key("HOME")

    assert raised.value.code == TV_NOT_PAIRED
    assert "a TV ainda não foi pareada; rode `uniover-agent tv-pair`" in str(raised.value)
