"""The life of a delivery of `tv.access.*`: one test for each rule of ADR 0062."""

import asyncio
import json
import logging
import threading
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.adapters.tv_access_begins import AccessBegins
from uniover_agent.composition.connection_capabilities import (
    API_LISTED_CAPABILITIES,
    declarable_capabilities,
)
from uniover_agent.composition.tv_access import build_tv_access
from uniover_agent.config import Settings
from uniover_agent.core import CommandResult, EnvelopeFactory, EnvelopeGate
from uniover_agent.core.tv.access import ACCESS_CAPABILITY, DELIVERY_SECONDS
from uniover_agent.ports import TransportError

from .support_tv_access import (
    AGENT,
    CONTENT,
    FIRST,
    OTHER_TV,
    SECOND,
    TV,
    FakeTv,
    FakeWindow,
    begin,
    drop,
    put,
    seal,
)


class Pc:
    """A PC with the real delivery, seal and count; the TV, the window and the API are fakes."""

    def __init__(self, **settings: Any) -> None:
        self.clock, self.tv, self.window = FakeClock(), FakeTv(), FakeWindow()
        self.sent: list[dict[str, Any]] = []
        self.offline = False
        self.settings = Settings(**settings)
        self.restart()

    def restart(self) -> None:
        envelopes = EnvelopeFactory(AGENT, EnvelopeGate(AGENT), self.clock)
        self.access = build_tv_access(
            self.settings,
            AGENT,
            self.tv,
            self.window,
            self,  # type: ignore[arg-type]
            envelopes,
            self.clock,
        )

    async def send(self, envelope: dict[str, Any]) -> None:
        if self.offline:
            raise TransportError("down")
        self.sent.append(envelope)

    @property
    def public_key(self) -> str:
        return str(self.sent[-1]["body"]["publicKey"])


