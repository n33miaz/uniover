"""One touch is done once: a command repeated by the browser carries the same operation."""

import asyncio
import json
import logging
import uuid
from typing import Any

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.core import (
    Command,
    CommandResult,
    EnvelopeFactory,
    EnvelopeGate,
    HandleCommand,
    ProcessMessage,
    ResultStatus,
)
from uniover_agent.core.command_once import ONCE_CAPACITY, ONCE_SECONDS, CommandOnce
from uniover_agent.core.handle_command import FreshKeyHandler
from uniover_agent.core.tv.handlers import tv_key_handler

AGENT = "pc-casa"
OPERATION = "0192f1e47b3a7c2e"
OTHER = "0192f1e47b3a7c2f"
VOLUME: dict[str, Any] = {"key": "VOLUME_UP"}
CLICK: dict[str, Any] = {"button": "LEFT"}


def command(
    command_id: str,
    operation: str | None = OPERATION,
    message_type: str = "tv.key.v1",
    body: dict[str, Any] | None = None,
    device: str | None = None,
) -> Command:
    return Command(
        command_id, message_type, VOLUME if body is None else body, None, None, operation, device
    )


class Hand:
    """What the device does: counts each time and answers, now or when let go."""

    def __init__(self) -> None:
        self.done: list[str] = []
        self.go = asyncio.Event()
        self.go.set()
        self.code = ""

    async def __call__(self, command: Command) -> CommandResult:
        self.done.append(command.id)
        await self.go.wait()
        if self.code:
            return CommandResult(command.id, ResultStatus.FAILED, "falhou", self.code)
        return CommandResult(command.id, ResultStatus.OK)


class Once:
    def __init__(self) -> None:
        self.clock = FakeClock()
        self.hand = Hand()
        self.once = CommandOnce(self.clock.monotonic)

    async def run(self, command: Command) -> CommandResult:
        return await self.once.run(command, lambda: self.hand(command))


async def test_the_same_operation_is_done_once_and_answered_twice() -> None:
    it = Once()

    first, second = await it.run(command("a")), await it.run(command("b"))

    assert it.hand.done == ["a"]
    assert (first.command_id, second.command_id) == ("a", "b")
    assert first.status is second.status is ResultStatus.OK


async def test_two_operations_are_done_twice() -> None:
    it = Once()

    await it.run(command("a"))
    await it.run(command("b", OTHER))

    assert it.hand.done == ["a", "b"]


async def test_without_an_operation_every_command_is_done() -> None:
    it = Once()

    await it.run(command("a", None))
    await it.run(command("b", None))

    assert it.hand.done == ["a", "b"]


async def test_the_same_operation_of_another_device_is_another_touch() -> None:
    it = Once()

    await it.run(command("a", message_type="pc.click.v1", body=CLICK, device="aparelho1"))
    await it.run(command("b", message_type="pc.click.v1", body=CLICK, device="aparelho2"))

    assert it.hand.done == ["a", "b"]


async def test_a_question_is_asked_every_time() -> None:
    it = Once()
    question = "pc.clipboard.query.v1"

    await it.run(command("a", message_type=question, body={}))
    await it.run(command("b", message_type=question, body={}))

    assert it.hand.done == ["a", "b"]


async def test_the_second_waits_for_the_first_that_is_still_being_done() -> None:
    it = Once()
    it.hand.go.clear()

    first = asyncio.create_task(it.run(command("a")))
    await asyncio.sleep(0)
    second = asyncio.create_task(it.run(command("b")))
    await asyncio.sleep(0.01)
    assert not second.done()

    it.hand.go.set()
    assert [r.command_id for r in await asyncio.gather(first, second)] == ["a", "b"]
    assert it.hand.done == ["a"]


async def test_a_second_that_gives_up_does_not_stop_the_first() -> None:
    it = Once()
    it.hand.go.clear()
    first = asyncio.create_task(it.run(command("a")))
    await asyncio.sleep(0)
    second = asyncio.create_task(it.run(command("b")))
    await asyncio.sleep(0)
    second.cancel()
    await asyncio.gather(second, return_exceptions=True)

    it.hand.go.set()

    assert (await first).status is ResultStatus.OK


async def test_a_failure_is_answered_again_as_the_same_failure() -> None:
    it = Once()
    it.hand.code = "tv_unreachable"

    await it.run(command("a"))
    it.hand.code = ""
    second = await it.run(command("b"))

    assert (second.status, second.code) == (ResultStatus.FAILED, "tv_unreachable")
    assert it.hand.done == ["a"]


