"""Openings of the TV session that nobody is waiting on, or that never return."""

import asyncio

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTvRemote
from uniover_agent.core import TV_UNREACHABLE, SessionState, TvSessionError, TvSessionManager

from .support_tv_session import Rig, state_of


async def test_an_unattended_reopening_is_not_use_and_does_not_look_like_an_opening() -> None:
    rig = Rig()
    opened: list[float] = []
    rig.manager.on_session_opened(opened.append)
    reads: list[int] = []

    async def read_volume() -> int | None:
        reads.append(1)
        return 10

    rig.manager.set_volume_reader(read_volume)
    await rig.manager.wake()
    await rig.manager.settle()
    assert (len(opened), len(reads)) == (1, 1)
    rig.clock.advance(400)
    assert await rig.manager.hibernate_if_idle() is True

    await rig.manager.reopen_unattended()
    await rig.manager.settle()
    assert state_of(rig.manager) is SessionState.HOT
    assert rig.remote.keys == []
    assert (len(opened), len(reads)) == (1, 1)  # nem limpeza, nem leitura de volume
    # Não renovou a hibernação: no primeiro conferir já volta a dormir.
    assert await rig.manager.hibernate_if_idle() is True


async def test_an_unattended_reopening_does_not_retry_after_the_tv_dropped_it() -> None:
    rig = Rig()
    await rig.manager.reopen_unattended()
    assert rig.remote.connects == 1
    rig.remote.drop()
    await rig.manager.settle()
    connects = rig.remote.connects
    await rig.manager.reopen_unattended()
    assert rig.remote.connects == connects  # a TV a derrubou sozinha: espera o próximo uso
    await rig.manager.wake()  # um uso de verdade volta a abrir
    assert state_of(rig.manager) is SessionState.HOT


async def test_the_remote_drop_check_waits_for_the_last_overlapping_operation() -> None:
    rig = Rig()
    rig.manager.expect_remote_drop()
    rig.manager.expect_remote_drop()
    rig.manager.settle_remote_drop()  # a primeira acabou, a outra ainda mexe na TV
    assert rig.repairs == 0
    rig.manager.settle_remote_drop()
    assert rig.repairs == 1
    rig.manager.settle_remote_drop()  # sem pedido em aberto: nada
    assert rig.repairs == 1


class HangingRemote(FakeTvRemote):
    async def connect(self) -> None:
        self.connects += 1
        await asyncio.Event().wait()


async def test_an_opening_that_never_returns_ends_as_offline_and_frees_the_lock() -> None:
    clock = FakeClock()
    remote = HangingRemote()
    manager = TvSessionManager(clock, remote, warm_timeout_seconds=0.05)
    with pytest.raises(TvSessionError) as caught:
        await manager.wake()
    assert caught.value.code == TV_UNREACHABLE
    assert manager.offline  # entrou na espera crescente
    assert not manager._lock.locked()
    assert state_of(manager) is SessionState.HIBERNATING
    with pytest.raises(TvSessionError):
        await manager.wake()
    assert remote.connects == 1  # a espera crescente evitou nova tentativa na hora
