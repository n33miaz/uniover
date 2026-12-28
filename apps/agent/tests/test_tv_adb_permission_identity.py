"""Identidade da TV: só se conecta a quem já provou ser a TV anotada; nada sozinho.

Nenhum teste roda o `adb` nem toca a pasta `.android` real: a chave, a pasta de instalação e o MAC
são de mentira, e o processo é o `FakeAdbRunner`.
"""

from pathlib import Path

import pytest

from uniover_agent.adapters.adb_authorization import NEEDS_USER, VERIFIED
from uniover_agent.core import Command, UserActivity, tv_presence_handler
from uniover_agent.ports import AdbDeviceChanged, AdbIdle, AdbUnauthorized, AdbUnreachable

from .support_adb import CONNECT, GET_STATE
from .test_tv_adb import Clock
from .test_tv_adb_permission import (
    DEVICE,
    OTHER_MAC,
    REFUSED,
    UNKNOWN,
    Home,
    runner_with,
    script_apps,
)


@pytest.fixture
def home(tmp_path: Path) -> Home:
    house = Home(tmp_path)
    house.write_key()
    return house


# --- a identidade da TV: sem prova desta TV, nenhuma conexão sozinha ------------------------------


async def test_without_a_record_the_agent_never_connects_by_itself(home: Home) -> None:
    runner = runner_with(state=UNKNOWN)
    with pytest.raises(AdbUnauthorized):
        await home.adb(runner).connect()
    assert runner.calls == [GET_STATE]  # só leitura: nenhum `adb connect`, nenhum aviso na TV


async def test_a_record_for_another_address_and_another_device_never_connects(
    home: Home,
) -> None:
    home.verify()
    home.mac = OTHER_MAC  # o `tv_host` mudou e quem responde nele não é a TV anotada
    runner = runner_with(state=UNKNOWN)
    other = home.authorization("192.168.1.99:5555")
    with pytest.raises(AdbDeviceChanged):
        await home.adb(runner, authorization=other).connect()
    assert runner.calls == [GET_STATE]


async def test_another_device_at_the_same_address_never_connects(home: Home) -> None:
    home.verify()
    home.mac = OTHER_MAC  # o IP foi parar em outro aparelho
    runner = runner_with(state=UNKNOWN)
    with pytest.raises(AdbDeviceChanged):
        await home.adb(runner).connect()
    assert CONNECT not in runner.calls


async def test_a_tv_that_does_not_answer_on_the_network_is_unreachable_without_any_adb_call(
    home: Home,
) -> None:
    home.verify()
    home.mac = None
    runner = runner_with()
    with pytest.raises(AdbUnreachable):
        await home.adb(runner).connect()
    assert runner.calls == []


async def test_a_proven_permission_for_this_tv_lets_the_agent_reconnect(home: Home) -> None:
    home.verify()
    runner = runner_with()
    await home.adb(runner).connect()
    assert runner.calls == [CONNECT, GET_STATE]


async def test_after_a_reset_nothing_connects_at_startup_or_while_idle(home: Home) -> None:
    home.verify()  # a TV foi restaurada de fábrica: o registro em disco já não vale
    home.active = False  # partida, vigia, tarefas de fundo: ninguém usa a TV pelo app
    runner = runner_with(connect=REFUSED, state=UNKNOWN)
    clock = Clock()
    adb = home.adb(runner, clock)
    for seconds in (0, 31, 600, 90000):
        clock.now = seconds
        with pytest.raises(AdbIdle):
            await adb.connect()
        with pytest.raises(AdbIdle):
            await adb.list_apps()
    restarted = home.adb(runner, clock)
    with pytest.raises(AdbIdle):
        await restarted.connect()  # a partida do agente
    assert CONNECT not in runner.calls  # nenhum aviso na TV sem ninguém diante dela
    assert home.authorization().record.state == VERIFIED  # ocioso não invalida nada


async def test_after_a_reset_only_the_use_of_the_tv_costs_one_attempt_and_then_none(
    home: Home,
) -> None:
    home.verify()
    runner = runner_with(connect=REFUSED, state=UNKNOWN)
    clock = Clock()
    adb = home.adb(runner, clock)
    home.active = True  # o sinal de presença acabou de chegar
    with pytest.raises(AdbUnauthorized):
        await adb.connect()  # a única tentativa: a pessoa está diante da TV e vê o aviso
    assert runner.calls.count(CONNECT) == 1
    assert home.authorization().record.state == NEEDS_USER  # gravado: sobrevive ao reinício
    for seconds in (5, 31, 600, 90000):
        clock.now = seconds
        with pytest.raises(AdbUnauthorized):
            await adb.list_apps()
        with pytest.raises(AdbUnauthorized):
            await adb.connect()
    with pytest.raises(AdbUnauthorized):
        await home.adb(runner, clock).connect()  # reinício, ainda com o app em uso
    assert runner.calls.count(CONNECT) == 1


async def test_an_idle_agent_still_uses_a_transport_that_is_already_open(home: Home) -> None:
    home.verify(settled=True)
    home.active = False
    runner = runner_with(state=DEVICE)
    script_apps(runner)
    adb = home.adb(runner)
    assert await adb.list_apps() == []  # servido pelo transporte vivo, sem `adb connect`
    assert CONNECT not in runner.calls


async def test_idle_agent_gets_an_error_that_does_not_blame_the_tv(home: Home) -> None:
    home.verify()
    home.active = False
    runner = runner_with(state=UNKNOWN)
    with pytest.raises(AdbIdle, match="alguém usa a TV pelo app") as caught:
        await home.adb(runner).connect()
    # Código próprio: o app não diz "a TV ainda não deu a permissão" a uma TV que já deu.
    assert caught.value.code == "adb_idle"


async def test_the_user_activity_window_decides_if_a_connection_may_open() -> None:
    now = [0.0]
    activity = UserActivity(lambda: now[0])
    assert not activity.recent()  # ninguém usou ainda
    activity.touch()
    now[0] = 59.9
    assert activity.recent()
    now[0] = 60.1
    assert not activity.recent()
    activity.touch()
    assert activity.recent()


async def test_only_the_presence_signal_counts_as_use_of_the_tv() -> None:
    now = [0.0]
    activity = UserActivity(lambda: now[0])
    presence = tv_presence_handler(activity)

    result = await presence(Command("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8ea1", "tv.presence.v1", {}))

    assert result.status.value == "ok"
    assert activity.recent()
    now[0] = 61.0
    assert not activity.recent()  # a janela é de 60 s