async def test_one_cut_in_the_middle_is_answered_as_a_failure_and_not_done_again() -> None:
    it = Once()
    it.hand.go.clear()
    first = asyncio.create_task(it.run(command("a")))
    await asyncio.sleep(0)
    first.cancel()
    await asyncio.gather(first, return_exceptions=True)
    it.hand.go.set()

    second = await it.run(command("b"))

    assert first.cancelled()
    assert second.status is ResultStatus.FAILED
    assert it.hand.done == ["a"]


async def test_an_operation_is_forgotten_after_its_time() -> None:
    it = Once()
    await it.run(command("a"))

    it.clock.advance(ONCE_SECONDS)
    await it.run(command("b"))
    assert it.hand.done == ["a"]

    it.clock.advance(0.1)
    await it.run(command("c"))
    assert it.hand.done == ["a", "c"]


async def test_the_memory_has_a_bounded_number_of_operations() -> None:
    it = Once()
    await it.run(command("a"))
    for index in range(ONCE_CAPACITY - 1):
        await it.run(command(f"n{index}", f"operacao-{index}"))
    await it.run(command("b"))
    assert "b" not in it.hand.done

    await it.run(command("last", "operacao-final"))
    await it.run(command("c"))

    assert it.hand.done[-1] == "c"
    assert len(it.once) == ONCE_CAPACITY


async def test_a_countdown_asked_again_is_cancelled_by_either_id() -> None:
    it = Once()
    off = {"action": "SHUTDOWN"}
    await it.run(command("first", message_type="pc.power.v1", body=off))
    await it.run(command("second", message_type="pc.power.v1", body=off))

    assert it.once.original("second") == "first"
    assert it.once.original("first") == "first"
    assert it.once.original("unknown") == "unknown"


async def test_the_repeat_is_logged_without_the_key(caplog: pytest.LogCaptureFixture) -> None:
    it = Once()
    with caplog.at_level(logging.DEBUG, logger="uniover_agent"):
        await it.run(command("a"))
        await it.run(command("b"))

    assert OPERATION in caplog.text
    assert "VOLUME_UP" not in caplog.text


# ---- from the message to the answer -------------------------------------------------------------


class Agent:
    """The whole path of a message, with the lanes of the TV and of the PC."""

    def __init__(self, **handlers: Any) -> None:
        self.clock = FakeClock()
        self.transport = FakeTransport()
        self.hand = Hand()
        gate = EnvelopeGate(AGENT)
        named = {name.replace("_", "."): handler for name, handler in handlers.items()}
        types = ("tv.text.v1", "tv.app.launch.v1", "tv.power.off.v1", "pc.click.v1", "pc.key.v1")
        every: dict[str, Any] = {
            "tv.key.v1": FreshKeyHandler(self.hand),
            "pc.pointer.v1": self.hand,
            "pc.power.v1": self.hand,
            **dict.fromkeys(types, self.hand),
            **named,
        }
        self.process = ProcessMessage(
            AGENT,
            gate,
            HandleCommand(every, self.clock),
            EnvelopeFactory(AGENT, gate, self.clock),
            self.transport,
            silent_types={"pc.pointer.v1"},
            monotonic=self.clock.monotonic,
            command_timeout_seconds=5.0,
        )

    async def take(
        self, message_type: str, body: dict[str, Any], operation: str | None = OPERATION
    ) -> str:
        identifier = str(uuid.uuid4())
        message: dict[str, Any] = {
            "v": 1,
            "id": identifier,
            "type": message_type,
            "source": "api",
            "target": f"agent:{AGENT}",
            "ts": "2026-01-01T12:00:00Z",
            "correlationId": None,
            "body": body,
        }
        if operation is not None:
            message["operationId"] = operation
        await self.process(json.dumps(message))
        return identifier

    def answers(self) -> dict[str, dict[str, Any]]:
        return {m["correlationId"]: m["body"] for m in self.transport.sent}


