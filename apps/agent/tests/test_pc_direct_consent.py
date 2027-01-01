"""The PC asks its owner something: the direct channel is told that the input waits for it."""

import asyncio
import threading
from collections.abc import AsyncIterator
from typing import Any

import pytest

from uniover_agent.adapters.pc_approval_prompt import WindowsApprovalPrompt
from uniover_agent.adapters.pc_input_guard import GUARD
from uniover_agent.config import Settings
from uniover_agent.ports.pc_direct import INPUT_CHANNEL

from .support_pc_direct import TOKEN, FakePeer, settle, wait_until
from .test_pc_direct_composition import build
from .test_pc_input_accept import Desk

OTHER = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e02"
ON = {"k": "wait", "on": True}
OFF = {"k": "wait", "on": False}


@pytest.fixture
async def desk() -> AsyncIterator[Desk]:
    instance = Desk()
    instance.lab.service.bind_consent(instance.guard)
    yield instance
    await instance.lab.aclose()


def notices(peer: FakePeer) -> list[dict[str, Any]]:
    return [m for channel, m in peer.sent if channel == INPUT_CHANNEL and m.get("k") == "wait"]


async def test_the_open_channel_is_told_when_the_prompt_opens_and_when_it_closes(
    desk: Desk,
) -> None:
    peer = await desk.lab.open_authenticated()
    assert notices(peer) == []

    mark = await asyncio.to_thread(desk.guard.hold)
    await wait_until(lambda: notices(peer) == [ON])
    await asyncio.to_thread(desk.guard.release, mark)
    await wait_until(lambda: notices(peer) == [ON, OFF])


async def test_with_two_prompts_only_the_last_one_to_close_ends_the_notice(desk: Desk) -> None:
    peer = await desk.lab.open_authenticated()
    first, second = desk.guard.hold(), desk.guard.hold()
    await wait_until(lambda: bool(notices(peer)))
    desk.guard.release(first)
    await settle()
    assert notices(peer) == [ON]

    desk.guard.release(second)
    await wait_until(lambda: notices(peer) == [ON, OFF])


async def test_a_channel_that_authenticates_with_the_prompt_open_is_told_after_ready(
    desk: Desk,
) -> None:
    desk.guard.hold()
    await desk.lab.open()
    peer = desk.lab.peer
    assert peer.sent == []  # nothing before the token

    peer.phone(INPUT_CHANNEL, {"k": "auth", "tok": TOKEN})
    await settle()

    kinds = [m["k"] for channel, m in peer.sent if channel == INPUT_CHANNEL]
    assert kinds == ["ready", "wait"]
    assert notices(peer) == [ON]


async def test_the_channel_that_takes_over_is_told_too(desk: Desk) -> None:
    first = await desk.lab.open_authenticated()
    mark = desk.guard.hold()
    await wait_until(lambda: notices(first) == [ON])

    second = await desk.lab.open_authenticated(session=OTHER)
    assert notices(second) == [ON]
    desk.guard.release(mark)
    await wait_until(lambda: notices(second) == [ON, OFF])

    assert notices(first) == [ON]


async def test_a_channel_without_the_token_is_never_told(desk: Desk) -> None:
    await desk.lab.open_authenticated()  # the service already listens
    await desk.lab.open(session=OTHER)
    desk.guard.hold()
    await settle()

    assert desk.lab.peer.sent == []


async def test_after_the_service_ends_it_no_longer_listens(desk: Desk) -> None:
    peer = await desk.lab.open_authenticated()
    await desk.lab.service.aclose()

    assert desk.guard._listeners == []
    desk.guard.hold()
    await settle()

    assert notices(peer) == []


async def test_the_real_prompt_tells_the_channel_from_its_own_thread(desk: Desk) -> None:
    peer = await desk.lab.open_authenticated()
    answer = threading.Event()

    def box(text: str, title: str, flags: int) -> int:
        answer.wait(5)
        return 6

    prompt = WindowsApprovalPrompt(box, lambda title: True, guard=desk.guard)
    asking = asyncio.create_task(prompt.ask("Phone"))
    await wait_until(lambda: notices(peer) == [ON])
    answer.set()

    assert await asking is True
    await wait_until(lambda: notices(peer) == [ON, OFF])


def test_the_composed_channel_listens_to_the_guard_of_the_process() -> None:
    setup = build(Settings())

    assert setup is not None and setup.direct is not None
    assert setup.direct._consent is GUARD
