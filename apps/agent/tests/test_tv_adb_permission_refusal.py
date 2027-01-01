"""Permissão do ADB: recusa da TV, rebaixamento do registro e transporte que sobrou.

As peças de mentira vêm de `support_tv_adb_permission.py`.
"""

import pytest

from uniover_agent.adapters.adb_authorization import NEEDS_USER
from uniover_agent.adapters.tv_adb_parsing import AdbOutput
from uniover_agent.ports import AdbUnauthorized, user_initiated_adb

from .support_adb import CONNECT, DISCONNECT
from .support_tv_adb_permission import (
    DEVICE,
    MAC,
    OFFLINE,
    REFUSED,
    UNAUTHORIZED,
    UNKNOWN,
    Home,
    runner_with,
    script_apps,
    watched,
)
from .support_tv_adb_permission import home as home  # noqa: PLC0414 - fixture
from .test_tv_adb import Clock


async def test_a_lock_refusal_and_the_watchdog_never_demote_the_record(home: Home) -> None:
    authorization = home.authorization()
    assert authorization.mark_granted(authorization.snapshot_key(), MAC)
    authorization.mark_timeout_disabled()
    runner = runner_with(state=UNKNOWN)  # a TV desligada: o `get-state` não a conhece
    adb = home.adb(runner)
    with pytest.raises(AdbUnauthorized):
        await adb.list_apps()  # recusa da trava (só `granted`), não da TV
    with pytest.raises(AdbUnauthorized):
        await adb.restart_remote_service()  # o vigia vendo a TV desligada
    record = home.authorization().record
    assert record.state == "granted"  # nada de `needs_user`
    assert record.timeout_disabled  # e o ajuste do vencimento não se perdeu
    assert CONNECT not in runner.calls


async def test_only_an_explicit_refusal_by_the_tv_demotes_the_record(home: Home) -> None:
    home.verify()
    runner = runner_with(connect=REFUSED, state=UNKNOWN)
    with pytest.raises(AdbUnauthorized):
        await home.adb(runner).connect()  # automático, na janela de presença: a TV recusou
    assert home.authorization().record.state == NEEDS_USER


async def test_an_unproven_live_transport_seen_outside_a_request_is_undone(home: Home) -> None:
    runner = runner_with(connect=REFUSED, state=DEVICE)
    adb = home.adb(runner)
    with user_initiated_adb(), pytest.raises(AdbUnauthorized):
        await adb.connect()
    await watched(adb)
    runner.calls.clear()
    with pytest.raises(AdbUnauthorized):
        await adb.list_apps()  # sobra de um "Permitir" de uma vez só: o agente não a adota
    assert CONNECT not in runner.calls
    assert runner.calls.count(DISCONNECT) == 1  # e o servidor do `adb` não a religa
    assert home.authorization().record.state == NEEDS_USER  # nada virou permissão


async def test_a_proven_live_transport_left_open_is_adopted_without_connecting(home: Home) -> None:
    home.verify(settled=True)
    home.active = False  # ninguém usa a TV pelo app: não conectaria, mas o canal aberto serve
    runner = runner_with(state=DEVICE)
    adb = home.adb(runner)
    script_apps(runner)
    assert await adb.list_apps() == []
    assert CONNECT not in runner.calls and DISCONNECT not in runner.calls


@pytest.mark.parametrize("state", [UNAUTHORIZED, OFFLINE])
async def test_a_refused_transport_left_from_before_is_undone_at_startup(
    home: Home, state: AdbOutput
) -> None:
    home.verify()
    authorization = home.authorization()
    authorization.mark_needs_permission()  # a TV pediu o aviso de novo
    runner = runner_with(state=state)
    with pytest.raises(AdbUnauthorized):
        await home.adb(runner, authorization=authorization).connect()  # a partida do agente
    assert CONNECT not in runner.calls
    assert runner.calls.count(DISCONNECT) == 1


async def test_a_user_request_may_connect_but_a_failed_one_closes_the_door_again(
    home: Home,
) -> None:
    runner = runner_with(connect=REFUSED, state=UNKNOWN)
    clock = Clock()
    adb = home.adb(runner, clock)
    with user_initiated_adb(), pytest.raises(AdbUnauthorized):
        await adb.connect()
    for _ in range(3):
        clock.now += 31  # fora do bloqueio de 30 s: quem recusa é a trava, não a espera
        with pytest.raises(AdbUnauthorized):
            await adb.list_apps()
    assert runner.calls.count(CONNECT) == 1
