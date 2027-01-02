"""The Samsung TV only prompts while a phone is on the waiting screen (a live lease).

A fake TV counts the prompts it would have shown. No test touches the real vault, the network or a
TV.
"""

import asyncio
import threading
from typing import Any

import pytest
from samsungtvws import exceptions as samsung_exceptions

from uniover_agent.adapters.fakes import FakeClock, FakeSecretStore, FakeTransport
from uniover_agent.adapters.tv_samsung import SamsungAwaitingPermission, SamsungTvDriver
from uniover_agent.adapters.tv_samsung_pairing import pair_samsung_tv
from uniover_agent.composition import tv as tv_module
from uniover_agent.composition.samsung_tokens import samsung_token_name
from uniover_agent.composition.tv import TvSetup, build_tv, samsung_permission_key, tv_pair
from uniover_agent.config import Settings
from uniover_agent.core import Command, EnvelopeFactory, EnvelopeGate
from uniover_agent.core.domain import ResultStatus
from uniover_agent.core.tv.session import TV_PERMISSION_NEEDED, TvSessionError
from uniover_agent.ports import TvUnreachable

from .support import AGENT_ID
from .support_tv_samsung import FakeSamsungClient

HOST = "192.168.0.11"
REQUEST = "tv.permission.request.v1"
LEASE = "tv.permission.lease.v1"


class FakeTv:
    """A TV that may have forgotten the token. Each opening that reaches a TV that forgot it
    shows one prompt; `mode` says how that prompt ends."""

    def __init__(self, *, forgot: bool, mode: str = "silent", power: bool | None = True) -> None:
        self.forgot = forgot
        self.mode = mode
        self.power = power
        self.prompts = 0
        self.opens = 0
        # The TV answers the handshake and holds the opening until the client gives up.
        self.hold = False
        # Tells the request that the TV took it.
        self.asked: Any = lambda: None
        self.clients: list[Any] = []
        self.started = threading.Event()
        self.clock = FakeClock()

    def factory(self, host: str, token: str | None, name: str) -> FakeSamsungClient:
        del host, name
        tv = self

        class Client(FakeSamsungClient):
            reached = False

            def __init__(self) -> None:
                super().__init__(token)
                self.gone = threading.Event()

            def open(self) -> object:
                tv.opens += 1
                if tv.mode == "no port":
                    raise TimeoutError  # the TCP connection itself: nothing reached the TV
                self.reached = True
                tv.started.set()
                tv.asked()
                if tv.hold and not tv.forgot:
                    self.gone.wait(5)
                    raise ConnectionAbortedError
                if not tv.forgot:
                    return super().open()
                tv.prompts += 1
                if tv.mode == "accept":
                    tv.forgot = False
                    return super().open()
                if tv.mode == "block":
                    self.gone.wait(5)
                    raise ConnectionAbortedError
                if tv.mode == "closed":
                    raise samsung_exceptions.ConnectionFailure({"event": "ms.channel.timeOut"})
                if tv.mode == "slow":
                    raise SamsungAwaitingPermission(self.resume)
                raise SamsungAwaitingPermission

            def resume(self, seconds: float) -> None:
                del seconds
                tv.forgot = False

            def close(self) -> None:
                self.gone.set()
                super().close()

        client = Client()
        self.clients.append(client)
        return client

    async def read_power(self, host: str) -> bool | None:
        del host
        return self.power


def build(
    monkeypatch: pytest.MonkeyPatch,
    tv: FakeTv,
    store: FakeSecretStore,
    drivers: list[SamsungTvDriver] | None = None,
) -> TvSetup:
    real = SamsungTvDriver

    def make(*args: Any, **kwargs: Any) -> SamsungTvDriver:
        driver = real(*args, **kwargs, factory=tv.factory, fetch_power=tv.read_power)
        if drivers is not None:
            drivers.append(driver)
        monkeypatch.setattr(driver, "unavailable", available)
        return driver

    async def alive() -> bool:
        return True

    async def available() -> None:
        return None

    async def pair(host: str, name: str, **kwargs: Any) -> str:
        loop, asked = asyncio.get_running_loop(), kwargs["asked"]
        tv.asked = lambda: loop.call_soon_threadsafe(asked)
        return await pair_samsung_tv(host, name, factory=tv.factory, **kwargs)

    monkeypatch.setattr(tv_module, "SamsungTvDriver", make)
    monkeypatch.setattr(tv_module, "build_liveness", lambda *_a, **_k: alive)
    monkeypatch.setattr(tv_module, "pair_samsung_tv", pair)
    transport = FakeTransport()
    transport._connected = True
    setup = build_tv(
        Settings(tv_kind="samsung", tv_host=HOST, tv_name="sala"),
        tv.clock,
        transport,
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), tv.clock),
        store,
    )
    assert setup is not None
    return setup


