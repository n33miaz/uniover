"""A conexão do ADB depois do pedido: o que não foi provado se desfaz; o canal provado fica.

Cobre o fim do pedido, a hibernação por ociosidade, a revogação pela TV e o encerramento do agente.
As peças de mentira vêm de `test_tv_adb_permission.py`.
"""

import asyncio
from pathlib import Path

import pytest

from uniover_agent.adapters.adb_authorization import NEEDS_USER, VERIFIED
from uniover_agent.core import Command, CommandResult, ResultStatus, user_initiated
from uniover_agent.ports import AdbUnauthorized, AdbUnreachable, user_initiated_adb

from .support_adb import CONNECT, DISCONNECT, shell
from .test_tv_adb import Clock
from .test_tv_adb_permission import (
    DEVICE,
    ENDPOINT,
    FRESH,
    OFFLINE,
    OTHER_MAC,
    PAIRING,
    PUT_TIMEOUT,
    REFUSED,
    STALE,
    UNAUTHORIZED,
    UNKNOWN,
    Home,
    instant,
    runner_with,
    script_apps,
    watched,
)


@pytest.fixture
def home(tmp_path: Path) -> Home:
    house = Home(tmp_path)
    house.write_key()
    return house


async def test_the_accept_wait_running_out_undoes_the_connection(home: Home) -> None:
    clock = Clock()

    async def slow(seconds: float) -> None:
        del seconds
        clock.now += 100
        await asyncio.sleep(0)

    runner = runner_with(state=UNAUTHORIZED)  # o aviso nunca é aceito
    adb = home.adb(runner, clock, sleep=slow, pairing_watch_seconds=90.0, pairing_poll_seconds=3.0)
    with user_initiated_adb() as request, pytest.raises(AdbUnauthorized):
        await adb.connect()
    await watched(adb)
    await request.finish()
    assert runner.calls[-1] == DISCONNECT  # o servidor do `adb` não fica com a conexão para religar
    assert not adb.connected


async def test_a_refusal_in_a_users_request_undoes_the_connection(home: Home) -> None:
    runner = runner_with(connect=REFUSED, state=UNKNOWN)
    adb = home.adb(runner, sleep=instant, **PAIRING)
    with user_initiated_adb() as request, pytest.raises(AdbUnauthorized):
        await adb.connect()
    await watched(adb)
    await request.finish()
    assert DISCONNECT in runner.calls


async def test_a_refusal_on_an_automatic_path_undoes_the_connection_at_once(home: Home) -> None:
    home.verify()  # a TV foi restaurada de fábrica
    runner = runner_with(connect=REFUSED, state=UNKNOWN)
    with pytest.raises(AdbUnauthorized):
        await home.adb(runner).connect()
    assert runner.calls == [CONNECT, DISCONNECT]


async def test_stopping_at_granted_undoes_the_connection(home: Home) -> None:
    runner = runner_with(state=[UNAUTHORIZED, DEVICE])
    adb = home.adb(runner, sleep=instant, **PAIRING)
    with user_initiated_adb() as request, pytest.raises(AdbUnauthorized):
        await adb.connect()
    await watched(adb)
    await request.finish()
    assert home.authorization().record.state == "granted"
    assert runner.calls.index(PUT_TIMEOUT) < runner.calls.index(
        DISCONNECT
    )  # ajuste antes de soltar
    assert runner.calls[-1] == DISCONNECT
    assert not adb.connected


async def test_a_users_request_that_ends_unproven_undoes_the_connection(home: Home) -> None:
    runner = runner_with(connect=[FRESH, STALE])  # a segunda "already connected": não prova
    adb = home.adb(runner)
    with user_initiated_adb() as request:
        await adb.connect()
        assert adb.connected  # o pedido usa a conexão enquanto roda
    await request.finish()
    assert home.authorization().record.state == "granted"
    assert runner.calls[-1] == DISCONNECT
    assert not adb.connected


async def test_a_users_request_that_ends_proven_keeps_the_connection(home: Home) -> None:
    runner = runner_with()
    adb = home.adb(runner)
    with user_initiated_adb() as request:
        await adb.connect()
    await request.finish()
    assert home.authorization().record.state == VERIFIED
    assert runner.calls.count(DISCONNECT) == 1  # só o da prova, nenhum no fim
    assert adb.connected


async def test_the_handler_wrapper_finishes_the_request_before_answering(home: Home) -> None:
    runner = runner_with(connect=[FRESH, STALE])
    adb = home.adb(runner)

    async def inner(command: Command) -> CommandResult:
        await adb.connect()
        return CommandResult(command.id, ResultStatus.OK)

    command = Command("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8ea1", "tv.apps.refresh.v1", {})
    await user_initiated(inner)(command)
    assert runner.calls[-1] == DISCONNECT


async def test_hibernation_keeps_a_proven_channel_attached(home: Home) -> None:
    home.verify(settled=True)
    runner = runner_with()
    adb = home.adb(runner)
    await adb.connect()  # automático, na janela de presença
    runner.calls.clear()
    await adb.disconnect()  # a hibernação por ociosidade da sessão
    assert runner.calls == []  # nada de `adb disconnect`
    assert adb.connected
    script_apps(runner)
    home.active = False  # fora da janela de presença
    assert await adb.list_apps() == []  # as funções automáticas seguem funcionando
    assert CONNECT not in runner.calls


async def test_hibernation_disconnects_a_channel_that_is_not_proven(home: Home) -> None:
    runner = runner_with(connect=[FRESH, STALE])
    adb = home.adb(runner)
    with user_initiated_adb():
        await adb.connect()  # `granted`, sem prova
    runner.calls.clear()
    await adb.disconnect()
    assert runner.calls == [DISCONNECT]
    assert not adb.connected


