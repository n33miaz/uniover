"""Permissão do ADB: a prova pede uma conexão nova dentro do pedido da pessoa.

As peças de mentira vêm de `support_tv_adb_permission.py`.
"""

import pytest

from uniover_agent.adapters.adb_authorization import NEEDS_USER, VERIFIED
from uniover_agent.ports import AdbUnauthorized, user_initiated_adb

from .support_adb import CONNECT, DISCONNECT, GET_STATE
from .support_tv_adb_permission import (
    DEVICE,
    ENDPOINT,
    FRESH,
    GET_SERIAL,
    KEY,
    MAC,
    OFFLINE,
    OTHER_MAC,
    PAIRING,
    PUT_TIMEOUT,
    REFUSED,
    SERIAL,
    STALE,
    UNAUTHORIZED,
    UNKNOWN,
    Home,
    fake_key,
    instant,
    runner_with,
    script_apps,
    watched,
)
from .support_tv_adb_permission import home as home  # noqa: PLC0414 - fixture
from .test_tv_adb import Clock

# Outros testes ainda importam estas peças por este módulo.
__all__ = [
    "DEVICE",
    "ENDPOINT",
    "FRESH",
    "GET_SERIAL",
    "KEY",
    "MAC",
    "OFFLINE",
    "OTHER_MAC",
    "PAIRING",
    "PUT_TIMEOUT",
    "REFUSED",
    "SERIAL",
    "STALE",
    "UNAUTHORIZED",
    "UNKNOWN",
    "Home",
    "fake_key",
    "home",
    "instant",
    "runner_with",
    "script_apps",
    "watched",
]


async def test_a_one_time_accept_during_the_first_connect_is_not_recorded_as_proven(
    home: Home,
) -> None:
    # A primeira conexão volta `device` porque a pessoa aceitou o aviso durante ela, sem marcar
    # "Sempre permitir"; a segunda, ainda no mesmo pedido, mostra que a TV não guardou nada.
    runner = runner_with(connect=[FRESH, FRESH], state=[DEVICE, UNAUTHORIZED])
    clock = Clock()
    adb = home.adb(runner, clock)
    with user_initiated_adb(), pytest.raises(AdbUnauthorized):
        await adb.connect()
    assert runner.calls[:5] == [CONNECT, GET_STATE, DISCONNECT, CONNECT, GET_STATE]
    assert home.authorization().record.state == NEEDS_USER
    assert PUT_TIMEOUT not in runner.calls  # nada foi dado como provado
    connects = runner.calls.count(CONNECT)
    for _ in range(3):
        clock.now += 31  # fora do bloqueio de 30 s: quem recusa é a trava, não a espera
        with pytest.raises(AdbUnauthorized):
            await adb.list_apps()
    assert runner.calls.count(CONNECT) == connects  # e nenhum aviso novo sem toque


async def test_two_connections_that_reach_device_inside_one_request_prove_the_grant(
    home: Home,
) -> None:
    runner = runner_with()
    with user_initiated_adb():
        await home.adb(runner).connect()
    assert runner.calls[:5] == [CONNECT, GET_STATE, DISCONNECT, CONNECT, GET_STATE]
    assert home.authorization().record.state == VERIFIED
    assert runner.calls.count(PUT_TIMEOUT) == 1


async def test_a_proven_grant_is_not_reproven_by_the_next_request(home: Home) -> None:
    home.verify()
    runner = runner_with()
    with user_initiated_adb():
        await home.adb(runner).connect()
    assert DISCONNECT not in runner.calls  # só uma conexão: já estava provada
    assert runner.calls.count(CONNECT) == 1


async def test_a_second_tap_right_after_accepting_still_proves_the_grant(home: Home) -> None:
    # O primeiro toque deixou o aviso na tela; a pessoa aceitou e tocou de novo dentro dos 30 s
    # do bloqueio: o caminho bloqueado vê `device`, mas a prova é neste toque (não num terceiro).
    runner = runner_with(connect=[REFUSED, FRESH], state=[UNKNOWN, DEVICE])
    script_apps(runner)
    adb = home.adb(runner)
    with user_initiated_adb(), pytest.raises(AdbUnauthorized):
        await adb.connect()
    runner.script[GET_STATE] = DEVICE
    with user_initiated_adb():
        await adb.list_apps()
    assert DISCONNECT in runner.calls
    assert runner.calls.count(CONNECT) == 2  # o toque que mostrou o aviso e a conexão nova da prova
    assert home.authorization().record.state == VERIFIED


