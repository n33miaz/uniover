"""With a permission prompt open on the PC, the remote input is refused with a code of its own."""

from collections.abc import AsyncIterator
from typing import Any

import pytest

from uniover_agent.adapters.pc_input_guard import InputGuard
from uniover_agent.adapters.pc_windows import WindowsPcInput
from uniover_agent.ports.pc import PcInputRefused
from uniover_agent.ports.pc_direct import INPUT_CHANNEL

from .support import dump, envelope
from .support_pc_direct import Lab, wait_until
from .test_pc_windows_shared import LEFT_UP, Recorder, Timers


class Desk:
    """The lab with the real guard and the real Windows adapter; only the system call is fake."""

    def __init__(self) -> None:
        self.guard = InputGuard()
        self.sent = Recorder()
        pc = WindowsPcInput(self.sent, start_timer=Timers(), guard=self.guard)
        self.lab = Lab(pc=pc)

    async def cloud(self, message_type: str, body: dict[str, Any]) -> dict[str, Any]:
        """Sends a command as the API does and gives back its `command.result.v1`."""
        before = len(self.results())
        await self.lab.process(dump(envelope(message_type, body)))
        await wait_until(lambda: len(self.results()) > before)
        return self.results()[-1]

    def results(self) -> list[dict[str, Any]]:
        return [
            message["body"]
            for message in self.lab.transport.sent
            if message["type"] == "command.result.v1"
        ]


@pytest.fixture
async def desk() -> AsyncIterator[Desk]:
    instance = Desk()
    yield instance
    await instance.lab.aclose()


def test_with_a_prompt_open_the_refusal_says_to_accept_on_the_pc() -> None:
    guard = InputGuard()
    guard.hold()

    with pytest.raises(PcInputRefused) as caught:
        guard.send(lambda: pytest.fail("the input reached the screen"))

    assert caught.value.cause == "accept_on_pc"


def test_with_a_prompt_open_a_release_still_passes_and_voids_the_answer() -> None:
    guard = InputGuard()
    sent: list[str] = []
    mark = guard.hold()

    guard.send(lambda: sent.append("up"), release=True)

    assert sent == ["up"]
    assert guard.release(mark) is False


CLICK = ("pc.click.v1", {"button": "LEFT", "action": "CLICK"})
KEY = ("pc.key.v1", {"key": "ENTER", "modifiers": []})


@pytest.mark.parametrize(("message_type", "body"), [CLICK, KEY])
async def test_with_a_prompt_open_the_api_hears_accept_on_pc(
    desk: Desk, message_type: str, body: dict[str, Any]
) -> None:
    desk.guard.hold()

    result = await desk.cloud(message_type, body)

    assert (result["ok"], result["error"]["code"]) == (False, "accept_on_pc")
    assert desk.sent.batches == []


@pytest.mark.parametrize(("message_type", "body"), [CLICK, KEY])
async def test_with_a_prompt_open_the_direct_channel_hears_accept_on_pc(
    desk: Desk, message_type: str, body: dict[str, Any]
) -> None:
    peer = await desk.lab.open_authenticated()
    desk.guard.hold()

    peer.phone(INPUT_CHANNEL, desk.lab.command(message_type, body))
    await wait_until(lambda: bool(peer.acks()))

    assert peer.acks() == [{"k": "ack", "i": "c1", "ok": False, "c": "accept_on_pc"}]
    assert desk.sent.batches == []


async def test_with_a_prompt_open_the_held_button_is_still_released(desk: Desk) -> None:
    peer = await desk.lab.open_authenticated()
    down = {"button": "LEFT", "action": "DOWN"}
    peer.phone(INPUT_CHANNEL, desk.lab.command("pc.click.v1", down))
    await wait_until(lambda: bool(peer.acks()))
    desk.guard.hold()

    await desk.lab.service.aclose()
    await wait_until(lambda: [LEFT_UP] in desk.sent.batches)
