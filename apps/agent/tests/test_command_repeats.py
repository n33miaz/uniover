"""`CommandRepeats` direto: janela, teto, tipos fora da lembrança, `POWER` e envio das repetidas."""

import asyncio
import logging

import pytest

from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.core.command_repeats import (
    MAX_PENDING_REPEAT_REPLIES,
    RECENT_COMMAND_CAPACITY,
    RECENT_COMMAND_SECONDS,
    CommandRepeats,
)
from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.power_ids import PowerIds
from uniover_agent.core.tv.handlers import POWER_IGNORED
from uniover_agent.ports import TransportError

LOGGER = "uniover_agent.core.command_repeats"


class Harness:
    """`CommandRepeats` com relógio falso e um envio que o teste pode segurar ou fazer falhar."""

    def __init__(self, stored: dict[str, float] | None = None) -> None:
        self.clock = FakeClock()
        self.power = PowerIds(wall_clock=self.clock.monotonic)
        self.power.merge(stored or {})
        self.tasks: set[asyncio.Task[None]] = set()
        self.sent: list[tuple[str, CommandResult]] = []
        self.failures: list[Exception] = []
        self.gate = asyncio.Event()
        self.gate.set()
        self.repeats = CommandRepeats(
            self.power,
            self._reply,
            self.tasks,
            frozenset({"pc.mouse.move.v1", "tv.silent.v1"}),
            self.clock.monotonic,
        )

    async def _reply(self, command: Command, result: CommandResult) -> None:
        await self.gate.wait()
        if self.failures:
            raise self.failures.pop(0)
        self.sent.append((command.id, result))

    async def drain(self) -> None:
        while self.tasks:
            await asyncio.wait(set(self.tasks))


def key(command_id: str, name: str = "HOME") -> Command:
    return Command(command_id, "tv.key.v1", {"key": name})


def power(command_id: str) -> Command:
    return key(command_id, "POWER")


def done(command_id: str) -> CommandResult:
    return CommandResult(command_id, ResultStatus.FAILED, "falhou", "tv_unreachable")


async def finish(harness: Harness, command: Command) -> CommandResult:
    """Primeira entrega já concluída."""
    assert not await harness.repeats.is_repeat(command)
    result = done(command.id)
    harness.repeats.remember_result(command, result)
    return result


async def test_a_finished_repeat_gets_the_stored_result() -> None:
    harness = Harness()
    command = key("a")
    result = await finish(harness, command)

    assert await harness.repeats.is_repeat(command)
    await harness.drain()

    assert harness.sent == [("a", result)]


async def test_a_repeat_of_a_running_command_is_not_answered() -> None:
    harness = Harness()

    assert not await harness.repeats.is_repeat(key("a"))
    assert await harness.repeats.is_repeat(key("a"))

    assert not harness.tasks
    assert harness.sent == []


async def test_a_result_for_an_unknown_id_is_not_kept() -> None:
    harness = Harness()

    harness.repeats.remember_result(key("a"), done("a"))

    assert not await harness.repeats.is_repeat(key("a"))
    assert not harness.tasks


async def test_an_id_is_kept_up_to_the_window_and_dropped_right_after_it() -> None:
    harness = Harness()
    assert not await harness.repeats.is_repeat(key("a"))

    harness.clock.advance(RECENT_COMMAND_SECONDS)
    assert await harness.repeats.is_repeat(key("a"))

    # O repetido não renova o prazo: vale o da primeira chegada.
    harness.clock.advance(0.001)
    assert not await harness.repeats.is_repeat(key("a"))


async def test_the_capacity_drops_only_the_oldest_id() -> None:
    harness = Harness()
    for index in range(RECENT_COMMAND_CAPACITY):
        assert not await harness.repeats.is_repeat(key(str(index)))
    assert await harness.repeats.is_repeat(key("0"))

    assert not await harness.repeats.is_repeat(key("extra"))

    assert await harness.repeats.is_repeat(key("1"))
    assert not await harness.repeats.is_repeat(key("0"))


