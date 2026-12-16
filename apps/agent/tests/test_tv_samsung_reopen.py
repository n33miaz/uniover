"""A Samsung TV that is slow to reopen is not a missing permission, and a mark is never final.

No test opens the real Windows vault, the network or a TV.
"""

import asyncio
from collections.abc import Callable
from typing import Any

import pytest
from samsungtvws import exceptions as samsung_exceptions

from uniover_agent.adapters.fakes import FakeClock, FakeSecretStore, FakeTransport
from uniover_agent.adapters.tv_samsung import (
    SAMSUNG_CLIENT_NAME,
    SamsungAwaitingPermission,
    SamsungTvDriver,
)
from uniover_agent.composition import tv as tv_module
from uniover_agent.composition.samsung_tokens import samsung_token_name
from uniover_agent.composition.tv import TvSetup, build_tv, samsung_permission_key
from uniover_agent.config import Settings
from uniover_agent.core import EnvelopeFactory, EnvelopeGate, TvSessionManager
from uniover_agent.core.tv.session import TV_PERMISSION_NEEDED, TV_UNREACHABLE, TvSessionError
from uniover_agent.ports import TvUnreachable

from .support import AGENT_ID
from .test_tv_samsung import FakeSamsungClient

HOST = "192.168.0.11"
TOKEN = "token-guardado"
WAITING = SamsungAwaitingPermission
OPENS = None


def gave_up() -> Exception:
    return samsung_exceptions.ConnectionFailure({"event": "ms.channel.timeOut"})


def refused() -> Exception:
    return samsung_exceptions.UnauthorizedError({"event": "ms.channel.unauthorized"})


class ScriptedTv:
    """Each opening takes the next answer; without more answers the last one repeats."""

    def __init__(self, *answers: Callable[[], Exception] | None, power: bool | None = True) -> None:
        self.answers = list(answers)
        self.power = power
        self.clock = FakeClock()
        self.opened_at: list[float] = []

    def factory(self, host: str, token: str | None, name: str) -> FakeSamsungClient:
        del host, name
        tv = self

        class Client(FakeSamsungClient):
            def open(self) -> object:
                tv.opened_at.append(tv.clock.monotonic())
                answer = tv.answers.pop(0) if len(tv.answers) > 1 else tv.answers[0]
                if answer is not None:
                    raise answer()
                return super().open()

        return Client(token)

    async def read_power(self, host: str) -> bool | None:
        del host
        return self.power


class Rig:
    def __init__(self, tv: ScriptedTv, *, marked: bool = False) -> None:
        self.tv = tv
        self.driver = SamsungTvDriver(
            HOST,
            TOKEN,
            SAMSUNG_CLIENT_NAME,
            factory=tv.factory,
            fetch_power=tv.read_power,
            permission_needed=marked,
            monotonic=tv.clock.monotonic,
        )
        self.events: list[tuple[str, str, str]] = []
        self.driver.record_with(lambda *event: self.events.append(event))
        self.changes: list[bool] = []
        self.driver.on_permission(self.changes.append)
        self.session = TvSessionManager(tv.clock, self.driver, hibernate_seconds=10)
        self.shown: list[tuple[str, bool]] = []
        self.session.subscribe(lambda state: self.shown.append((state.connection, state.waking)))

    async def hibernate(self) -> None:
        await self.session.wake()
        self.tv.clock.advance(10)
        assert await self.session.hibernate_if_idle()
        self.shown.clear()

    async def wake(self) -> str | None:
        """The app warming the remote up; returns the error code, then lets the retries finish."""
        code = None
        try:
            await self.session.wake()
        except TvSessionError as exc:
            code = exc.code
        await self.session.settle()
        return code


@pytest.mark.parametrize("power", [True, None])
async def test_a_slow_reopen_after_hibernating_opens_by_itself(power: bool | None) -> None:
    rig = Rig(ScriptedTv(OPENS, WAITING, WAITING, WAITING, OPENS, power=power))
    await rig.hibernate()
    assert await rig.wake() == TV_UNREACHABLE
    assert rig.session.snapshot().connection == "hot"
    assert not rig.driver.permission_needed
    assert (rig.changes, rig.events) == ([], [])
    # While it tries, the screen shows the wait and never a plain "disconnected".
    assert ("disconnected", False) not in rig.shown
    assert ("disconnected", True) in rig.shown


async def test_one_channel_timeout_is_not_a_missing_permission() -> None:
    rig = Rig(ScriptedTv(OPENS, gave_up, OPENS))
    await rig.hibernate()
    assert await rig.wake() is None
    assert rig.session.snapshot().connection == "hot"
    assert rig.changes == []


async def test_a_key_survives_one_slow_reopen() -> None:
    rig = Rig(ScriptedTv(OPENS, WAITING, OPENS))
    await rig.hibernate()
    assert await rig.session.send_key("OK") is True
    assert not rig.driver.permission_needed