def stored(*, marked: bool, mark: str = "needed") -> FakeSecretStore:
    store = FakeSecretStore()
    store.set(samsung_token_name("sala"), "guardado")
    if marked:
        store.set(samsung_permission_key("sala"), mark)
    return store


async def wake(setup: TvSetup) -> str | None:
    try:
        await setup.manager.wake()
    except TvSessionError as exc:
        return exc.code
    finally:
        await setup.manager.settle()
    return None


async def stop(setup: TvSetup) -> None:
    for close in setup.closers:
        await close()
    await setup.manager.aclose()


async def lease(setup: TvSetup, seconds: int = 30, lease_id: str = "tela") -> None:
    result = await setup.handlers[LEASE](
        Command("l", LEASE, {"leaseId": lease_id, "seconds": seconds})
    )
    assert result.status is ResultStatus.OK


async def request(setup: TvSetup) -> Any:
    result = await setup.handlers[REQUEST](Command("r", REQUEST, {}))
    await asyncio.sleep(0.05)
    await asyncio.sleep(0.05)
    return result


async def test_a_marked_tv_is_never_opened_at_start_nor_when_it_returns(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tv = FakeTv(forgot=True)
    setup = build(monkeypatch, tv, stored(marked=True))
    setup.manager.note_probe("reachable")
    await setup.manager.settle()
    assert await wake(setup) == TV_PERMISSION_NEEDED
    for _ in range(3):
        setup.manager.note_probe("unreachable")
        setup.manager.note_probe("reachable")
        await setup.manager.settle()
    assert (tv.opens, tv.prompts) == (0, 0)
    await stop(setup)


async def test_24_simulated_hours_of_probes_open_nothing_on_a_marked_tv(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tv = FakeTv(forgot=True)
    setup = build(monkeypatch, tv, stored(marked=True))
    for minute in range(24 * 60):
        tv.clock.advance(60)
        setup.manager.note_probe("reachable" if minute % 7 else "standby")
        if minute % 100 == 0:
            await setup.manager.settle()
            await wake(setup)
    await setup.manager.settle()
    assert (tv.opens, tv.prompts) == (0, 0)
    await stop(setup)


@pytest.mark.parametrize("mode", ["silent", "closed", "slow"])
async def test_a_forgotten_token_gives_at_most_one_opening(
    monkeypatch: pytest.MonkeyPatch, mode: str
) -> None:
    tv = FakeTv(forgot=True, mode="silent" if mode == "slow" else mode)
    store = stored(marked=False)
    setup = build(monkeypatch, tv, store)
    assert await wake(setup) == TV_PERMISSION_NEEDED
    assert store.get(samsung_permission_key("sala")) is not None
    for _ in range(4):
        await wake(setup)
        setup.manager.note_probe("standby")
        setup.manager.note_probe("reachable")
        await setup.manager.settle()
    assert (tv.opens, tv.prompts) == (1, 1)
    await stop(setup)
    # After a restart the mark in the vault keeps the TV alone.
    again = build(monkeypatch, tv, store)
    for _ in range(3):
        await wake(again)
    assert (tv.opens, tv.prompts) == (1, 1)
    await stop(again)


async def test_a_cancelled_opening_after_the_handshake_is_marked_and_not_repeated(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tv = FakeTv(forgot=True, mode="block")
    store = stored(marked=False)
    drivers: list[SamsungTvDriver] = []
    setup = build(monkeypatch, tv, store, drivers)
    task = asyncio.get_running_loop().create_task(drivers[0].connect())
    assert await asyncio.to_thread(tv.started.wait, 5)
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    assert store.get(samsung_permission_key("sala")) is not None
    await stop(setup)
    again = build(monkeypatch, tv, store)
    await wake(again)
    assert (tv.opens, tv.prompts) == (1, 1)
    await stop(again)


async def cancel_after_handshake(tv: FakeTv, driver: SamsungTvDriver) -> None:
    tv.started.clear()
    task = asyncio.get_running_loop().create_task(driver.connect())
    assert await asyncio.to_thread(tv.started.wait, 5)
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


async def test_a_cancelled_opening_with_a_token_that_opened_is_not_marked(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tv = FakeTv(forgot=False)
    store = stored(marked=False)
    drivers: list[SamsungTvDriver] = []
    setup = build(monkeypatch, tv, store, drivers)
    await drivers[0].connect()
    await drivers[0].disconnect()
    # The session is swapped (or the agent stops) while the next opening is past the handshake:
    # the token opened minutes ago, so the TV shows no prompt and nothing asks the phone for one.
    tv.hold = True
    await cancel_after_handshake(tv, drivers[0])
    assert store.get(samsung_permission_key("sala")) is None
    assert drivers[0].permission_needed is False
    tv.hold = False
    await drivers[0].connect()
    assert tv.prompts == 0
    await stop(setup)


async def test_a_second_cancelled_opening_without_a_new_good_one_is_marked(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The token opened once, then the TV forgot it: the free pass covers one cancelled opening
    # only, so a TV that really shows the prompt is never opened again without a phone.
    tv = FakeTv(forgot=False)
    store = stored(marked=False)
    drivers: list[SamsungTvDriver] = []
    setup = build(monkeypatch, tv, store, drivers)
    await drivers[0].connect()
    await drivers[0].disconnect()
    tv.forgot, tv.mode = True, "block"
    await cancel_after_handshake(tv, drivers[0])
    assert store.get(samsung_permission_key("sala")) is None
    await cancel_after_handshake(tv, drivers[0])
    assert store.get(samsung_permission_key("sala")) is not None
    assert tv.prompts == 2
    await wake(setup)
    assert tv.prompts == 2
    await stop(setup)


async def test_a_tv_in_standby_is_not_marked(monkeypatch: pytest.MonkeyPatch) -> None:
    tv = FakeTv(forgot=True, power=False)
    store = stored(marked=False)
    setup = build(monkeypatch, tv, store)
    await wake(setup)
    assert store.get(samsung_permission_key("sala")) is None
    await stop(setup)


async def test_a_tv_whose_port_is_not_up_yet_is_not_marked_and_recovers_alone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tv = FakeTv(forgot=False, mode="no port")
    store = stored(marked=False)
    drivers: list[SamsungTvDriver] = []
    setup = build(monkeypatch, tv, store, drivers)
    with pytest.raises(TvUnreachable):
        await drivers[0].connect()
    assert store.get(samsung_permission_key("sala")) is None
    tv.mode = "silent"
    await drivers[0].connect()
    assert tv.prompts == 0
    await stop(setup)


async def test_one_prompt_with_a_lease_and_a_request(monkeypatch: pytest.MonkeyPatch) -> None:
    tv = FakeTv(forgot=True, mode="accept")
    store = stored(marked=True)
    setup = build(monkeypatch, tv, store)
    await lease(setup)
    result = await request(setup)
    assert result.status is ResultStatus.OK
    await asyncio.sleep(0.2)
    assert tv.prompts == 1
    assert store.get(samsung_permission_key("sala")) is None
    await stop(setup)


async def test_a_request_without_a_lease_is_refused_and_the_tv_is_untouched(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tv = FakeTv(forgot=True, mode="accept")
    store = stored(marked=True)
    setup = build(monkeypatch, tv, store)
    result = await request(setup)
    assert result.status is ResultStatus.REJECTED
    assert result.code == "permission_screen_required"
    assert (tv.opens, tv.prompts, len(tv.clients)) == (0, 0, 0)
    assert store.get(samsung_permission_key("sala")) is not None
    await stop(setup)


@pytest.mark.parametrize("ending", ["close", "expiry"])
async def test_the_end_of_the_lease_closes_the_pending_connection(
    monkeypatch: pytest.MonkeyPatch, ending: str
) -> None:
    tv = FakeTv(forgot=True, mode="block")
    store = stored(marked=True)
    setup = build(monkeypatch, tv, store)
    await lease(setup, 20)
    await request(setup)
    assert await asyncio.to_thread(tv.started.wait, 5)
    client = tv.clients[-1]
    assert not client.gone.is_set()
    if ending == "close":
        await lease(setup, 0)
    else:
        tv.clock.advance(31)
        assert setup.leases is not None
        setup.leases.expire()
    await asyncio.sleep(0.2)
    assert client.gone.is_set()
    assert store.get(samsung_permission_key("sala")) is not None
    assert tv.prompts == 1
    await stop(setup)


async def test_a_slow_waking_tv_recovers_alone_on_the_same_connection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tv = FakeTv(forgot=True, mode="slow")
    store = stored(marked=False)
    setup = build(monkeypatch, tv, store)
    await wake(setup)
    for _ in range(40):
        await asyncio.sleep(0.05)
        if store.get(samsung_permission_key("sala")) is None:
            break
    await setup.manager.settle()
    assert store.get(samsung_permission_key("sala")) is None
    assert tv.prompts == 1
    await stop(setup)


async def test_the_terminal_pairing_of_samsung_never_contacts_the_tv(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tv = FakeTv(forgot=True)
    store = FakeSecretStore()
    build(monkeypatch, tv, store)
    code = await tv_pair(
        Settings(tv_kind="samsung", tv_host=HOST, tv_name="sala"), None, None, None, store
    )
    assert code == 0
    assert (tv.opens, tv.prompts, len(tv.clients)) == (0, 0, 0)


async def test_the_lease_capability_is_declared_by_samsung(monkeypatch: pytest.MonkeyPatch) -> None:
    setup = build(monkeypatch, FakeTv(forgot=False), stored(marked=False))
    assert LEASE in setup.capabilities
    assert LEASE in setup.silent_commands
    assert setup.leases is not None
