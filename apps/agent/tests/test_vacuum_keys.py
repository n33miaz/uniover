"""The five messages of `vacuum.v1` on the PC: one test for each rule of the contract."""

import asyncio
import json
import logging
import threading
import time
from collections.abc import Awaitable
from dataclasses import replace
from functools import partial
from typing import Any

import pytest

from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.adapters.vacuum_seal import SealKey
from uniover_agent.adapters.vacuum_tuya import TuyaVacuum, open_port, products
from uniover_agent.core import Command, CommandResult, EnvelopeGate
from uniover_agent.core.tv.access import DELIVERY_SECONDS
from uniover_agent.core.vacuum_keys import (
    LIST_NAME,
    MAX_ROBOTS,
    VacuumEnvelopes,
    VacuumKeys,
    VacuumVault,
)
from uniover_agent.ports import TransportError
from uniover_agent.ports.vacuum import Refusal, RobotVacuum, VacuumRefused, VacuumRobot

from .support_tv_access import FakeWindow
from .support_vacuum_keys import (
    AGENT,
    CONTENT,
    CONTROLS,
    FIRST,
    OTHER_ROBOT,
    ROBOT,
    SECOND,
    BrokenStore,
    FakeVacuum,
    seal,
)

REQUEST = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8eff"
ENTRY, OTHER_ENTRY = f"vacuum:{ROBOT}", f"vacuum:{OTHER_ROBOT}"
MOVED = "192.0.2.77"
KEPT = VacuumRobot(**CONTENT)
PRIVATE = (CONTENT["key"], CONTENT["device"], CONTENT["address"], MOVED)


class Pc:
    """The real rules, seal and vault; the robot, the window, the store and the API are fakes."""

    def __init__(self, robot: RobotVacuum | None = None) -> None:
        self.clock, self.window, self.vacuum = FakeClock(), FakeWindow(), FakeVacuum()
        self.store = BrokenStore()
        self.vault = VacuumVault(self.store, AGENT)
        self.sent: list[dict[str, Any]] = []
        self.offline = False
        self.keys = VacuumKeys(
            self.vault,
            robot or self.vacuum,
            self.window,
            partial(SealKey, AGENT),
            self,  # type: ignore[arg-type]
            VacuumEnvelopes(AGENT, EnvelopeGate(AGENT), self.clock),
            self.clock.monotonic,
            robot_seconds=0.2,
        )

    async def send(self, envelope: dict[str, Any]) -> None:
        if self.offline:
            raise TransportError(CONTENT["key"])
        self.sent.append(envelope)

    @property
    def public_key(self) -> str:
        return str(self.sent[-1]["body"]["publicKey"])

    async def ask(self, kind: str, **body: Any) -> CommandResult:
        message_type = f"vacuum.{kind}.v1"
        return await self.keys.handlers()[message_type](Command(REQUEST, message_type, body))

    async def begin(self, transfer: str = FIRST, robot: str = ROBOT) -> CommandResult:
        return await self.ask("key.begin", transferId=transfer, robotId=robot, name="Sala")

    async def put(self, sealed: str, transfer: str = FIRST, robot: str = ROBOT) -> CommandResult:
        return await self.ask("key.put", transferId=transfer, robotId=robot, sealed=sealed)

    async def keep(self, *robots: str) -> CommandResult:
        return await self.ask("keep", robotIds=list(robots))

    async def read(self, robot: str = ROBOT) -> CommandResult:
        return await self.ask("read", robotId=robot)

    async def command(self, **body: Any) -> CommandResult:
        return await self.ask("command", **{"robotId": ROBOT, "control": "power"} | body)


@pytest.fixture
def pc() -> Pc:
    return Pc()


def code(result: CommandResult) -> str:
    return result.code or result.status.value


