"""O serial da TV: s\u00f3 se l\u00ea dentro de um pedido da pessoa.

A chave, a pasta de instala\u00e7\u00e3o e o MAC s\u00e3o de mentira, e o processo
\u00e9 o `FakeAdbRunner`.
"""

from pathlib import Path

import pytest

from uniover_agent.adapters.adb_authorization import VERIFIED
from uniover_agent.ports import user_initiated_adb

from .support_adb import CONNECT, DISCONNECT, GET_STATE
from .test_tv_adb_permission import (
    GET_SERIAL,
    MAC,
    OTHER_MAC,
    SERIAL,
    STALE,
    Home,
    runner_with,
)


@pytest.fixture
def home(tmp_path: Path) -> Home:
    house = Home(tmp_path)
    house.write_key()
    return house


# --- o serial: s\u00f3 se l\u00ea dentro de um pedido da pessoa ---


async def test_an_automatic_connect_never_runs_a_shell_even_with_a_recorded_serial(
    home: Home,
) -> None:
    authorization = home.verify()
    authorization.note_serial(SERIAL)
    runner = runner_with()
    await home.adb(runner).connect()  # autom\u00e1tico, com a TV em uso pelo app
    assert runner.calls == [CONNECT, GET_STATE]
    assert runner.shell_commands() == []  # nenhum shell em caminho autom\u00e1tico


async def test_a_users_request_checks_the_recorded_serial(home: Home) -> None:
    authorization = home.verify()
    authorization.note_serial(SERIAL)
    runner = runner_with()
    with user_initiated_adb():
        await home.adb(runner).connect()
    assert GET_SERIAL in runner.calls
    assert home.authorization().record.state == VERIFIED


async def test_an_automatic_connect_never_redoes_the_connection_even_if_the_mac_flips(
    home: Home,
) -> None:
    home.verify()
    answers = iter([MAC, OTHER_MAC])  # a segunda consulta \u00e0 ARP volta diferente (corrida)

    async def flaky() -> str | None:
        return next(answers, OTHER_MAC)

    home.resolve = flaky  # type: ignore[method-assign]
    runner = runner_with(connect=STALE)
    await home.adb(runner).connect()
    assert DISCONNECT not in runner.calls  # s\u00f3 um pedido da pessoa desconecta e reconecta
    assert runner.calls.count(CONNECT) == 1


def test_a_grant_without_a_mac_is_recorded_but_never_allows_automatic_connects(
    home: Home, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level("WARNING"):
        authorization = home.verify(mac="")
    assert "MAC" in caplog.text
    assert not authorization.verified_for("")
    assert not authorization.verified_for(MAC)
