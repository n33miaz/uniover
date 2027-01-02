"""Permissão do ADB: a TV no endereço (porta, ARP e MAC) antes de qualquer conexão.

As peças de mentira vêm de `support_tv_adb_permission.py`.
"""

from pathlib import Path

import pytest

from uniover_agent.adapters import adb_authorization as adb_authorization_module
from uniover_agent.adapters.adb_authorization import VERIFIED, resolve_tv_mac
from uniover_agent.ports import (
    AdbDeviceChanged,
    AdbIdentityUnconfirmed,
    AdbIdle,
    user_initiated_adb,
)

from .support_adb import CONNECT, DISCONNECT, HOST
from .support_tv_adb_permission import (
    FRESH,
    MAC,
    OTHER_MAC,
    PUT_TIMEOUT,
    SERIAL,
    UNKNOWN,
    Home,
    runner_with,
)
from .support_tv_adb_permission import home as home  # noqa: PLC0414 - fixture


async def test_a_tv_that_answers_the_port_but_not_the_arp_is_not_called_unreachable(
    home: Home,
) -> None:
    home.verify()
    home.mac = ""  # porta aberta, a ARP não mostra o aparelho (VPN, outra sub-rede)
    runner = runner_with(state=UNKNOWN)
    adb = home.adb(runner)
    for _ in range(2):  # sem bloqueio de 30 s: cada chamada reavalia
        with pytest.raises(AdbIdentityUnconfirmed, match="qual aparelho responde") as caught:
            await adb.connect()
        assert caught.value.code == "adb_identity"  # não é falta de uso: código próprio
        assert not isinstance(caught.value, AdbIdle)
    assert CONNECT not in runner.calls
    assert adb._failures.error is None


async def test_resolve_tv_mac_tells_a_closed_port_from_an_unknown_mac(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def closed(host: str, port: int, wait: float) -> bool:
        return False

    async def opened(host: str, port: int, wait: float) -> bool:
        return True

    async def no_mac(host: str) -> str | None:
        return None

    async def some_mac(host: str) -> str | None:
        return MAC

    monkeypatch.setattr(adb_authorization_module, "tcp_open", closed)
    assert await resolve_tv_mac(HOST, 5555) is None
    monkeypatch.setattr(adb_authorization_module, "tcp_open", opened)
    monkeypatch.setattr(adb_authorization_module, "arp_mac", no_mac)
    assert await resolve_tv_mac(HOST, 5555) == ""
    monkeypatch.setattr(adb_authorization_module, "arp_mac", some_mac)
    assert await resolve_tv_mac(HOST, 5555) == MAC


async def test_the_mac_is_read_once_per_connect_operation(home: Home, tmp_path: Path) -> None:
    home.verify()
    await home.adb(runner_with()).connect()  # automático
    assert home.reads == 1
    other = Home(tmp_path / "outra")
    other.write_key()
    with user_initiated_adb():
        await other.adb(runner_with(connect=[FRESH, FRESH])).connect()  # toque com prova
    assert other.reads == 1


async def test_a_users_request_never_connects_to_another_device_at_the_address(
    home: Home,
) -> None:
    # O IP foi parar em outro aparelho (o MAC não é o da TV com permissão): nem a pedido da pessoa o
    # agente conecta, senão o aviso do ADB apareceria na tela de quem não é a TV.
    authorization = home.authorization()
    assert authorization.mark_granted(authorization.snapshot_key(), MAC)
    home.mac = OTHER_MAC
    runner = runner_with(connect=[FRESH, FRESH])
    with user_initiated_adb(), pytest.raises(AdbDeviceChanged):
        await home.adb(runner).connect()
    assert runner.calls == []
    assert home.authorization().record.state == "granted"  # e o registro não foi mexido


async def test_an_empty_arp_read_on_a_tap_does_not_overwrite_the_mac_or_drop_the_setup(
    home: Home,
) -> None:
    authorization = home.verify()
    authorization.note_serial(SERIAL)
    authorization.mark_timeout_disabled()
    home.mac = ""  # a ARP veio vazia neste toque
    runner = runner_with()
    with user_initiated_adb():
        await home.adb(runner).connect()
    record = home.authorization().record
    assert record.mac == MAC  # o MAC lido não foi apagado
    assert record.timeout_disabled and record.serial == SERIAL  # nem o ajuste nem o serial
    assert record.state == VERIFIED
    assert DISCONNECT not in runner.calls  # e nenhuma prova refeita
    assert PUT_TIMEOUT not in runner.calls