@pytest.fixture
def pc(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Pc:
    monkeypatch.setattr(
        "uniover_agent.composition.tv_access.installation_base", lambda: tmp_path / "pc"
    )
    return Pc()


def code(result: CommandResult) -> str:
    return result.code or result.status.value


async def test_a_delivery_from_the_code_to_the_kept_permission(pc: Pc) -> None:
    assert code(await begin(pc.access)) == "ok"
    (offer,) = pc.sent
    assert (offer["type"], offer["correlationId"]) == ("tv.access.offer.v1", SECOND)
    assert offer["body"] == {"transferId": FIRST, "publicKey": pc.public_key}
    ((name, shown),) = pc.window.shown
    assert name == "Sala"
    assert shown not in json.dumps(offer)

    assert code(await put(pc.access, seal(pc.public_key))) == "ok"
    (permission,) = pc.tv.proved
    assert permission.token == CONTENT["token"]
    assert pc.window.closes == 1


async def test_a_second_begin_is_busy_and_changes_nothing(pc: Pc) -> None:
    await begin(pc.access)
    for tv in (TV, OTHER_TV):
        assert code(await begin(pc.access, SECOND, tv)) == "busy"
    assert (len(pc.window.shown), pc.window.closes, len(pc.sent)) == (1, 0, 1)
    assert code(await put(pc.access, seal(pc.public_key))) == "ok"


async def test_a_delivery_lasts_five_minutes_of_the_clock_of_the_pc(pc: Pc) -> None:
    await begin(pc.access)
    pc.clock.advance(DELIVERY_SECONDS - 1)
    assert code(await begin(pc.access, SECOND)) == "busy"
    pc.clock.advance(1)
    assert code(await put(pc.access, seal(pc.public_key))) == "expired"
    assert (pc.tv.proved, pc.window.closes) == ([], 1)
    assert code(await begin(pc.access, SECOND)) == "ok"


async def test_a_put_takes_the_delivery_even_when_it_fails(pc: Pc) -> None:
    await begin(pc.access)
    sealed = seal(pc.public_key)
    assert code(await put(pc.access, seal(pc.public_key, tv=OTHER_TV))) == "sealed_invalid"
    assert code(await put(pc.access, sealed)) == "expired"
    assert pc.tv.proved == []


async def test_an_unknown_put_leaves_the_open_delivery(pc: Pc) -> None:
    assert code(await put(pc.access, "")) == "expired"
    await begin(pc.access)
    assert code(await put(pc.access, seal(pc.public_key), SECOND)) == "expired"
    assert pc.window.closes == 0
    assert code(await put(pc.access, seal(pc.public_key))) == "ok"


async def test_two_puts_at_the_same_time_reach_the_tv_once(pc: Pc) -> None:
    await begin(pc.access)
    sealed = seal(pc.public_key)
    answers = await asyncio.gather(put(pc.access, sealed), put(pc.access, sealed))
    assert [code(answer) for answer in answers] == ["ok", "expired"]
    assert len(pc.tv.proved) == 1


async def test_during_a_put_others_are_refused_at_once_and_a_drop_waits(pc: Pc) -> None:
    await begin(pc.access)
    drops: list[asyncio.Task[CommandResult]] = []

    async def during() -> None:
        drops.append(asyncio.create_task(drop(pc.access)))
        await asyncio.sleep(0)
        assert code(await begin(pc.access, SECOND)) == "busy"
        assert code(await put(pc.access, "", SECOND)) == "expired"
        assert pc.tv.forgotten == []

    pc.tv.during = during
    assert code(await put(pc.access, seal(pc.public_key))) == "ok"
    assert code(await drops[0]) == "ok"
    assert (pc.tv.forgotten, pc.tv.kept) == ([(TV, FIRST)], {})


async def test_messages_take_their_turn_in_the_order_of_arrival(pc: Pc) -> None:
    """The `drop` arrived before the `put`, so the `put` finds no delivery."""
    await begin(pc.access)
    sealed = seal(pc.public_key)
    dropped, late, again = await asyncio.gather(
        drop(pc.access), put(pc.access, sealed), begin(pc.access, SECOND)
    )
    assert [code(dropped), code(late), code(again)] == ["ok", "expired", "ok"]
    assert pc.tv.proved == []


async def test_a_drop_ends_only_the_delivery_it_names_and_may_be_repeated(pc: Pc) -> None:
    await begin(pc.access)
    assert code(await drop(pc.access, SECOND)) == "ok"
    assert pc.window.closes == 0
    for _ in range(3):
        assert code(await drop(pc.access)) == "ok"
    assert pc.window.closes == 1
    assert code(await put(pc.access, seal(pc.public_key))) == "expired"


async def test_a_lost_connection_ends_the_open_delivery(pc: Pc) -> None:
    await begin(pc.access)
    pc.access.connection_lost()
    assert pc.window.closes == 1
    assert code(await put(pc.access, seal(pc.public_key))) == "expired"
    assert code(await begin(pc.access, SECOND)) == "ok"


async def test_a_lost_connection_does_not_stop_a_put_that_took_its_delivery(pc: Pc) -> None:
    await begin(pc.access)

    async def during() -> None:
        pc.access.connection_lost()

    pc.tv.during = during
    assert code(await put(pc.access, seal(pc.public_key))) == "ok"
    assert pc.tv.kept == {TV: FIRST}


async def test_a_begin_of_a_connection_already_lost_opens_nothing(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    counting, lost = threading.Event(), threading.Event()

    def slow_count(_begins: AccessBegins) -> bool:
        counting.set()
        return lost.wait(10)

    monkeypatch.setattr(AccessBegins, "take", slow_count)
    pc.restart()
    starting = asyncio.create_task(begin(pc.access))
    assert await asyncio.to_thread(counting.wait, 10)
    pc.access.connection_lost()
    lost.set()
    assert code(await starting) == "failed"
    assert (pc.window.shown, pc.sent) == ([], [])


async def test_closing_the_window_ends_the_delivery(pc: Pc) -> None:
    await begin(pc.access)
    pc.window.closed()
    assert code(await put(pc.access, seal(pc.public_key))) == "expired"


async def test_a_late_close_of_an_old_window_leaves_the_new_delivery(pc: Pc) -> None:
    await begin(pc.access)
    old = pc.window.closed
    await drop(pc.access)
    await begin(pc.access, SECOND)
    old()
    assert code(await put(pc.access, seal(pc.public_key, transfer=SECOND), SECOND)) == "ok"


async def test_the_permission_the_pc_has_comes_before_any_code(pc: Pc) -> None:
    pc.tv.has_permission = True
    assert code(await begin(pc.access)) == "already_allowed"
    assert (pc.window.shown, pc.sent) == ([], [])


@pytest.mark.parametrize("missing", ["unlocked", "appears"])
async def test_without_a_screen_no_offer_leaves(pc: Pc, missing: str) -> None:
    setattr(pc.window, missing, False)
    assert code(await begin(pc.access)) == "no_screen"
    assert pc.sent == []
    setattr(pc.window, missing, True)
    assert code(await begin(pc.access, SECOND)) == "ok"


async def test_an_offer_that_does_not_leave_ends_the_delivery(pc: Pc) -> None:
    pc.offline = True
    assert code(await begin(pc.access)) == "failed"
    assert pc.window.closes == 1
    pc.offline = False
    assert code(await begin(pc.access, SECOND)) == "ok"


async def test_another_tv_or_a_question_on_the_screen_stops_both(pc: Pc) -> None:
    assert code(await begin(pc.access, tv=OTHER_TV)) == "tv_not_selected"
    pc.tv.is_asking = True
    assert code(await begin(pc.access)) == "busy"
    pc.tv.is_asking = False
    await begin(pc.access)
    pc.tv.is_asking = True
    assert code(await put(pc.access, seal(pc.public_key))) == "busy"
    pc.tv.is_asking = False
    await begin(pc.access, SECOND)
    pc.tv.driven = OTHER_TV
    sealed = seal(pc.public_key, transfer=SECOND)
    assert code(await put(pc.access, sealed, SECOND)) == "tv_not_selected"
    await begin(pc.access, FIRST, OTHER_TV)
    pc.tv.driven = TV
    assert code(await put(pc.access, seal(pc.public_key))) == "sealed_invalid"
    assert pc.tv.proved == []


async def test_ten_deliveries_an_hour_whatever_happens_between_them(pc: Pc) -> None:
    for number in range(10):
        transfer = f"0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e{number:02}"
        assert code(await begin(pc.access, transfer)) == "ok"
        if number % 3 == 0:
            await drop(pc.access, transfer)
        elif number % 3 == 1:
            pc.access.connection_lost()
        else:
            pc.access.connection_lost()
            pc.restart()
        pc.clock.advance(1)
    assert code(await begin(pc.access)) == "busy"
    assert len(pc.window.shown) == 10
    pc.clock.advance(3600 - 10)
    assert code(await begin(pc.access)) == "ok"


async def test_the_limit_is_a_setting(pc: Pc) -> None:
    assert Settings().tv_access_begins_per_hour == 10
    pc.settings = Settings(tv_access_begins_per_hour=1)
    pc.restart()
    await begin(pc.access)
    await drop(pc.access)
    assert code(await begin(pc.access)) == "busy"


@pytest.mark.parametrize(
    "answer", ["tv_unreachable", "tv_standby", "tv_not_selected", "phone_permission_refused"]
)
async def test_the_answer_of_the_proof_goes_as_it_is(pc: Pc, answer: str) -> None:
    await begin(pc.access)
    pc.tv.answer = answer
    result = await put(pc.access, seal(pc.public_key))
    assert (code(result), result.notice) == (answer, "")
    assert result.detail


@pytest.mark.parametrize("failure", ["token=fake", RuntimeError("fake"), OSError("fake")])
async def test_nothing_secret_leaves_in_a_log_or_an_answer(
    pc: Pc, caplog: pytest.LogCaptureFixture, failure: str | Exception
) -> None:
    caplog.set_level(logging.DEBUG)
    answers = [await begin(pc.access)]
    first = pc.public_key
    answers.append(await put(pc.access, seal(first)))
    answers.append(await begin(pc.access, SECOND))
    sealed = seal(pc.public_key, transfer=SECOND)
    pc.tv.answer = failure
    answers.append(await put(pc.access, sealed, SECOND))
    answers.append(await put(pc.access, sealed, SECOND))
    answers.append(await drop(pc.access))
    assert [code(each) for each in answers] == ["ok", "ok", "ok", "failed", "expired", "ok"]

    records = [f"{each.getMessage()} {each.exc_info} {each.args}" for each in caplog.records]
    said = "\n".join([*records, *map(repr, answers), json.dumps(pc.sent)])
    assert FIRST in said
    secrets = [sealed, "fake", CONTENT["device"], CONTENT["certificate"]]
    secrets += [shown for _, shown in pc.window.shown]
    assert [secret for secret in secrets if secret in said] == []


async def test_the_drop_of_another_delivery_leaves_the_open_one_and_the_kept_one(pc: Pc) -> None:
    """The permission of one person is kept, and another person ends only what they began."""
    pc.tv.kept = {TV: SECOND}
    await begin(pc.access)
    assert code(await drop(pc.access)) == "ok"
    assert pc.window.closes == 1
    assert pc.tv.kept == {TV: SECOND}


async def test_the_id_of_a_delivery_counts_in_any_case(pc: Pc) -> None:
    await begin(pc.access)
    assert code(await put(pc.access, seal(pc.public_key), FIRST.upper())) == "ok"
    assert pc.tv.kept == {TV: FIRST}
    assert code(await drop(pc.access, FIRST.upper())) == "ok"
    assert pc.tv.kept == {}


def test_the_former_capability_is_never_declared() -> None:
    """An agent of 0.92.0 declares `tv.access.v1` and erases by the TV, whoever gave it."""
    assert ACCESS_CAPABILITY == "tv.access.v2"
    assert "tv.access.v1" not in API_LISTED_CAPABILITIES


def test_the_capability_waits_for_the_api_to_list_it() -> None:
    assert ACCESS_CAPABILITY in API_LISTED_CAPABILITIES
    offered = ("tv.remote", ACCESS_CAPABILITY)
    assert declarable_capabilities(offered, lambda _: False) == ("tv.remote",)
    assert declarable_capabilities(offered, lambda name: name == ACCESS_CAPABILITY) == offered