async def test_a_delivery_from_the_code_to_the_kept_key(pc: Pc) -> None:
    assert code(await pc.begin()) == "ok"
    (offer,) = pc.sent
    assert (offer["type"], offer["correlationId"]) == ("vacuum.key.offer.v1", REQUEST)
    assert offer["body"] == {"transferId": FIRST, "publicKey": pc.public_key}
    ((name, shown),) = pc.window.shown
    assert name == "Sala"
    assert shown not in json.dumps(offer)

    assert code(await pc.put(seal(pc.public_key))) == "ok"
    assert pc.vacuum.read_robots == [KEPT]
    assert pc.vault.get(ROBOT) == KEPT
    assert pc.store.names == {LIST_NAME, ENTRY}
    assert json.loads(pc.store.get(ENTRY) or "") == {**CONTENT, "agent": AGENT}
    assert (pc.window.closes, len(pc.sent)) == (1, 1)


async def test_the_ids_are_the_same_in_capital_letters(pc: Pc) -> None:
    await pc.begin(FIRST.upper(), ROBOT.upper())
    assert code(await pc.put(seal(pc.public_key), FIRST, ROBOT)) == "ok"
    assert code(await pc.keep(ROBOT.upper())) == "ok"
    assert code(await pc.read(ROBOT.upper())) == "ok"


async def test_a_key_is_kept_where_the_robot_answered(pc: Pc) -> None:
    pc.vacuum.answer = MOVED
    await pc.begin()
    await pc.put(seal(pc.public_key))
    kept = pc.vault.get(ROBOT)
    assert kept is not None
    assert kept.address == MOVED


async def test_one_delivery_at_a_time(pc: Pc) -> None:
    await pc.begin()
    assert code(await pc.begin(SECOND, OTHER_ROBOT)) == "busy"
    assert (len(pc.window.shown), pc.window.closes) == (1, 0)
    assert code(await pc.put(seal(pc.public_key))) == "ok"


async def test_a_delivery_lasts_five_minutes(pc: Pc) -> None:
    await pc.begin()
    pc.clock.advance(DELIVERY_SECONDS)
    assert code(await pc.put(seal(pc.public_key))) == "expired"
    assert (pc.vacuum.read_robots, pc.store.names, pc.window.closes) == ([], set(), 1)
    assert code(await pc.begin(SECOND)) == "ok"


@pytest.mark.parametrize(
    "other",
    [{"agent": "notebook-do-quarto-2"}, {"robot": OTHER_ROBOT}, {"transfer": SECOND}],
    ids=["pc", "robot", "delivery"],
)
async def test_a_text_sealed_for_another_is_refused_and_closes(
    pc: Pc, other: dict[str, str]
) -> None:
    await pc.begin()
    right = seal(pc.public_key)
    assert code(await pc.put(seal(pc.public_key, **other))) == "sealed_invalid"
    assert pc.window.closes == 1
    assert code(await pc.put(right)) == "expired"
    assert (pc.vacuum.read_robots, pc.store.names) == ([], set())


async def test_a_put_for_another_robot_is_refused_and_closes(pc: Pc) -> None:
    await pc.begin()
    assert code(await pc.put(seal(pc.public_key), robot=OTHER_ROBOT)) == "sealed_invalid"
    assert code(await pc.put(seal(pc.public_key))) == "expired"


async def test_a_put_of_another_delivery_leaves_the_open_one(pc: Pc) -> None:
    assert code(await pc.put("")) == "expired"
    await pc.begin()
    assert code(await pc.put(seal(pc.public_key), SECOND)) == "expired"
    assert pc.window.closes == 0
    assert code(await pc.put(seal(pc.public_key))) == "ok"


async def test_a_delivery_serves_once(pc: Pc) -> None:
    await pc.begin()
    sealed = seal(pc.public_key)
    meanwhile: list[str] = []

    async def during() -> None:
        meanwhile.append(code(await pc.put(sealed)))

    pc.vacuum.during = during
    assert code(await pc.put(sealed)) == "ok"
    assert meanwhile == ["expired"]
    assert code(await pc.put(sealed)) == "expired"
    assert len(pc.vacuum.read_robots) == 1