async def test_a_second_connection_that_is_already_connected_does_not_prove_the_grant(
    home: Home,
) -> None:
    # O `disconnect` não derrubou o transporte: a segunda resposta é "already connected" + device.
    runner = runner_with(connect=[FRESH, STALE])
    with user_initiated_adb():
        await home.adb(runner).connect()  # serve ao canal, mas não prova nada
    record = home.authorization().record
    assert record.state == "granted"
    assert record.state != VERIFIED
    assert (
        runner.calls.count(PUT_TIMEOUT) == 1
    )  # o ajuste do vencimento segue sobre o transporte vivo
    home.active = True
    runner.script[GET_STATE] = UNKNOWN
    with pytest.raises(AdbUnauthorized):  # e nenhuma conexão sozinha com a permissão só `granted`
        await home.adb(runner).connect()
    assert runner.calls.count(CONNECT) == 2


async def test_a_serial_that_changed_is_re_recorded_after_a_real_proof_not_locked(
    home: Home,
) -> None:
    authorization = home.verify()
    authorization.note_serial("OUTRO-APARELHO")
    authorization.mark_timeout_disabled()
    runner = runner_with()
    adb = home.adb(runner)
    with user_initiated_adb():
        await adb.connect()  # o toque da pessoa: nada de `adb_unauthorized`
    record = home.authorization().record
    assert record.state == VERIFIED  # provada de novo, nunca `needs_user`
    assert record.serial == SERIAL  # a identidade nova foi anotada
    assert adb.connected
    # A prova foi refeita por dentro do toque: conexão, desconexão e conexão nova.
    assert runner.calls.count(CONNECT) == 2 and runner.calls.count(DISCONNECT) == 1
    assert runner.calls.count(PUT_TIMEOUT) == 1  # o ajuste do aparelho novo se refez


async def test_a_changed_serial_during_a_proof_is_re_recorded_in_the_same_call(
    home: Home,
) -> None:
    authorization = home.authorization()
    assert authorization.mark_granted(authorization.snapshot_key(), MAC)
    authorization.note_serial("OUTRO-APARELHO")
    runner = runner_with()
    with user_initiated_adb():
        await home.adb(runner).connect()
    assert home.authorization().record.state == VERIFIED
    assert home.authorization().record.serial == SERIAL
    assert runner.calls.count(CONNECT) == 1  # a conexão nova, sem aviso, já é a prova


async def test_without_a_mac_the_proof_completes_and_is_not_repeated_forever(home: Home) -> None:
    home.mac = ""  # a ARP não mostra a TV (VPN, outra sub-rede)
    runner = runner_with()
    adb = home.adb(runner)
    with user_initiated_adb():
        await adb.connect()
    record = home.authorization().record
    assert record.state == VERIFIED and record.mac == ""  # provado com o que dá para provar
    first = list(runner.calls)
    assert first.count(DISCONNECT) == 1 and first.count(CONNECT) == 2
    script_apps(runner)
    for _ in range(3):  # os toques seguintes não derrubam nem reabrem o ADB
        with user_initiated_adb():
            await adb.list_apps()
    assert runner.calls.count(DISCONNECT) == 1
    assert runner.calls.count(CONNECT) == 2


async def test_a_live_transport_is_proven_by_the_users_request(home: Home) -> None:
    runner = runner_with(connect=[STALE, FRESH])
    with user_initiated_adb():
        await home.adb(runner).connect()
    assert runner.calls[:5] == [CONNECT, GET_STATE, DISCONNECT, CONNECT, GET_STATE]
    assert home.authorization().record.state == VERIFIED


async def test_a_new_connection_after_a_grant_is_the_proof_without_a_reconnection(
    home: Home,
) -> None:
    authorization = home.authorization()
    assert authorization.mark_granted(authorization.snapshot_key(), MAC)
    runner = runner_with()
    with user_initiated_adb():
        await home.adb(runner).connect()
    assert runner.calls[:2] == [CONNECT, GET_STATE]
    assert DISCONNECT not in runner.calls
    assert home.authorization().record.state == VERIFIED


async def test_an_already_connected_transport_after_a_grant_still_needs_the_reconnection(
    home: Home,
) -> None:
    authorization = home.authorization()
    assert authorization.mark_granted(authorization.snapshot_key(), MAC)
    runner = runner_with(connect=[STALE, FRESH])
    with user_initiated_adb():
        await home.adb(runner).connect()
    assert runner.calls[:5] == [CONNECT, GET_STATE, DISCONNECT, CONNECT, GET_STATE]
    assert home.authorization().record.state == VERIFIED
