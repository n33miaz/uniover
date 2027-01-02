"""What the agent does by itself after an opening that failed: one on the return from standby, and
none on a marked TV. What a person's command does is in `test_tv_samsung_refusals.py`.

No test opens the real Windows vault, the network or a TV.
"""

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

from .support import AGENT_ID
from .support_tv_samsung import FakeSamsungClient

HOST = "192.168.0.11"
TOKEN = "token-guardado"
WAITING = SamsungAwaitingPermission
OPENS = None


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


async def test_an_opening_cut_by_standby_is_not_marked_and_repeats_once_on_return() -> None:
    rig = Rig(ScriptedTv(OPENS, WAITING, power=False))
    await rig.hibernate()
    assert await rig.wake() == TV_UNREACHABLE
    assert (rig.changes, rig.events) == ([], [])
    in_standby = len(rig.tv.opened_at)
    rig.session.note_probe("standby")
    rig.tv.power = True
    rig.tv.answers = [OPENS]
    rig.session.note_probe("reachable")
    await rig.session.settle()
    assert rig.session.snapshot().connection == "hot"
    assert len(rig.tv.opened_at) == in_standby + 1
    assert not rig.driver.permission_needed


@pytest.mark.parametrize("power", [True, None])
async def test_one_unfinished_opening_is_marked_and_never_repeated_by_itself(
    power: bool | None,
) -> None:
    rig = Rig(ScriptedTv(OPENS, WAITING, OPENS, power=power))
    await rig.hibernate()
    assert await rig.wake() == TV_PERMISSION_NEEDED
    assert rig.driver.permission_needed
    assert rig.changes == [True]
    assert rig.events[0][0] == "tv.permission_marked"
    assert rig.events[0][2].startswith("motivo timeout; recusas 0;")
    for _ in range(3):
        rig.tv.clock.advance(7200)
        rig.session.note_probe("standby")
        rig.session.note_probe("reachable")
        await rig.session.settle()
        await rig.wake()
    assert len(rig.tv.opened_at) == 2  # the hibernation reopening plus the single unfinished one


async def test_denying_on_the_screen_counts_one_refusal() -> None:
    rig = Rig(ScriptedTv(OPENS, refused))
    await rig.hibernate()
    assert await rig.wake() == TV_PERMISSION_NEEDED
    assert rig.changes == [True]
    assert rig.events[0][2].startswith("motivo refused; recusas 1;")
    assert HOST not in str(rig.events)
    assert TOKEN not in str(rig.events)


async def test_a_rested_mark_is_not_checked_when_the_tv_comes_back_on() -> None:
    rig = Rig(ScriptedTv(OPENS, refused, OPENS))
    await rig.hibernate()
    await rig.wake()
    rig.tv.clock.advance(7200)
    rig.session.note_probe("standby")
    rig.session.note_probe("reachable")
    await rig.session.settle()
    assert len(rig.tv.opened_at) == 2
    assert rig.driver.permission_needed


async def test_a_saved_mark_is_not_checked_by_itself_after_a_restart(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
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
    assert tv.opened_at == []
    assert setup.manager.snapshot().connection != "hot"
    assert store.get(samsung_permission_key("sala")) == "needed"
    assert store.get(samsung_token_name("sala")) == TOKEN
    assert events == []
    for close in setup.closers:
        await close()
    await setup.manager.aclose()