@pytest.mark.parametrize("command_type", ["pc.mouse.move.v1", "tv.silent.v1", "pc.key.v1"])
async def test_silent_and_pc_types_are_never_repeats(command_type: str) -> None:
    harness = Harness()
    command = Command("a", command_type)

    assert not await harness.repeats.is_repeat(command)
    assert not await harness.repeats.is_repeat(command)

    # E não ocupam o id.
    assert not await harness.repeats.is_repeat(key("a"))


async def test_pc_text_is_a_repeat() -> None:
    harness = Harness()
    command = Command("a", "pc.text.insert.v1", {"text": "exemplo"})

    assert not await harness.repeats.is_repeat(command)
    assert await harness.repeats.is_repeat(command)


async def test_a_power_id_outlives_the_window_and_gets_its_result() -> None:
    harness = Harness()
    command = power("p")
    result = await finish(harness, command)

    harness.clock.advance(RECENT_COMMAND_SECONDS * 10)
    assert await harness.repeats.is_repeat(command)
    await harness.drain()

    assert harness.sent == [("p", result)]


async def test_a_running_power_repeat_is_not_answered() -> None:
    harness = Harness()

    assert not await harness.repeats.is_repeat(power("p"))
    assert await harness.repeats.is_repeat(power("p"))

    assert not harness.tasks


async def test_a_power_id_from_another_process_is_answered_as_ignored() -> None:
    harness = Harness(stored={"p": 0.0})

    assert await harness.repeats.is_repeat(power("p"))
    await harness.drain()

    assert harness.sent == [("p", CommandResult("p", ResultStatus.OK, "", POWER_IGNORED))]


async def test_repeat_replies_leave_in_arrival_order_without_holding_the_reader() -> None:
    harness = Harness()
    for name in ("a", "b"):
        await finish(harness, key(name))
    harness.gate.clear()

    assert await harness.repeats.is_repeat(key("b"))
    assert await harness.repeats.is_repeat(key("a"))
    assert harness.sent == []
    assert len(harness.tasks) == 2

    harness.gate.set()
    await harness.drain()

    assert [command_id for command_id, _ in harness.sent] == ["b", "a"]


async def test_replies_past_the_pending_limit_are_dropped_until_room_returns(
    caplog: pytest.LogCaptureFixture,
) -> None:
    harness = Harness()
    await finish(harness, key("a"))
    harness.gate.clear()

    with caplog.at_level(logging.WARNING, LOGGER):
        for _ in range(MAX_PENDING_REPEAT_REPLIES + 1):
            assert await harness.repeats.is_repeat(key("a"))

    assert len(harness.tasks) == MAX_PENDING_REPEAT_REPLIES
    assert [record.levelno for record in caplog.records] == [logging.WARNING]

    harness.gate.set()
    await harness.drain()
    assert len(harness.sent) == MAX_PENDING_REPEAT_REPLIES

    assert await harness.repeats.is_repeat(key("a"))
    await harness.drain()
    assert len(harness.sent) == MAX_PENDING_REPEAT_REPLIES + 1


@pytest.mark.parametrize(
    ("failure", "level"),
    [(TransportError("sem conexão"), logging.DEBUG), (RuntimeError("boom"), logging.ERROR)],
)
async def test_a_failed_reply_is_logged_and_does_not_break_the_chain(
    failure: Exception, level: int, caplog: pytest.LogCaptureFixture
) -> None:
    harness = Harness()
    for name in ("a", "b"):
        await finish(harness, key(name))
    harness.failures.append(failure)

    with caplog.at_level(logging.DEBUG, LOGGER):
        assert await harness.repeats.is_repeat(key("a"))
        assert await harness.repeats.is_repeat(key("b"))
        await harness.drain()

    assert [command_id for command_id, _ in harness.sent] == ["b"]
    assert level in [record.levelno for record in caplog.records]
