"""Permissão do ADB: o passo que desliga o vencimento de 7 dias.

As peças de mentira vêm de `support_tv_adb_permission.py`.
"""

from uniover_agent.adapters.adb_authorization import MAX_TIMEOUT_ATTEMPTS
from uniover_agent.ports import user_initiated_adb

from .support_adb import ok
from .support_tv_adb_permission import (
    GET_TIMEOUT,
    PUT_TIMEOUT,
    Home,
    fake_key,
    runner_with,
    script_apps,
)
from .support_tv_adb_permission import home as home  # noqa: PLC0414 - fixture


async def test_after_a_reset_the_new_grant_runs_the_timeout_step_again(home: Home) -> None:
    first = home.verify()
    first.mark_timeout_disabled()
    first.mark_needs_permission()
    runner = runner_with()
    with user_initiated_adb():
        await home.adb(runner).connect()  # a pessoa tocou e a TV, já sem o ajuste, aceitou
    assert runner.calls.count(PUT_TIMEOUT) == 1
    assert home.authorization().record.timeout_disabled


async def test_timeouts_and_dropped_transports_do_not_spend_the_timeout_attempts(
    home: Home,
) -> None:
    runner = runner_with()
    runner.script[PUT_TIMEOUT] = TimeoutError()  # a TV lenta: nenhuma resposta dela
    adb = home.adb(runner)
    for _ in range(MAX_TIMEOUT_ATTEMPTS + 3):
        with user_initiated_adb():
            await adb.connect()
    record = home.authorization().record
    assert record.timeout_attempts == 0
    assert home.authorization().timeout_step_pending()
    runner.script[PUT_TIMEOUT] = ok("")  # a TV volta a responder: o ajuste enfim acontece
    with user_initiated_adb():
        await adb.connect()
    assert home.authorization().record.timeout_disabled


async def test_only_the_tvs_own_refusal_spends_an_attempt(home: Home) -> None:
    runner = runner_with()
    runner.script[GET_TIMEOUT] = ok("604800000\r\n")
    adb = home.adb(runner)
    for _ in range(MAX_TIMEOUT_ATTEMPTS):
        with user_initiated_adb():
            await adb.connect()
    assert home.authorization().record.timeout_attempts == MAX_TIMEOUT_ATTEMPTS
    assert not home.authorization().timeout_step_pending()


async def test_a_new_key_does_not_inherit_the_timeout_done_for_the_old_one(home: Home) -> None:
    first = home.verify()
    first.mark_timeout_disabled()
    home.write_key(fake_key("nova"))
    runner = runner_with()
    with user_initiated_adb():
        await home.adb(runner).connect()
    assert runner.calls.count(PUT_TIMEOUT) == 1
    assert home.authorization().record.timeout_disabled


async def test_a_tv_that_keeps_the_timeout_is_tried_a_few_times_and_then_left_alone(
    home: Home,
) -> None:
    runner = runner_with()
    runner.script[GET_TIMEOUT] = ok("604800000\r\n")  # a TV não aceitou o 0
    adb = home.adb(runner)
    for _ in range(MAX_TIMEOUT_ATTEMPTS + 3):
        with user_initiated_adb():
            await adb.connect()
    assert runner.calls.count(PUT_TIMEOUT) == MAX_TIMEOUT_ATTEMPTS
    assert not home.authorization().record.timeout_disabled


async def test_the_timeout_is_disabled_once_after_a_user_request(home: Home) -> None:
    runner = runner_with()
    adb = home.adb(runner)
    with user_initiated_adb():
        await adb.connect()
    assert runner.calls.count(PUT_TIMEOUT) == 1
    assert runner.calls.index(GET_TIMEOUT) > runner.calls.index(PUT_TIMEOUT)
    assert home.authorization().record.timeout_disabled
    with user_initiated_adb():
        await adb.connect()
        await home.adb(runner).connect()
    assert runner.calls.count(PUT_TIMEOUT) == 1


async def test_the_timeout_step_never_runs_on_an_automatic_connect(home: Home) -> None:
    home.verify()
    runner = runner_with()
    await home.adb(runner).connect()
    assert PUT_TIMEOUT not in runner.calls
    assert home.authorization().timeout_step_pending()


async def test_the_timeout_step_runs_when_the_channel_was_already_open(home: Home) -> None:
    home.verify()
    runner = runner_with()
    script_apps(runner)
    adb = home.adb(runner)
    await adb.connect()  # sozinho: sem o passo
    assert PUT_TIMEOUT not in runner.calls
    with user_initiated_adb():
        await adb.list_apps()
    assert runner.calls.count(PUT_TIMEOUT) == 1
