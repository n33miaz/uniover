"""Regression tests for the PC screen worker."""

import asyncio
from contextlib import nullcontext
from types import SimpleNamespace

import pytest

from uniover_agent.adapters import pc_screen_worker
from uniover_agent.adapters.pc_screen_presence import STOP_OWNER
from uniover_agent.adapters.pc_screen_worker import Offer, Probes, ScreenSession


class _Channel:
    def __init__(self) -> None:
        self.label = "screen"
        self.ordered = True
        self.maxRetransmits = None
        self.maxPacketLifeTime = None
        self.bufferedAmount = 0
        self.readyState = "open"

    def on(self, _event: str, _handler: object) -> None:
        pass

    def send(self, _payload: str | bytes) -> None:
        pass

    def close(self) -> None:
        pass


@pytest.mark.parametrize("ending", ["tray-stop", "cancelled"])
async def test_issue_684_no_frame_task_outlives_the_viewing(
    monkeypatch: pytest.MonkeyPatch, ending: str
) -> None:
    """Issue #684: a frame loop left running could still capture after the viewing ended."""
    monkeypatch.setattr(pc_screen_worker, "STOP_INTERVAL", 0)
    session = ScreenSession(Offer("offer", "test-token", 10, 60))
    session.peer = SimpleNamespace(connectionState="connected")
    session.adopt(_Channel())
    session.authorized = True
    session.ready.set()
    started = asyncio.Event()
    frame_tasks: list[asyncio.Task[object]] = []

    async def waiting_for_a_request(*_args: object) -> None:
        task = asyncio.current_task()
        assert task is not None
        frame_tasks.append(task)
        started.set()
        await asyncio.Event().wait()

    monkeypatch.setattr(session, "send_frames", waiting_for_a_request)

    def stop_requested() -> str | None:
        return STOP_OWNER if ending == "tray-stop" and started.is_set() else None

    viewing = asyncio.create_task(
        session.stream(
            lambda _request, _crc: pytest.fail("nothing was requested"),
            lambda: 0,
            lambda: nullcontext(stop_requested),
            Probes(),
        )
    )
    try:
        async with asyncio.timeout(2):
            await started.wait()
            if ending == "cancelled":
                viewing.cancel()
            await asyncio.wait([viewing])

        assert frame_tasks[0].done()
    finally:
        for task in (viewing, *frame_tasks):
            task.cancel()
        await asyncio.gather(viewing, *frame_tasks, return_exceptions=True)