@pytest.mark.parametrize("refusal", [Refusal.UNREACHABLE, Refusal.NOT_PAIRED, Refusal.NOT_KNOWN])
async def test_a_robot_that_does_not_answer_leaves_nothing_in_the_vault(
    pc: Pc, refusal: Refusal
) -> None:
    pc.vacuum.answer = VacuumRefused(refusal)
    await pc.begin()
    assert code(await pc.put(seal(pc.public_key))) == refusal.value
    assert (pc.store.names, pc.window.closes) == (set(), 1)


async def test_a_new_key_that_does_not_serve_leaves_the_old_one(pc: Pc) -> None:
    pc.vault.keep(ROBOT, KEPT)
    pc.vacuum.answer = VacuumRefused(Refusal.NOT_PAIRED)
    await pc.begin()
    new = json.dumps({**CONTENT, "key": "Made-Up+Key#0002"})
    assert code(await pc.put(seal(pc.public_key, new))) == "not_paired"
    assert pc.vault.get(ROBOT) == KEPT


async def test_a_reading_longer_than_the_api_waits_keeps_nothing(pc: Pc) -> None:
    pc.vacuum.during = asyncio.Event().wait
    await pc.begin()
    assert code(await pc.put(seal(pc.public_key))) == "unreachable"
    assert pc.store.names == set()


async def test_a_robot_out_of_reach_is_told_in_time_and_lets_everything_go() -> None:
    with open_port(0) as probe:  # one free port, the same in both readings
        port = probe.getsockname()[1]
    robot = TuyaVacuum(heard=(port,), listen=5.0, home=lambda: lambda _address: False)
    pc = Pc(robot)
    pc.vault.keep(ROBOT, replace(KEPT, product=next(iter(products()))))
    async with asyncio.timeout(3):
        # The second one needs the robot and the ports that the first one had.
        assert [code(await pc.read()), code(await pc.read())] == ["unreachable"] * 2
    await asyncio.sleep(0)  # a closed socket leaves on the next turn of the loop
    with open_port(port):  # fails while a reading still holds it
        pass
    assert pc.sent == []


async def test_the_wait_for_its_turn_counts_in_the_time_of_a_put(pc: Pc) -> None:
    offered = asyncio.Event()

    async def send(envelope: dict[str, Any]) -> None:
        pc.sent.append(envelope)
        offered.set()
        await asyncio.sleep(0.3)  # the phone has the offer, and `begin` still holds the turn

    pc.send = send  # type: ignore[method-assign]
    beginning = asyncio.create_task(pc.begin())
    await offered.wait()
    assert code(await pc.put(seal(pc.public_key))) == "unreachable"
    assert code(await beginning) == "ok"
    assert pc.store.names == set()
    assert pc.vacuum.read_robots == []  # too late even to ask


async def test_a_put_that_waits_its_turn_sees_a_fall_told_alone(pc: Pc) -> None:
    offered = asyncio.Event()

    async def send(envelope: dict[str, Any]) -> None:
        pc.sent.append(envelope)
        offered.set()
        await asyncio.sleep(0.05)  # `begin` still holds the turn

    pc.send = send  # type: ignore[method-assign]
    beginning = asyncio.create_task(pc.begin())
    await offered.wait()
    putting = asyncio.create_task(pc.put(seal(pc.public_key)))
    await asyncio.sleep(0)
    pc.keys.connection_fell()
    assert code(await putting) == "expired"
    await beginning
    assert pc.store.names == set()


def test_a_key_kept_during_a_slow_clean_up_stays_listed() -> None:
    erasing, go = threading.Event(), threading.Event()

    class SlowStore(BrokenStore):
        def delete(self, name: str) -> None:
            if name == LIST_NAME:
                erasing.set()
                go.wait(5)
            super().delete(name)

    store = SlowStore()
    VacuumVault(store, "another-pc").keep(OTHER_ROBOT, KEPT)
    vault = VacuumVault(store, AGENT)
    cleaning = threading.Thread(target=vault.retain, args=(None,))
    cleaning.start()
    assert erasing.wait(5)
    keeping = threading.Thread(target=vault.keep, args=(ROBOT, KEPT))
    keeping.start()
    keeping.join(0.2)  # it waits for the erasing in course
    go.set()
    cleaning.join(5)
    keeping.join(5)
    assert (vault.ids(), vault.get(ROBOT)) == ([ROBOT], KEPT)


