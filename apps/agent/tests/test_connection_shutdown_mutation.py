"""The shutdown of the agent: every step runs, in order, and a cancellation keeps its owner."""

import asyncio
from collections.abc import Callable
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.composition import connection
from uniover_agent.composition.connection_handover import HANDOVER_DRAIN_SECONDS
from uniover_agent.core.connection import STOP_DUPLICATE, STOP_HANDOVER


@pytest.mark.parametrize(("reason", "owned"), [(STOP_HANDOVER, True), (STOP_DUPLICATE, False)])
async def test_shutdown_closes_everything_in_order(reason: str, owned: bool) -> None:
    done: list[Any] = []

    def step(name: str) -> Callable[..., Any]:
        async def run(*args: Any) -> None:
            done.append((name, *args) if args else name)

        return run

    async def call(close: Callable[[], Any]) -> None:
        await close()

    owner = asyncio.Event()
    if owned:
        owner.set()
    forever = [asyncio.create_task(asyncio.sleep(60)) for _ in range(5)]
    await connection._shutdown(
        forever[0],
        forever[1],
        [forever[2]],
        [forever[3]],
        {forever[4]},
        supervisor=SimpleNamespace(stop_reason=reason),  # type: ignore[arg-type]
        process=SimpleNamespace(drain=step("drain"), aclose=step("commands")),  # type: ignore[arg-type]
        pc=SimpleNamespace(  # type: ignore[arg-type]
            close_direct=step("direct"),
            volume=SimpleNamespace(aclose=step("volume")),
            stop_input=step("input"),
        ),
        tv=SimpleNamespace(  # type: ignore[arg-type]
            manager=SimpleNamespace(aclose=step("session")), closers=[step("resource")]
        ),
        tv_hop=SimpleNamespace(stop_jobs=step("jobs"), call=call, stop=step("lane")),  # type: ignore[arg-type]
        publisher=SimpleNamespace(aclose=step("publisher")),  # type: ignore[arg-type]
        kit=SimpleNamespace(  # type: ignore[arg-type]
            recorder=SimpleNamespace(flush_pending=lambda: done.append("pending")),
            store=SimpleNamespace(flush_appends=step("queue")),
        ),
        owner=owner,
        run_state=SimpleNamespace(end=lambda why: done.append(("end", why))),  # type: ignore[arg-type]
        stopped_because="why",
    )
    drain = [("drain", HANDOVER_DRAIN_SECONDS)] if reason == STOP_HANDOVER else []
    assert done == [
        "direct", "volume", *drain, "commands", "input", "jobs", "session", "resource", "lane",
        "publisher", "pending", "queue", *([("end", "why")] if owned else []),
    ]  # fmt: skip
    assert all(task.cancelled() for task in forever)


async def test_a_cancelled_shutdown_is_not_swallowed_but_a_cancelled_step_is() -> None:
    inner = asyncio.get_running_loop().create_future()
    inner.cancel()
    async with asyncio.timeout(5):
        await connection._close_within("step", inner)
    closing = asyncio.create_task(connection._close_within("step", asyncio.sleep(60)))
    await asyncio.sleep(0)
    closing.cancel()
    with pytest.raises(asyncio.CancelledError):
        await closing
