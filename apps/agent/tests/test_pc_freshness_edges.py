"""Boundary and failure cases for PC command freshness."""

from unittest.mock import AsyncMock, call

import pytest

from uniover_agent.core import Command, CommandResult, ResultStatus
from uniover_agent.core.pc.clock_offset import POINTER_DROP_WARNING
from uniover_agent.core.pc.freshness import EXPIRED, fresh_only

from .support_pc_freshness import Lab


@pytest.mark.parametrize(
    ("command_type", "body", "limit"),
    [
        ("pc.key.v1", {"key": "A"}, 5.0),
        ("pc.pointer.v1", {"dx": 1, "dy": 0}, 5.0),
        ("pc.power.v1", {"action": "LOCK"}, 15.0),
    ],
    ids=["key", "pointer", "power"],
)
async def test_age_limit_is_inclusive(
    command_type: str, body: dict[str, object], limit: float
) -> None:
    lab = Lab(seeded=False)
    # A referência desconta 250 ms da idade aparente de cada comando.
    lab.heartbeat(0.25)
    lab.heartbeat(0.25)

    assert await lab.run(command_type, body, 0.25 + limit) == ("ok", "")
    assert await lab.run(command_type, body, 0.25 + limit + 0.000001) == ("rejected", EXPIRED)


@pytest.mark.parametrize(
    ("action", "in_flight"), [("CLICK", 1.0), ("UP", 8.0)], ids=["fresh", "exempt"]
)
async def test_handler_io_error_propagates_without_retry(action: str, in_flight: float) -> None:
    lab = Lab()
    command = Command("click", "pc.click.v1", {"action": action}, sent_at=lab.stamp(in_flight))
    failure = OSError("Input device is unavailable")
    success = CommandResult(command.id, ResultStatus.OK)
    handle = AsyncMock(side_effect=[failure, success])
    run = fresh_only(
        handle, max_age_seconds=5, clock=lab.clock, exempt=lambda cmd: cmd.body["action"] == "UP"
    )

    with pytest.raises(OSError) as exc:
        await run(command)

    assert exc.value is failure
    handle.assert_awaited_once_with(command)
    assert await run(command) is success
    assert handle.await_args_list == [call(command), call(command)]
    assert lab.refusals == []


async def test_repeated_command_is_checked_again_after_its_age_changes() -> None:
    lab = Lab()
    command = Command("key", "pc.key.v1", {"key": "A"}, sent_at=lab.stamp(1))
    success = CommandResult(command.id, ResultStatus.OK)
    handle = AsyncMock(return_value=success)
    run = fresh_only(handle, max_age_seconds=5, clock=lab.clock)

    assert await run(command) is success
    lab.elapsed += 10

    result = await run(command)
    assert (result.command_id, result.status, result.code) == (
        command.id,
        ResultStatus.REJECTED,
        EXPIRED,
    )
    handle.assert_awaited_once_with(command)
    assert lab.refusals == [pytest.approx(10.8)]


@pytest.mark.parametrize("sent_at", ["", "2026-02-30T12:00:00+00:00"], ids=["empty", "bad-date"])
async def test_pointer_with_unusable_timestamp_resets_stale_streak(sent_at: str) -> None:
    lab = Lab()
    command_type = "pc.pointer.v1"
    body: dict[str, object] = {"dx": 1, "dy": 0}

    for _ in range(POINTER_DROP_WARNING):
        assert await lab.run(command_type, body, 8.2) == ("rejected", EXPIRED)
    assert lab.refusals == []

    result = await lab.handlers[command_type](
        Command("pointer", command_type, body, sent_at=sent_at)
    )
    assert result.status is ResultStatus.OK
    assert lab.pc.calls == [("move", 1, 0)]

    for _ in range(POINTER_DROP_WARNING):
        assert await lab.run(command_type, body, 8.2) == ("rejected", EXPIRED)
    assert lab.refusals == []
    assert await lab.run(command_type, body, 8.2) == ("rejected", EXPIRED)
    assert lab.refusals == [pytest.approx(8.0)]