async def test_an_answer_read_after_the_pc_stopped_for_too_long_keeps_nothing(pc: Pc) -> None:
    def during() -> Awaitable[object]:
        time.sleep(0.3)  # the whole program stops: no timer runs before the answer is there
        return asyncio.sleep(0)

    pc.vacuum.during = during
    await pc.begin()
    assert code(await pc.put(seal(pc.public_key))) == "unreachable"
    assert pc.store.names == set()


@pytest.mark.parametrize("missing", ["unlocked", "appears"])
async def test_without_a_screen_no_offer_leaves(pc: Pc, missing: str) -> None:
    setattr(pc.window, missing, False)
    assert code(await pc.begin()) == "no_screen"
    assert pc.sent == []
    setattr(pc.window, missing, True)
    assert code(await pc.begin(SECOND)) == "ok"


async def test_an_offer_that_does_not_leave_ends_the_delivery(pc: Pc) -> None:
    pc.offline = True
    assert code(await pc.begin()) == "failed"
    assert pc.window.closes == 1
    pc.offline = False
    assert code(await pc.begin(SECOND)) == "ok"


async def test_closing_the_window_or_losing_the_connection_ends_the_delivery(pc: Pc) -> None:
    await pc.begin()
    pc.window.closed()
    assert code(await pc.put(seal(pc.public_key))) == "expired"
    await pc.begin()
    pc.keys.connection_lost()
    assert code(await pc.put(seal(pc.public_key))) == "expired"


async def test_a_key_that_nobody_would_hear_about_is_not_kept(pc: Pc) -> None:
    async def during() -> None:
        pc.keys.connection_lost()
        pc.keys.connection_fell()

    pc.vacuum.during = during
    await pc.begin()
    assert code(await pc.put(seal(pc.public_key))) == "failed"
    assert pc.store.names == set()


async def test_a_put_that_took_its_delivery_outlives_the_swap_of_connection(pc: Pc) -> None:
    async def during() -> None:
        pc.keys.connection_lost()

    pc.vacuum.during = during
    await pc.begin()
    assert code(await pc.put(seal(pc.public_key))) == "ok"
    assert pc.vault.get(ROBOT) == KEPT


async def test_a_ninth_robot_is_refused_and_a_known_one_is_not(pc: Pc) -> None:
    for number in range(MAX_ROBOTS - 1):
        pc.vault.keep(f"{ROBOT[:-2]}{number + 10}", KEPT)
    pc.vault.keep(ROBOT, KEPT)
    assert code(await pc.begin(robot=OTHER_ROBOT)) == "invalid"
    assert pc.window.shown == []
    assert code(await pc.begin()) == "ok"


async def test_a_list_without_a_robot_erases_it(pc: Pc) -> None:
    pc.vault.keep(ROBOT, KEPT)
    pc.vault.keep(OTHER_ROBOT, KEPT)
    assert code(await pc.keep(OTHER_ROBOT, FIRST)) == "ok"
    assert pc.store.names == {LIST_NAME, OTHER_ENTRY}
    assert code(await pc.read()) == "unknown_robot"
    assert code(await pc.keep()) == "ok"
    assert pc.store.names == set()


async def test_a_list_that_came_before_a_key_never_erases_it(pc: Pc) -> None:
    await pc.begin()
    answers = await asyncio.gather(pc.keep(), pc.put(seal(pc.public_key)))
    assert [code(answer) for answer in answers] == ["ok", "ok"]
    assert pc.vault.get(ROBOT) == KEPT


async def test_a_list_that_came_after_a_key_waits_for_it(pc: Pc) -> None:
    await pc.begin()
    answers = await asyncio.gather(pc.put(seal(pc.public_key)), pc.keep())
    assert [code(answer) for answer in answers] == ["ok", "ok"]
    assert pc.store.names == set()