async def test_a_tv_that_really_asks_is_marked_after_four_bounded_tries() -> None:
    rig = Rig(ScriptedTv(OPENS, WAITING))
    await rig.hibernate()
    await rig.wake()
    assert rig.driver.permission_needed
    assert rig.changes == [True]
    tries = rig.tv.opened_at[1:]
    assert [at - tries[0] for at in tries] == [0.0, 3.0, 13.0, 43.0]
    count = len(rig.tv.opened_at)
    for _ in range(5):
        assert await rig.wake() == TV_PERMISSION_NEEDED
    assert len(rig.tv.opened_at) == count
    assert rig.session.snapshot().waking is False


async def test_denying_on_the_screen_is_an_explicit_refusal() -> None:
    def denied(_seconds: float) -> None:
        raise refused()

    rig = Rig(ScriptedTv(lambda: SamsungAwaitingPermission(denied)))
    with pytest.raises(TvUnreachable):
        await rig.driver.connect()
    async with asyncio.timeout(5):
        while not rig.changes:  # noqa: ASYNC110 - the answer comes from another thread
            await asyncio.sleep(0.01)
    assert rig.changes == [True]
    assert rig.driver.reconnect_in is None


async def test_a_silent_rest_never_marks_and_the_tries_end() -> None:
    rig = Rig(ScriptedTv(OPENS, WAITING, power=None))
    await rig.hibernate()
    await rig.wake()
    assert not rig.driver.permission_needed
    assert len(rig.tv.opened_at) == 1 + 8
    assert rig.session.snapshot().waking is False
    # The TV goes away and comes back: the remote is opened again with nobody asking.
    rig.tv.answers = [OPENS]
    rig.session.note_probe("standby")
    rig.session.note_probe("reachable")
    await rig.session.settle()
    assert rig.session.snapshot().connection == "hot"


async def test_an_explicit_refusal_asks_at_once_and_never_loops() -> None:
    rig = Rig(ScriptedTv(OPENS, refused))
    await rig.hibernate()
    assert await rig.wake() == TV_PERMISSION_NEEDED
    assert rig.changes == [True]
    assert len(rig.tv.opened_at) == 2
    # One day of probes, one a minute, with the TV on: only the spaced checks reach it.
    for _ in range(24 * 60):
        rig.tv.clock.advance(60)
        rig.session.note_probe("reachable")
        await rig.session.settle()
    checks = rig.tv.opened_at[2:]
    assert 1 <= len(checks) <= 9
    assert rig.changes == [True]
    ((kind, severity, detail),) = rig.events
    assert (kind, severity) == ("tv.permission_marked", "warn")
    assert detail == "motivo refused; energia ligada; tentativas 1; última sessão boa há 10 s"


async def test_a_marked_tv_is_checked_when_it_comes_back_on() -> None:
    rig = Rig(ScriptedTv(OPENS, refused, OPENS))
    await rig.hibernate()
    await rig.wake()
    rig.tv.clock.advance(120)
    rig.session.note_probe("standby")
    await rig.session.settle()
    assert len(rig.tv.opened_at) == 2
    rig.session.note_probe("reachable")
    await rig.session.settle()
    assert rig.session.snapshot().connection == "hot"
    assert rig.changes == [True, False]
    kind, severity, detail = rig.events[-1]
    assert (kind, severity) == ("tv.permission_recovered", "info")
    assert detail.startswith("motivo refused; por conferência do token guardado; energia ligada;")
    assert HOST not in str(rig.events)
    assert TOKEN not in str(rig.events)


async def test_a_saved_wrong_mark_recovers_after_a_restart(monkeypatch: pytest.MonkeyPatch) -> None:
    tv = ScriptedTv(OPENS)
    real = SamsungTvDriver

    def build(*args: Any, **kwargs: Any) -> SamsungTvDriver:
        return real(*args, **kwargs, factory=tv.factory, fetch_power=tv.read_power)

    async def alive() -> bool:
        return True

    monkeypatch.setattr(tv_module, "SamsungTvDriver", build)
    monkeypatch.setattr(tv_module, "build_liveness", lambda *_a, **_k: alive)
    store = FakeSecretStore()
    store.set(samsung_token_name("sala"), TOKEN)
    store.set(samsung_permission_key("sala"), "needed")
    setup: TvSetup | None = build_tv(
        Settings(tv_kind="samsung", tv_host=HOST, tv_name="sala"),
        tv.clock,
        FakeTransport(),
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), tv.clock),
        store,
    )
    assert setup is not None
    events: list[tuple[str, str, str]] = []
    assert setup.record_permission_with is not None
    setup.record_permission_with(lambda *event: events.append(event))
    setup.manager.note_probe("reachable")
    await setup.manager.settle()
    assert setup.manager.snapshot().connection == "hot"
    assert store.get(samsung_permission_key("sala")) is None
    assert store.get(samsung_token_name("sala")) == TOKEN
    assert [kind for kind, _severity, _detail in events] == ["tv.permission_recovered"]
    for close in setup.closers:
        await close()
    await setup.manager.aclose()
