"""Permissão do ADB: a espera do aceite e o toque que vem depois dela.

As peças de mentira vêm de `support_tv_adb_permission.py`.
"""

import asyncio

import pytest

from uniover_agent.adapters.adb_authorization import NEEDS_USER, VERIFIED
from uniover_agent.adapters.tv_adb_parsing import AdbOutput
from uniover_agent.ports import AdbUnauthorized, is_user_initiated, user_initiated_adb

from .support_adb import CONNECT, DISCONNECT, GET_STATE
from .support_tv_adb_permission import (
    DEVICE,
    GET_SERIAL,
    MAC,
    PAIRING,
    PUT_TIMEOUT,
    REFUSED,
    SERIAL,
    UNAUTHORIZED,
    UNKNOWN,
    Home,
    instant,
    runner_with,
    script_apps,
    watched,
)
from .support_tv_adb_permission import home as home  # noqa: PLC0414 - fixture
from .test_tv_adb import Clock


async def test_the_accept_watch_ends_with_its_window_and_never_runs_after_it(home: Home) -> None:
    clock = Clock()

    async def slow(seconds: float) -> None:
        del seconds
        clock.now += 100  # cada espera passa da janela de 90 s
        await asyncio.sleep(0)

    runner = runner_with(state=[UNAUTHORIZED, DEVICE])  # o aceite só chegaria depois da janela
    adb = home.adb(runner, clock, sleep=slow, pairing_watch_seconds=90.0, pairing_poll_seconds=3.0)
    with user_initiated_adb(), pytest.raises(AdbUnauthorized):
        await adb.connect()
    await watched(adb)
    # Nem `get-state` nem shell depois da janela; só o `disconnect` que desfaz a conexão sem aceite.
    assert runner.calls == [CONNECT, GET_STATE, DISCONNECT]
    assert home.authorization().record.state == NEEDS_USER


async def test_the_accept_watch_lives_only_in_memory(home: Home) -> None:
    forever = asyncio.Event()

    async def never(seconds: float) -> None:
        del seconds
        await forever.wait()

    runner = runner_with(state=UNAUTHORIZED)
    adb = home.adb(runner, sleep=never, **PAIRING)
    with user_initiated_adb(), pytest.raises(AdbUnauthorized):
        await adb.connect()
    task = adb._acceptance.task
    assert task is not None and not task.done()
    await adb.aclose()  # o encerramento do agente cancela a espera
    assert task.cancelled()
    restarted = home.adb(runner_with(), **PAIRING)  # o reinício não a retoma
    assert restarted._acceptance.task is None


async def test_after_the_grant_a_dropped_transport_is_not_reopened_by_the_agent(
    home: Home,
) -> None:
    runner = runner_with(state=[UNAUTHORIZED, DEVICE])
    clock = Clock()
    adb = home.adb(runner, clock, sleep=instant, **PAIRING)
    with user_initiated_adb(), pytest.raises(AdbUnauthorized):
        await adb.connect()
    await watched(adb)  # em `granted` a espera já desfez a conexão (o transporte caiu de verdade)
    assert not adb.connected
    runner.script[GET_STATE] = UNKNOWN
    for _ in range(3):
        clock.now += 31  # fora do bloqueio de 30 s: quem recusa é a trava, não a espera
        with pytest.raises(AdbUnauthorized):
            await adb.list_apps()
    assert runner.calls.count(CONNECT) == 1  # concedida mas não provada: só um pedido prova
    await adb.aclose()


async def test_an_accept_without_always_allow_prompts_again_only_on_the_next_tap(
    home: Home,
) -> None:
    runner = runner_with(state=[UNAUTHORIZED, DEVICE])
    adb = home.adb(runner, sleep=instant, **PAIRING)
    with user_initiated_adb(), pytest.raises(AdbUnauthorized):
        await adb.connect()
    await watched(adb)
    assert runner.calls.count(CONNECT) == 1  # nenhum aviso novo sem toque
    runner.script[CONNECT] = REFUSED  # o toque seguinte: a TV pede de novo
    runner.script[GET_STATE] = UNAUTHORIZED
    with user_initiated_adb(), pytest.raises(AdbUnauthorized):
        await adb.list_apps()
    assert home.authorization().record.state == NEEDS_USER
    connects = runner.calls.count(CONNECT)
    for _ in range(3):
        with pytest.raises(AdbUnauthorized):
            await adb.list_apps()
    assert runner.calls.count(CONNECT) == connects
    await adb.aclose()


async def test_the_next_tap_proves_the_grant_with_a_fresh_connection(home: Home) -> None:
    runner = runner_with(state=[UNAUTHORIZED, DEVICE])
    adb = home.adb(runner, sleep=instant, **PAIRING)
    with user_initiated_adb(), pytest.raises(AdbUnauthorized):
        await adb.connect()
    await watched(adb)
    script_apps(runner)
    before = len(runner.calls)
    with user_initiated_adb():
        await adb.list_apps()  # o toque seguinte: a espera já desfez a conexão do `granted`
    assert runner.calls[before : before + 3] == [
        CONNECT,  # nova (a espera desfez a conexão do `granted`), `device` sem aviso: já é a prova
        GET_STATE,
        GET_SERIAL,  # o serial anotado se confere dentro do toque
    ]
    assert DISCONNECT not in runner.calls[before:]  # nenhuma reconexão a mais
    assert home.authorization().record.state == VERIFIED
    await adb.disconnect()  # hibernação: com a permissão provada o canal fica
    assert adb.connected
    adb._connected = False  # a TV foi para o standby e o transporte caiu
    await adb.list_apps()  # provada: o agente reconecta sozinho
    assert runner.calls.count(CONNECT) == 3
    await adb.aclose()


async def test_the_watch_records_the_grant_without_connecting_or_disconnecting(home: Home) -> None:
    runner = runner_with(state=[UNAUTHORIZED, UNAUTHORIZED, DEVICE])
    adb = home.adb(runner, sleep=instant, **PAIRING)
    with user_initiated_adb(), pytest.raises(AdbUnauthorized):
        await adb.connect()  # o toque: o aviso aparece na TV
    assert runner.calls == [CONNECT, GET_STATE]
    await watched(adb)
    record = home.authorization().record
    assert record.state == "granted"  # aceita, ainda não provada
    assert record.timeout_disabled  # desligado já na mesma sessão, sobre o transporte vivo
    assert record.serial == SERIAL
    assert record.mac == MAC
    assert runner.calls.count(CONNECT) == 1
    # A espera nunca desconecta enquanto espera; ao terminar em `granted` desfaz a conexão.
    assert runner.calls.index(PUT_TIMEOUT) < runner.calls.index(DISCONNECT)
    assert runner.calls[-1] == DISCONNECT
    assert not adb.connected
    await adb.aclose()


async def test_the_watch_task_never_holds_the_user_marker(home: Home) -> None:
    seen: list[bool] = []

    def spy() -> AdbOutput:
        seen.append(is_user_initiated())
        return UNAUTHORIZED

    runner = runner_with(state=[UNAUTHORIZED, spy, DEVICE])
    adb = home.adb(runner, sleep=instant, **PAIRING)
    with user_initiated_adb(), pytest.raises(AdbUnauthorized):
        await adb.connect()
    await watched(adb)
    assert seen == [False]
    await adb.aclose()
