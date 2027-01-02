"""A Samsung TV that refused once is tried again: after a rest, once, by a person's command.

Everything runs through `build_tv`. No test opens the real vault, the network or a TV.
"""

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeSecretStore, FakeTransport
from uniover_agent.adapters.tv_samsung import SamsungTvDriver
from uniover_agent.adapters.tv_samsung_pin import SamsungCertificateMismatch
from uniover_agent.composition import tv as tv_module
from uniover_agent.composition.samsung_tokens import (
    mark_samsung_permission,
    samsung_permission_slot,
    samsung_token_name,
)
from uniover_agent.composition.tv import TvSetup, build_tv
from uniover_agent.config import Settings
from uniover_agent.core import Command, EnvelopeFactory, EnvelopeGate
from uniover_agent.core.tv.session import TV_PERMISSION_NEEDED

from .support import AGENT_ID
from .test_tv_samsung_reopen import HOST, OPENS, TOKEN, WAITING, ScriptedTv, refused

MARK = samsung_permission_slot("sala")
REST_SECONDS = 30 * 60
OLD_VAULT = Path(__file__).parent / "fixtures" / "samsung_vault_old_mark.json"
Answer = Callable[[], Exception] | None


def other_certificate() -> Exception:
    return SamsungCertificateMismatch()


class WallClock(FakeClock):
    """The time of day follows the virtual time, also through a restart."""

    def now(self) -> datetime:
        return datetime(2027, 1, 1, tzinfo=UTC) + timedelta(seconds=self.monotonic())