async def test_hibernation_disconnects_when_the_tv_is_not_the_proven_one(home: Home) -> None:
    home.verify()
    runner = runner_with()
    adb = home.adb(runner)
    await adb.connect()
    home.mac = OTHER_MAC  # outro aparelho no mesmo endereço
    runner.calls.clear()
    await adb.disconnect()
    assert runner.calls == [DISCONNECT]


async def test_a_kept_channel_that_the_tv_revokes_is_disconnected(home: Home) -> None:
    home.verify(settled=True)
    runner = runner_with()
    adb = home.adb(runner)
    await adb.connect()
    await adb.disconnect()  # hibernação: a permissão está provada, o canal fica
    assert adb.connected
    runner.calls.clear()
    # O dono revogou as autorizações na TV: o próximo comando automático recebe `unauthorized`.
    runner.script[shell("grep MemAvailable /proc/meminfo")] = UNAUTHORIZED
    with pytest.raises(AdbUnauthorized):
        await adb.memory_available_mb()
    assert DISCONNECT in runner.calls  # o servidor do `adb` não religa (e não abre o aviso)
    assert CONNECT not in runner.calls
    assert not adb.connected
    assert home.authorization().record.state == NEEDS_USER


async def test_a_kept_channel_that_goes_offline_stays_for_a_proven_tv(home: Home) -> None:
    home.verify(settled=True)
    runner = runner_with()
    adb = home.adb(runner)
    await adb.connect()
    runner.calls.clear()
    runner.script[shell("grep MemAvailable /proc/meminfo")] = OFFLINE
    with pytest.raises(AdbUnreachable):
        await adb.memory_available_mb()
    assert DISCONNECT not in runner.calls  # TV desligada: o servidor religa sem aviso


async def test_an_unproven_transport_that_goes_offline_is_undone_outside_a_request(
    home: Home,
) -> None:
    runner = runner_with(connect=[FRESH, STALE])
    adb = home.adb(runner)
    with user_initiated_adb():
        await adb.connect()  # `granted`, sem prova
    runner.script[shell("grep MemAvailable /proc/meminfo")] = OFFLINE
    runner.calls.clear()
    with pytest.raises(AdbUnreachable):
        await adb.memory_available_mb()
    assert DISCONNECT in runner.calls


async def test_a_kept_channel_that_is_revoked_during_an_apk_copy_is_disconnected(
    home: Home, tmp_path: Path
) -> None:
    home.verify()
    runner = runner_with()
    adb = home.adb(runner)
    await adb.connect()
    runner.calls.clear()
    remote = "/data/app/com.exemplo.tv-1/base.apk"
    target = tmp_path / "a.apk"
    runner.script[("-s", ENDPOINT, "pull", remote, str(target))] = UNAUTHORIZED
    with pytest.raises(AdbUnauthorized):
        await adb.pull_apk(remote, target)
    assert DISCONNECT in runner.calls


async def test_closing_the_agent_undoes_an_unproven_connection_and_keeps_a_proven_one(
    home: Home, tmp_path: Path
) -> None:
    runner = runner_with(connect=[FRESH, STALE])
    adb = home.adb(runner)
    with user_initiated_adb():
        await adb.connect()  # sem prova
    runner.calls.clear()
    await adb.aclose()
    assert runner.calls == [DISCONNECT]
    other = Home(tmp_path / "outra")
    other.write_key()
    other.verify(settled=True)
    kept = runner_with()
    adb2 = other.adb(kept)
    await adb2.connect()
    kept.calls.clear()
    await adb2.aclose()
    assert kept.calls == []  # provada: fica


async def test_hibernation_disconnect_survives_a_hung_mac_probe(
    home: Home, monkeypatch: pytest.MonkeyPatch
) -> None:
    runner = runner_with(connect=[FRESH, STALE])
    adb = home.adb(runner)
    with user_initiated_adb():
        await adb.connect()  # `granted`, sem prova
    runner.calls.clear()

    async def hung() -> str | None:
        await asyncio.sleep(30)
        return None

    monkeypatch.setattr(adb, "_mac_resolver", hung)
    monkeypatch.setattr("uniover_agent.adapters.tv_adb._STAY_CHECK_SECONDS", 0.05)
    await asyncio.wait_for(adb.disconnect(), 1)  # sem confirmar a identidade, o canal se desfaz
    assert runner.calls == [DISCONNECT]


async def test_the_hibernation_deadline_does_not_leave_the_channel_open(home: Home) -> None:
    runner = runner_with(connect=[FRESH, STALE])
    adb = home.adb(runner)
    with user_initiated_adb():
        await adb.connect()
    runner.calls.clear()
    runner.delay = 0.2  # o `adb disconnect` demora mais que o prazo de quem chamou
    with pytest.raises(TimeoutError):
        await asyncio.wait_for(adb.disconnect(), 0.05)
    await asyncio.sleep(0.4)
    assert runner.calls == [DISCONNECT]  # o desfazer seguiu por conta própria
    assert not adb.connected


async def test_hibernation_disconnects_a_verified_channel_while_the_expiry_is_still_on(
    home: Home,
) -> None:
    home.verify()  # provada, mas o vencimento de 7 dias não foi desligado
    runner = runner_with()
    adb = home.adb(runner)
    await adb.connect()
    runner.calls.clear()
    await adb.disconnect()
    assert runner.calls == [DISCONNECT]  # a TV ainda pode revogar a chave: o canal não fica
    assert not adb.connected
