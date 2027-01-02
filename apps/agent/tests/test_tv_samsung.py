"""Samsung Tizen: keys, session and power state."""

import asyncio
import time

import pytest

from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.adapters.tv_samsung import (
    SAMSUNG_KEYS,
    SAMSUNG_OPTIONAL_KEYS,
    SamsungTvDriver,
)
from uniover_agent.core import (
    PowerOffResult,
    TvSessionManager,
)
from uniover_agent.core.tv.session import POWER_REPEAT_SECONDS
from uniover_agent.ports import TvUnreachable

from .support_tv_samsung import (
    FakeSamsungClient,
    factory,
    manager_for,
    power_off,
    power_on,
)


async def test_key_map_keeps_the_contract_names_out_of_the_samsung_socket() -> None:
    client = FakeSamsungClient()
    _, _, manager = manager_for(client)
    keys = ("UP", "OK", "BACK", "HOME", "VOLUME_UP", "NUM_7", "INPUT", "POWER")
    for key in keys:
        await manager.send_key(key)
    assert client.keys == [(SAMSUNG_KEYS[key], "Click") for key in keys]
    assert {"PLAY_PAUSE", "MEDIA_NEXT", "MEDIA_PREVIOUS"} <= SAMSUNG_KEYS.keys()


async def test_samsung_session_hibernates_and_opens_again_on_the_next_command() -> None:
    client = FakeSamsungClient()
    clock, _, manager = manager_for(client)
    await manager.send_key("HOME")
    clock.advance(10)
    assert await manager.hibernate_if_idle() is True
    await manager.send_key("BACK")
    assert (client.opens, client.closes, client.keys) == (
        2,
        1,
        [("KEY_HOME", "Click"), ("KEY_RETURN", "Click")],
    )


async def test_rest_power_state_is_published_and_power_is_not_sent_twice() -> None:
    client = FakeSamsungClient()
    clock, driver, manager = manager_for(client)
    saved: list[str] = []
    driver._save_token = saved.append
    await manager.send_key("POWER")
    await manager.send_key("POWER")
    assert manager.snapshot().power == "on"
    assert client.keys == [("KEY_POWER", "Click")]
    assert saved == ["token-novo"]
    clock.advance(POWER_REPEAT_SECONDS)
    await manager.send_key("POWER")
    assert client.keys == [("KEY_POWER", "Click"), ("KEY_POWER", "Click")]


async def test_model_comes_from_the_same_rest_read_as_power(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def info(_host: str) -> dict[str, object]:
        return {"device": {"type": "Samsung SmartTV", "modelName": "Q60", "PowerState": "on"}}

    monkeypatch.setattr("uniover_agent.adapters.tv_samsung.fetch_samsung_info", info)
    driver = SamsungTvDriver("192.0.2.1", None, "TV")
    assert await driver._read_power_and_identity() is True
    assert driver.hardware == ("Samsung", "Q60")


async def test_standby_reported_by_rest_becomes_power_off() -> None:
    client = FakeSamsungClient()
    clock = FakeClock()
    driver = SamsungTvDriver(
        "192.168.0.11", "token-anterior", "UniOver", factory=factory(client), fetch_power=power_off
    )
    manager = TvSessionManager(clock, driver)
    await manager.wake()
    assert manager.snapshot().power == "off"


async def test_samsung_declares_only_keys_it_can_send() -> None:
    assert set(SAMSUNG_OPTIONAL_KEYS) <= SAMSUNG_KEYS.keys()
    client = FakeSamsungClient()
    _, _, manager = manager_for(client)
    for key in ("GUIDE", "BLUE", "SUBTITLE", "E_MANUAL"):
        await manager.send_key(key)
    assert [key for key, _ in client.keys] == [
        "KEY_GUIDE",
        "KEY_CYAN",
        "KEY_CAPTION",
        "KEY_EMANUAL",
    ]


async def test_samsung_websocket_timeout_does_not_block_the_event_loop() -> None:
    class SlowSamsungClient(FakeSamsungClient):
        def send_key(
            self,
            key: str,
            times: int = 1,
            key_press_delay: float | None = None,
            cmd: str = "Click",
        ) -> None:
            del key, times, key_press_delay, cmd
            time.sleep(0.1)

    client = SlowSamsungClient()

    driver = SamsungTvDriver(
        "192.168.0.11",
        "token-anterior",
        "UniOver",
        factory=factory(client),
        fetch_power=power_on,
        ws_timeout_seconds=0.01,
    )
    await driver.connect()
    started = time.monotonic()
    with pytest.raises(TvUnreachable, match="canal da TV Samsung"):
        await driver.send_key("HOME")
    assert time.monotonic() - started < 0.08
    await asyncio.sleep(0.11)


async def test_read_power_asks_the_tv_again_instead_of_reusing_the_reading_from_connect() -> None:
    readings = iter([True, False])

    async def fetch(host: str) -> bool | None:
        del host
        return next(readings)

    client = FakeSamsungClient()
    driver = SamsungTvDriver(
        "192.168.0.11", "token", "UniOver", factory=factory(client), fetch_power=fetch
    )
    seen: list[bool] = []
    driver.on_power(seen.append)
    await driver.connect()
    assert seen == [True]
    assert await driver.read_power() is False


async def test_power_off_on_a_samsung_tv_in_standby_sends_no_key() -> None:
    # A sessão abriu com a TV ligada, mas ela entrou em espera depois: a leitura nova manda.
    states = iter([True, False])

    async def fetch(host: str) -> bool | None:
        del host
        return next(states)

    client = FakeSamsungClient()
    driver = SamsungTvDriver(
        "192.168.0.11", "token", "UniOver", factory=factory(client), fetch_power=fetch
    )
    manager = TvSessionManager(FakeClock(), driver, power_reader=driver.read_power)
    assert await manager.power_off() is PowerOffResult.ALREADY_OFF
    assert client.keys == []