class Pc:
    """The PC of one person; `restart` keeps only the vault and the time."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.monkeypatch = monkeypatch
        self.store = FakeSecretStore()
        self.store.set(samsung_token_name("sala"), TOKEN)
        self.tv = ScriptedTv(OPENS)
        self.tv.clock = WallClock()
        self.drivers: list[SamsungTvDriver] = []
        self.setup: TvSetup | None = None

    def answers(self, *answers: Answer) -> None:
        self.tv.answers = list(answers)

    def start(self, **settings: Any) -> None:
        real = SamsungTvDriver

        def driver(*args: Any, **kwargs: Any) -> SamsungTvDriver:
            kwargs |= {"factory": self.tv.factory, "fetch_power": self.tv.read_power}
            # The volume service of the TV: this one has none.
            kwargs["rest_transport"] = httpx.MockTransport(lambda _request: httpx.Response(404))
            self.drivers.append(real(*args, **kwargs))
            return self.drivers[-1]

        async def alive() -> bool:
            return True

        with self.monkeypatch.context() as patch:
            patch.setattr(tv_module, "SamsungTvDriver", driver)
            patch.setattr(tv_module, "build_liveness", lambda *_a, **_k: alive)
            self.setup = build_tv(
                Settings(tv_kind="samsung", tv_host=HOST, tv_name="sala", **settings),
                self.tv.clock,
                FakeTransport(),
                EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), self.tv.clock),
                self.store,
            )

    async def stop(self) -> None:
        if self.setup is not None:
            for close in self.setup.closers:
                await close()
            await self.setup.manager.aclose()
            self.setup = None

    async def restart(self) -> None:
        await self.stop()
        self.start()

    async def send(self, kind: str, **body: str) -> str:
        assert self.setup is not None
        result = await self.setup.handlers[kind](Command("c", kind, body))
        await self.setup.manager.settle()
        return result.code or result.status.value

    async def press(self, key: str = "VOLUME_UP") -> str:
        return await self.send("tv.key.v2", key=key)

    def rest(self, seconds: float = REST_SECONDS) -> None:
        self.tv.clock.advance(seconds)

    @property
    def opened(self) -> int:
        return len(self.tv.opened_at)


@pytest.fixture
async def pc(monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[Pc]:
    pc = Pc(monkeypatch)
    yield pc
    await pc.stop()


async def test_one_refusal_is_tried_again_by_the_next_key_after_the_rest(pc: Pc) -> None:
    pc.answers(refused, OPENS)
    pc.start()
    assert await pc.press() == TV_PERMISSION_NEEDED
    pc.rest(REST_SECONDS - 1)
    assert await pc.press() == TV_PERMISSION_NEEDED
    assert pc.opened == 1
    pc.rest(1)
    assert await pc.press() == "ok"
    assert pc.opened == 2
    assert pc.store.get(MARK) is None
    assert not pc.drivers[0].permission_needed


async def test_nothing_automatic_tries_a_rested_tv(pc: Pc) -> None:
    pc.answers(refused, OPENS)
    pc.start()
    await pc.press()
    assert pc.setup is not None
    for _ in range(3):
        pc.rest()
        pc.setup.manager.note_probe("standby")
        pc.setup.manager.note_probe("reachable")
        await pc.setup.manager.settle()
        # The app repeats it while its screen is open, and the scheduled turn off needs nobody.
        assert await pc.send("tv.wake.v1") == TV_PERMISSION_NEEDED
        await pc.send("tv.power.off.v1")
        await pc.press("POWER")
    assert pc.opened == 1


async def test_two_refusals_in_separate_sessions_are_final(pc: Pc) -> None:
    pc.answers(refused, refused, OPENS)
    pc.start()
    for _ in range(4):
        assert await pc.press() == TV_PERMISSION_NEEDED
        pc.rest(24 * 3600)
    assert pc.opened == 2
    await pc.restart()
    assert await pc.press() == TV_PERMISSION_NEEDED
    assert pc.opened == 2


@pytest.mark.parametrize("failure", [WAITING, other_certificate])
async def test_what_is_not_a_refusal_never_ends_the_tries(
    pc: Pc, failure: Callable[[], Exception]
) -> None:
    pc.answers(failure)
    pc.start()
    for turn in range(1, 6):
        assert await pc.press() == TV_PERMISSION_NEEDED
        assert await pc.press() == TV_PERMISSION_NEEDED  # the rest holds: no other question
        assert pc.opened == turn
        pc.rest()
    pc.answers(OPENS)
    assert await pc.press() == "ok"
    assert pc.store.get(MARK) is None


async def test_a_network_error_in_the_try_rests_and_does_not_count(pc: Pc) -> None:
    pc.answers(refused, TimeoutError, TimeoutError, OPENS)
    pc.start()
    for turn in (1, 2, 3):
        assert await pc.press() != "ok"
        assert pc.opened == turn
        pc.rest()
    assert await pc.press() == "ok"


async def test_a_tv_in_standby_does_not_spend_the_try(pc: Pc) -> None:
    pc.answers(refused, WAITING)
    pc.start()
    await pc.press()
    pc.rest()
    pc.tv.power = False
    await pc.press()
    pc.tv.power = True
    pc.answers(OPENS)
    pc.rest(60)
    assert await pc.press() == "ok"


async def test_the_rest_and_the_count_survive_a_restart(pc: Pc) -> None:
    pc.answers(refused, refused, OPENS)
    pc.start()
    await pc.press()
    await pc.restart()
    await pc.press()
    assert pc.opened == 1
    pc.rest()
    await pc.press()
    assert pc.opened == 2
    await pc.restart()
    pc.rest()
    assert await pc.press() == TV_PERMISSION_NEEDED
    assert pc.opened == 2


async def test_the_rest_is_a_setting(pc: Pc) -> None:
    pc.answers(refused, OPENS)
    pc.start(tv_permission_rest_seconds=60)
    await pc.press()
    pc.rest(60)
    assert await pc.press() == "ok"


@pytest.mark.parametrize("second", [OPENS, refused])
async def test_a_mark_of_the_old_rule_counts_as_one_refusal(pc: Pc, second: Answer) -> None:
    for name, value in json.loads(OLD_VAULT.read_text(encoding="utf-8")).items():
        pc.store.set(name, value)
    pc.answers(second, OPENS)
    pc.start()
    assert await pc.send("tv.wake.v1") == TV_PERMISSION_NEEDED
    assert pc.opened == 0
    assert await pc.press() == ("ok" if second is OPENS else TV_PERMISSION_NEEDED)
    pc.rest()
    await pc.press()
    assert pc.opened == 1  # open since then, or refused for the second time


def test_the_installer_keeps_the_count_of_a_mark() -> None:
    store = FakeSecretStore()
    store.set(MARK, '{"reason": "refused", "refusals": 2, "at": 5.0}')
    mark_samsung_permission(store, "sala", (), needed=True)
    assert '"refusals": 2' in str(store.get(MARK))


@pytest.mark.parametrize("raw", ['{"refusals": "2"}', "[]", "1", "{", '{"refusals": null}'])
async def test_a_mark_that_cannot_be_read_is_one_refusal(pc: Pc, raw: str) -> None:
    pc.store.set(MARK, raw)
    pc.start()
    assert await pc.press() == "ok"


async def test_a_late_accept_on_a_marked_tv_ends_the_mark(pc: Pc) -> None:
    def slow() -> Exception:
        return WAITING(lambda _seconds: None)

    pc.answers(refused, slow)
    pc.start()
    await pc.press()
    pc.rest()
    await pc.press()
    async with asyncio.timeout(5):
        while pc.drivers[0].permission_needed:  # noqa: ASYNC110 - ended by another thread
            await asyncio.sleep(0.01)
    assert pc.store.get(MARK) is None
