"""Permissão do ADB: quando o estado `offline` ou `unauthorized` é relido, e quando não.

As peças de mentira vêm de `support_tv_adb_permission.py`.
"""

import pytest

from uniover_agent.adapters.adb_authorization import NEEDS_USER, VERIFIED
from uniover_agent.ports import AdbUnauthorized, AdbUnreachable, user_initiated_adb

from .support_adb import DISCONNECT, GET_STATE, ok
from .support_tv_adb_permission import (
    DEVICE,
    GET_SERIAL,
    MAC,
    OFFLINE,
    PAIRING,
    PUT_TIMEOUT,
    SERIAL,
    UNAUTHORIZED,
    Home,
    instant,
    runner_with,
    watched,
)
from .support_tv_adb_permission import home as home  # noqa: PLC0414 - fixture


async def test_a_user_request_never_rereads_unauthorized_so_a_prompt_accepted_is_not_a_proof(
    home: Home,
) -> None:
    """Cenário A: `granted`, e no toque seguinte o aviso volta e a pessoa o aceita sem "Sempre"."""
    authorization = home.authorization()
    assert authorization.mark_granted(authorization.snapshot_key(), MAC)
    authorization.mark_timeout_disabled()
    authorization.note_serial(SERIAL)
    runner = runner_with(state=[UNAUTHORIZED, DEVICE])  # o aviso na tela, depois o OK da pessoa
    adb = home.adb(runner, sleep=instant, settle_seconds=3.0, **PAIRING)
    with user_initiated_adb(), pytest.raises(AdbUnauthorized):
        await adb.connect()
    assert runner.calls.count(GET_STATE) == 1  # nada de releitura: `unauthorized` vale na hora
    assert home.authorization().record.state == NEEDS_USER
    await watched(adb)  # a espera do aceite vê o `device` e regrava como `granted`
    record = home.authorization().record
    assert record.state == "granted"  # sem prova: ela fica para o toque seguinte
    assert GET_SERIAL in runner.calls  # o serial foi lido de novo (o `needs_user` o esqueceu)
    assert not home.authorization().keeps_channel(MAC)
    assert PUT_TIMEOUT in runner.calls  # o vencimento é refeito (não herdou o ajuste de antes)
    assert not adb.connected  # e a conexão não fica: o servidor do `adb` não a religa


async def test_a_verified_record_is_demoted_when_the_prompt_comes_back_inside_a_request(
    home: Home,
) -> None:
    """Cenário B: `verified` e a TV foi resetada: o aviso volta, aceito em segundos."""
    home.verify(settled=True)
    authorization = home.authorization()
    authorization.note_serial(SERIAL)
    runner = runner_with(state=[UNAUTHORIZED, DEVICE])
    adb = home.adb(runner, sleep=instant, settle_seconds=3.0, **PAIRING)
    with user_initiated_adb(), pytest.raises(AdbUnauthorized):
        await adb.connect()
    assert home.authorization().record.state == NEEDS_USER  # nunca segue `verified`
    await watched(adb)
    record = home.authorization().record
    assert record.state == "granted" and record.serial == SERIAL
    assert GET_SERIAL in runner.calls  # lido de verdade na TV, não herdado do registro velho
    assert PUT_TIMEOUT in runner.calls  # o passo do vencimento reabre
    assert not home.authorization().keeps_channel(MAC)
    assert not home.authorization().verified_for(MAC)  # nada conecta sozinho até a prova


async def test_a_user_request_rereads_a_passing_offline_on_a_granted_tv(home: Home) -> None:
    authorization = home.authorization()
    assert authorization.mark_granted(authorization.snapshot_key(), MAC)
    runner = runner_with(state=[OFFLINE, OFFLINE, DEVICE])  # a conexão ainda subia
    adb = home.adb(runner, sleep=instant, settle_seconds=3.0)
    with user_initiated_adb():
        await adb.connect()
    assert home.authorization().record.state == VERIFIED  # sem `unauthorized` visto: a prova segue


async def test_a_user_request_stops_rereading_offline_after_the_settle_time(home: Home) -> None:
    authorization = home.authorization()
    assert authorization.mark_granted(authorization.snapshot_key(), MAC)
    runner = runner_with(state=OFFLINE)
    adb = home.adb(runner, sleep=instant, settle_seconds=3.0)
    with user_initiated_adb(), pytest.raises(AdbUnreachable):
        await adb.connect()
    assert runner.calls.count(GET_STATE) == 1 + 6  # a leitura da conexão e 6 de 0,5 s


async def test_an_offline_that_turns_unauthorized_while_rereading_is_the_real_prompt(
    home: Home,
) -> None:
    authorization = home.authorization()
    assert authorization.mark_granted(authorization.snapshot_key(), MAC)
    runner = runner_with(state=[OFFLINE, UNAUTHORIZED])
    adb = home.adb(runner, sleep=instant, settle_seconds=3.0)
    with user_initiated_adb(), pytest.raises(AdbUnauthorized):
        await adb.connect()
    assert home.authorization().record.state == NEEDS_USER


async def test_the_first_ever_tap_does_not_wait_before_showing_the_prompt_message(
    home: Home,
) -> None:
    runner = runner_with(state=UNAUTHORIZED)  # sem permissão dada: o aviso na TV é real
    adb = home.adb(runner, sleep=instant, settle_seconds=3.0)
    with user_initiated_adb(), pytest.raises(AdbUnauthorized):
        await adb.connect()
    assert runner.calls.count(GET_STATE) == 1


async def test_an_automatic_offline_is_never_reread(home: Home) -> None:
    home.verify(settled=True)
    runner = runner_with(state=OFFLINE)
    adb = home.adb(runner, sleep=instant, settle_seconds=3.0)
    with pytest.raises(AdbUnreachable):
        await adb.connect()
    assert runner.calls.count(GET_STATE) == 1


async def test_an_automatic_unauthorized_ends_at_once_in_needs_user_and_a_disconnect(
    home: Home,
) -> None:
    home.verify(settled=True)
    runner = runner_with(state=UNAUTHORIZED)
    adb = home.adb(runner, sleep=instant, settle_seconds=3.0)
    with pytest.raises(AdbUnauthorized):
        await adb.connect()  # caminho automático, dentro da janela de presença
    assert runner.calls.count(GET_STATE) == 1  # nenhuma releitura
    assert home.authorization().record.state == NEEDS_USER
    assert DISCONNECT in runner.calls  # o servidor do `adb` não religa sozinho
    assert not adb.connected


async def test_a_user_request_rereads_authorizing_like_offline(home: Home) -> None:
    authorization = home.authorization()
    assert authorization.mark_granted(authorization.snapshot_key(), MAC)
    authorizing = ok("error: device authorizing\r\n", returncode=1)
    runner = runner_with(state=[authorizing, authorizing, DEVICE])
    adb = home.adb(runner, sleep=instant, settle_seconds=3.0)
    with user_initiated_adb():
        await adb.connect()
    assert runner.calls.count(GET_STATE) >= 3
    assert home.authorization().record.state == VERIFIED


async def test_an_automatic_authorizing_is_not_reread(home: Home) -> None:
    home.verify(settled=True)
    authorizing = ok("error: device connecting\r\n", returncode=1)
    runner = runner_with(state=authorizing)
    adb = home.adb(runner, sleep=instant, settle_seconds=3.0)
    with pytest.raises(AdbUnreachable):
        await adb.connect()
    assert runner.calls.count(GET_STATE) == 1