@pytest.mark.parametrize("broken", [f"set {LIST_NAME}", f"set {ENTRY}"])
async def test_a_vault_that_fails_while_keeping_leaves_no_key_without_its_line(
    pc: Pc, broken: str
) -> None:
    pc.store.broken = {broken}
    await pc.begin()
    assert code(await pc.put(seal(pc.public_key))) == "failed"
    assert ENTRY not in pc.store.names
    pc.store.broken = set()
    assert code(await pc.read()) == "unknown_robot"
    assert code(await pc.keep(ROBOT)) == "ok"
    assert pc.store.names == set()


@pytest.mark.parametrize("broken", [f"delete {ENTRY}", f"delete {LIST_NAME}"])
async def test_a_vault_that_fails_while_erasing_is_not_ok_and_keeps_the_line(
    pc: Pc, broken: str
) -> None:
    pc.vault.keep(ROBOT, KEPT)
    pc.store.broken = {broken}
    assert code(await pc.keep()) == "failed"
    assert LIST_NAME in pc.store.names
    pc.store.broken = set()
    assert code(await pc.keep()) == "ok"
    assert pc.store.names == set()


@pytest.mark.parametrize("said", ["not json", "{}", "[1]"])
async def test_a_list_that_cannot_be_read_is_never_ok(pc: Pc, said: str) -> None:
    pc.vault.keep(ROBOT, KEPT)
    pc.store.set(LIST_NAME, said)
    assert code(await pc.keep()) == "failed"
    assert code(await pc.begin()) == "failed"
    with pytest.raises(ValueError, match=r".*"):
        pc.vault.secrets()


@pytest.mark.parametrize(
    "entry",
    [
        "not json",
        "[]",
        "{}",
        json.dumps({**CONTENT, "agent": "another-pc"}),
        json.dumps({**CONTENT, "agent": AGENT, "key": 5}),
        json.dumps({**CONTENT, "agent": AGENT, "extra": "x"}),
    ],
)
async def test_an_entry_of_another_pc_or_that_cannot_be_read_is_not_used(
    pc: Pc, entry: str
) -> None:
    pc.vault.keep(ROBOT, KEPT)
    pc.store.set(ENTRY, entry)
    assert code(await pc.read()) == "unknown_robot"
    assert code(await pc.keep(ROBOT)) == "ok"
    assert pc.store.names == set()


async def test_the_state_leaves_with_the_id_of_the_request(pc: Pc) -> None:
    pc.vault.keep(ROBOT, KEPT)
    assert code(await pc.read()) == "ok"
    assert code(await pc.command(value=False)) == "ok"
    assert code(await pc.command(control="locate")) == "ok"
    assert len(pc.sent) == 3
    for state in pc.sent:
        assert (state["type"], state["correlationId"]) == ("vacuum.state.v1", REQUEST)
        assert state["body"] == {"robotId": ROBOT, "controls": CONTROLS}
    assert pc.vacuum.commands == [(KEPT, "power", False), (KEPT, "locate", None)]


async def test_a_robot_that_moved_is_kept_at_its_new_address(pc: Pc) -> None:
    pc.vault.keep(ROBOT, KEPT)
    pc.vacuum.answer = MOVED
    assert code(await pc.read()) == "ok"
    kept = pc.vault.get(ROBOT)
    assert kept is not None
    assert (kept.address, kept.key) == (MOVED, CONTENT["key"])


async def test_a_reading_never_brings_back_an_erased_key(pc: Pc) -> None:
    pc.vault.keep(ROBOT, KEPT)
    pc.vacuum.answer, pc.vacuum.during = MOVED, pc.keep
    assert code(await pc.read()) == "ok"
    assert pc.store.names == set()