@pytest.mark.parametrize(
    ("message_type", "body"),
    [
        ("tv.key.v1", VOLUME),
        ("tv.key.v1", {"key": "POWER"}),
        ("tv.text.v1", {"text": "filme"}),
        ("tv.app.launch.v1", {"target": {"kind": "package", "value": "com.example.app"}}),
        ("tv.power.off.v1", {}),
        ("pc.click.v1", CLICK),
        ("pc.key.v1", {"key": "ENTER"}),
    ],
)
async def test_a_message_repeated_through_another_server_is_done_once(
    message_type: str, body: dict[str, Any]
) -> None:
    agent = Agent()

    first = await agent.take(message_type, body)
    second = await agent.take(message_type, body)
    await agent.process.drain(1.0)
    third = await agent.take(message_type, body)
    await agent.process.drain(1.0)

    assert agent.hand.done == [first]
    assert {key: body["ok"] for key, body in agent.answers().items()} == {
        first: True,
        second: True,
        third: True,
    }
    await agent.process.aclose()


@pytest.mark.parametrize(("message_type", "body"), [("tv.key.v1", VOLUME), ("pc.click.v1", CLICK)])
async def test_two_touches_are_done_twice_and_so_are_two_without_an_operation(
    message_type: str, body: dict[str, Any]
) -> None:
    agent = Agent()

    for operation in (OPERATION, OTHER, None, None):
        await agent.take(message_type, body, operation)
    await agent.process.drain(1.0)

    assert len(agent.hand.done) == 4
    await agent.process.aclose()


async def test_a_repeated_scroll_moves_the_page_once_and_a_move_is_never_held() -> None:
    agent = Agent()
    scroll = {"dx": 0, "dy": 0, "scrollY": 120}

    first = await agent.take("pc.pointer.v1", scroll)
    await agent.take("pc.pointer.v1", scroll)
    await agent.process.drain(1.0)
    assert agent.hand.done == [first]

    await agent.take("pc.pointer.v1", scroll, OTHER)
    await agent.process.drain(1.0)
    for _ in range(2):
        await agent.take("pc.pointer.v1", {"dx": 1, "dy": 1}, None)
        await agent.process.drain(1.0)
    assert len(agent.hand.done) == 4
    assert agent.transport.sent == []
    await agent.process.aclose()


async def test_a_click_that_the_fall_of_the_connection_dropped_from_the_queue_is_done() -> None:
    agent = Agent()
    agent.hand.go.clear()
    running = await agent.take("pc.click.v1", CLICK, OTHER)
    await agent.take("pc.click.v1", CLICK)
    await asyncio.sleep(0.01)
    agent.process.connection_lost()
    agent.hand.go.set()

    again = await agent.take("pc.click.v1", CLICK)
    await agent.process.drain(1.0)

    assert agent.hand.done == [running, again]
    await agent.process.aclose()


class SlowTv:
    """A TV whose session takes a while to open: the keys wait and equal ones are joined."""

    def __init__(self, clock: FakeClock) -> None:
        self.clock = clock
        self.open = asyncio.Event()
        self.pressed: list[str] = []

    async def send_key(self, key: str, direction: str = "SHORT", *, validate: Any = None) -> None:
        await self.open.wait()
        validate()
        self.pressed.append(key)


async def test_the_repeat_does_not_take_the_place_of_the_key_that_waits_for_the_tv() -> None:
    clock = FakeClock()
    tv = SlowTv(clock)
    agent = Agent(tv_key_v1=tv_key_handler(tv, monotonic=clock.monotonic))  # type: ignore[arg-type]

    first = await agent.take("tv.key.v1", VOLUME)
    await asyncio.sleep(0)
    second = await agent.take("tv.key.v1", VOLUME)
    clock.advance(0.5)
    tv.open.set()
    await agent.process.drain(1.0)

    assert tv.pressed == ["VOLUME_UP"]
    assert {key: body["ok"] for key, body in agent.answers().items()} == {first: True, second: True}
    await agent.process.aclose()


async def test_the_cancel_of_a_repeated_countdown_names_the_one_that_runs() -> None:
    asked: list[Any] = []

    async def power(command: Command) -> CommandResult:
        asked.append((command.id, command.body.get("countdownId")))
        return CommandResult(command.id, ResultStatus.OK)

    agent = Agent(pc_power_v1=power)
    first = await agent.take("pc.power.v1", {"action": "SHUTDOWN"})
    second = await agent.take("pc.power.v1", {"action": "SHUTDOWN"})
    await agent.take("pc.power.v1", {"action": "CANCEL_SHUTDOWN", "countdownId": second}, OTHER)
    await agent.process.drain(1.0)

    assert [countdown for _, countdown in asked] == [None, first]
    await agent.process.aclose()
