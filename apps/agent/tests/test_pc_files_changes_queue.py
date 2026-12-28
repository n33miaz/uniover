"""Which change runs: one at a time, joined, remembered and cancelled by its device."""

import asyncio
from typing import Any

import pytest

from uniover_agent.core.pc.files.changes import (
    MAX_REMEMBERED,
    ChangeFailedError,
    Changes,
    Stopped,
)
from uniover_agent.core.pc.files.paths import FileRefusedError

WAIT = 10


class Work:
    """A change that waits for the test."""

    def __init__(self, error: Exception | None = None) -> None:
        self.runs = 0
        self.error = error
        self.go = asyncio.Event()

    async def __call__(self, stopped: Stopped) -> None:
        self.runs += 1
        while not self.go.is_set():
            if stopped():
                raise FileRefusedError("changed")
            await asyncio.sleep(0)
        if self.error is not None:
            raise self.error


async def reason(running: Any) -> str:
    try:
        async with asyncio.timeout(WAIT):
            await running
    except FileRefusedError as refusal:
        return refusal.reason
    except ChangeFailedError:
        return "failed"
    return "ok"


async def test_the_same_change_is_joined_and_then_remembered() -> None:
    changes, work = Changes(), Work()
    first, second = (asyncio.create_task(reason(changes.run("x", "me", work))) for _ in "ab")
    await asyncio.sleep(0)
    assert await reason(changes.run("y", "me", work)) == "busy"
    assert await reason(changes.run("x", "other", work)) == "busy"
    # The one that asked first gives up: the change goes on.
    first.cancel()
    await asyncio.wait((first,))
    work.go.set()
    assert await second == "ok"
    assert await reason(changes.run("x", "me", work)) == "ok"
    assert work.runs == 1
    assert await reason(changes.run("x", "other", work)) == "ok"
    assert work.runs == 2


@pytest.mark.parametrize(
    ("error", "code"),
    [(FileRefusedError("exists"), "exists"), (OSError("C:\\secret.txt"), "failed")],
)
async def test_a_refusal_is_remembered_without_the_text(
    error: Exception, code: str, caplog: pytest.LogCaptureFixture
) -> None:
    changes, work = Changes(), Work(error)
    work.go.set()
    assert [await reason(changes.run("x", "me", work)) for _ in range(2)] == [code, code]
    assert work.runs == 1
    assert "secret" not in caplog.text


async def test_only_the_newest_results_are_remembered() -> None:
    changes, work = Changes(), Work()
    work.go.set()
    for number in range(MAX_REMEMBERED + 1):
        await changes.run(str(number), "me", work)
    await changes.run("1", "me", work)
    assert work.runs == MAX_REMEMBERED + 1
    await changes.run("0", "me", work)
    assert work.runs == MAX_REMEMBERED + 2


async def test_only_its_device_cancels_a_change() -> None:
    changes, work = Changes(), Work()
    running = asyncio.create_task(reason(changes.run("x", "me", work)))
    await asyncio.sleep(0)
    assert not changes.cancel("x", "other")
    assert not changes.cancel("y", "me")
    assert not running.done()
    assert changes.cancel("x", "me")
    assert await running == "changed"
    assert not changes.cancel("x", "me")
    assert await reason(changes.run("x", "me", work)) == "changed"
    assert work.runs == 1


async def test_the_end_of_the_agent_stops_the_change() -> None:
    changes, work = Changes(), Work()
    await changes.aclose(WAIT)
    running = asyncio.create_task(reason(changes.run("x", "me", work)))
    await asyncio.sleep(0)
    await changes.aclose(WAIT)
    assert await running == "changed"