async def test_a_robot_does_one_thing_at_a_time(pc: Pc) -> None:
    pc.vault.keep(ROBOT, KEPT)
    pc.vault.keep(OTHER_ROBOT, KEPT)
    await pc.begin()
    seen: list[str] = []

    async def during() -> None:
        pc.vacuum.during = None
        for asking in (pc.read(), pc.command(), pc.put(seal(pc.public_key)), pc.read(OTHER_ROBOT)):
            seen.append(code(await asking))

    pc.vacuum.during = during
    assert code(await pc.read()) == "ok"
    assert seen == ["busy", "busy", "busy", "ok"]
    assert (pc.vacuum.commands, pc.window.closes) == ([], 1)
    assert code(await pc.command()) == "ok"


async def test_during_a_put_the_robot_and_the_delivery_are_busy(pc: Pc) -> None:
    await pc.begin()
    seen: list[str] = []

    async def during() -> None:
        seen.extend([code(await pc.read()), code(await pc.begin(SECOND, OTHER_ROBOT))])

    pc.vacuum.during = during
    assert code(await pc.put(seal(pc.public_key))) == "ok"
    assert seen == ["busy", "busy"]


@pytest.mark.parametrize("refusal", list(Refusal))
async def test_what_the_robot_refused_goes_as_it_is(pc: Pc, refusal: Refusal) -> None:
    pc.vault.keep(ROBOT, KEPT)
    pc.vacuum.answer = VacuumRefused(refusal)
    result = await pc.command()
    assert code(result) == refusal.value
    assert result.detail
    assert "agente" not in result.detail
    assert (pc.sent, len(pc.vacuum.commands)) == ([], 1)


@pytest.mark.parametrize("failure", [OSError("x"), TimeoutError(), RuntimeError("x")])
async def test_after_a_command_left_any_failure_is_uncertain(pc: Pc, failure: Exception) -> None:
    pc.vault.keep(ROBOT, KEPT)
    pc.vacuum.answer = failure
    assert code(await pc.command()) == "uncertain"
    assert code(await pc.read()) == "failed"
    pc.vacuum.answer, pc.offline = MOVED, True
    assert code(await pc.command()) == "uncertain"
    assert len(pc.vacuum.commands) == 2


async def test_before_a_command_left_a_failure_is_failed(pc: Pc) -> None:
    assert code(await pc.command()) == "unknown_robot"
    pc.store.broken = {f"get {ENTRY}"}
    assert code(await pc.command()) == "failed"
    assert pc.vacuum.commands == []


async def test_the_secrets_are_the_keys_and_the_ids_at_the_maker(pc: Pc) -> None:
    assert pc.vault.secrets() == []
    pc.vault.keep(ROBOT, KEPT)
    pc.vault.keep(OTHER_ROBOT, KEPT)
    pc.store.set(OTHER_ENTRY, json.dumps({**CONTENT, "key": "other", "agent": "another-pc"}))
    assert set(pc.vault.secrets()) == {CONTENT["key"], "other", CONTENT["device"]}


@pytest.mark.parametrize(
    "failure", [None, RuntimeError(" ".join(PRIVATE)), OSError(CONTENT["address"])]
)
async def test_nothing_private_leaves_in_a_log_or_an_answer(
    pc: Pc, caplog: pytest.LogCaptureFixture, failure: Exception | None
) -> None:
    caplog.set_level(logging.DEBUG)
    answers = [await pc.begin()]
    sealed = seal(pc.public_key)
    answers.extend([await pc.put(sealed), await pc.begin(SECOND)])
    pc.vacuum.answer = failure or MOVED
    again = seal(pc.public_key, transfer=SECOND)
    answers.extend([await pc.put(again, SECOND), await pc.read(), await pc.command()])
    pc.store.broken = {f"delete {ENTRY}", f"get {ENTRY}"}
    answers.extend([await pc.keep(), await pc.read()])
    records = [f"{each.getMessage()} {each.exc_info} {each.args}" for each in caplog.records]
    said = "\n".join([*records, *map(repr, answers), json.dumps(pc.sent)])
    assert ROBOT in said
    for private in (*PRIVATE, sealed, again, pc.window.shown[0][1]):
        assert private not in said
