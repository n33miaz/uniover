"""The lock screen approval wired into the agent: the capability, the routing and the log."""

import asyncio
import logging
from collections.abc import Callable, Sequence
from datetime import UTC, datetime
from typing import Any
from uuid import uuid7

import pytest

from tests.support_pc_composition import FakeInput, FakeLauncher, FakePower
from tests.test_pc_devices import make as approvals
from tests.test_unlock_client import Helper, _prove
from uniover_agent.adapters import secure_desktop_client as bridge
from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.adapters.pc_screen_process import ScreenProcess
from uniover_agent.composition.connection import build_handler, lane_detached_types
from uniover_agent.composition.connection_capabilities import declarable_capabilities
from uniover_agent.composition.pc import PcSetup, build_pc
from uniover_agent.config import Settings
from uniover_agent.core import EnvelopeFactory, EnvelopeGate
from uniover_agent.core.pc.direct import INPUT_TYPES, RTC_TYPES, TV_TYPES
from uniover_agent.core.pc.unlock_exchange import (
    PC_UNLOCK_CAPABILITY,
    UNLOCK_NO_CODES,
    UNLOCK_TYPES,
)
from uniover_agent.core.process_message import ProcessMessage

from .support import AGENT_ID, FakeAudio, dump, envelope

KEY_IDS = ("0123456789abcdef",)


def assemble(
    *,
    key_ids: Sequence[str] = KEY_IDS,
    probe: Callable[[], bool] = lambda: True,
    helper_on: bool = True,
    direct: bool = False,
) -> tuple[PcSetup, ProcessMessage, FakeTransport]:
    clock, transport = FakeClock(), FakeTransport()
    gate = EnvelopeGate(AGENT_ID)
    envelopes = EnvelopeFactory(AGENT_ID, gate, clock)
    pc = build_pc(
        Settings(pc_control=True, secure_desktop_helper=helper_on),
        transport,
        envelopes,
        platform="win32",
        pc_input=FakeInput(),
        power=FakePower(),
        launcher=FakeLauncher(),
        audio=FakeAudio(),
        gate=gate if direct else None,
        agent_id=AGENT_ID,
        devices=approvals()[0] if direct else None,
        direct_available=lambda: direct,
        unlock_pinned=lambda: (2, key_ids),
        unlock_probe=probe,
    )
    assert pc is not None
    process = ProcessMessage(
        AGENT_ID,
        gate,
        build_handler(clock, pc=pc),
        envelopes,
        transport,
        pc_lane=pc.lane,
        lane_detached_types=lane_detached_types(pc),
    )
    return pc, process, transport


def hello(pc: PcSetup, features: Sequence[str] = (PC_UNLOCK_CAPABILITY,)) -> bool:
    declared = declarable_capabilities(pc.capabilities, features.__contains__, pc.present)
    return PC_UNLOCK_CAPABILITY in declared


def message(kind: str, body: dict[str, Any]) -> str:
    now = datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    return dump(envelope(f"pc.unlock.{kind}.v1", body, ts=now))


async def results(transport: FakeTransport, count: int) -> list[dict[str, Any]]:
    async with asyncio.timeout(10):
        while True:
            found = [m for m in transport.sent if m["type"] == "command.result.v1"]
            if len(found) >= count:
                return found
            await asyncio.sleep(0.01)


def in_line(monkeypatch: pytest.MonkeyPatch) -> None:
    """The question to the helper runs at once instead of on a thread."""
    monkeypatch.setattr(bridge.UnlockSupport.__init__, "__defaults__", (None, lambda job: job()))


def test_the_capability_needs_the_gate_on_a_helper_that_knows_it_and_an_api_that_lists_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    asked: list[str] = []

    def probe() -> bool:
        asked.append("helper")
        return True

    in_line(monkeypatch)
    on, _, _ = assemble(probe=probe)
    assert not hello(on, features=())
    assert on.unlock is not None
    on.unlock.refresh()
    assert asked == []  # an older API never touches the helper
    hello(on)
    assert hello(on)
    assert asked
    older, _, _ = assemble(probe=lambda: False)
    hello(older)
    assert not hello(older)


async def test_with_the_bridge_off_there_is_no_capability_and_a_request_is_refused() -> None:
    pc, process, transport = assemble(helper_on=False)
    assert PC_UNLOCK_CAPABILITY not in pc.capabilities
    assert not UNLOCK_TYPES & set(pc.handlers)
    await process(message("request", {"requestId": str(uuid7())}))
    (reply,) = await results(transport, 1)
    assert reply["body"]["ok"] is False
    await process.aclose()


async def test_a_request_has_no_device_and_leaves_the_queue_and_the_direct_channel_alone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(bridge, "shared_client", lambda: None)
    pc, process, transport = assemble(key_ids=())
    queued: list[str] = []
    monkeypatch.setattr(pc.lane, "accept", lambda command: queued.append(command.type))
    await process(message("request", {"requestId": str(uuid7())}))
    (reply,) = await results(transport, 1)
    assert reply["body"]["error"]["code"] == UNLOCK_NO_CODES
    assert queued == []
    await process.aclose()


def test_the_direct_channel_never_accepts_an_approval() -> None:
    assert not UNLOCK_TYPES & (INPUT_TYPES | TV_TYPES)


async def test_an_approval_through_the_agent_opens_the_connection_and_logs_no_secret(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    client = Helper().client()
    monkeypatch.setattr(bridge, "shared_client", lambda: client)
    _, process, transport = assemble()
    request_id = str(uuid7())
    await process(message("request", {"requestId": request_id}))
    await results(transport, 1)
    (codes,) = [m["body"]["codes"] for m in transport.sent if m["type"] == "pc.unlock.codes.v1"]
    proofs = [_prove(code) for code in codes]
    # Out of the contract: refused by the gate, which must not repeat what came.
    await process(message("proofs", {"requestId": request_id, "proofs": [proofs[0] + "zz"]}))
    await results(transport, 2)
    await process(message("proofs", {"requestId": request_id, "proofs": proofs}))
    assert [r["body"]["ok"] for r in await results(transport, 3)] == [True, False, True]
    (opened,) = [m["body"] for m in transport.sent if m["type"] == "pc.unlock.result.v1"]
    assert opened == {"requestId": request_id, "accepted": [True]}
    assert "mensagem recusada" in caplog.text
    for secret in (*codes, *proofs):
        assert secret not in caplog.text
    await process.aclose()


async def test_a_helper_code_out_of_the_contract_is_not_sent_or_logged(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)

    class Odd:
        def unlock_codes(self, *, frames: bool) -> list[str]:
            return ["not-a-code"]

    monkeypatch.setattr(bridge, "shared_client", Odd)
    _, process, transport = assemble()
    await process(message("request", {"requestId": str(uuid7())}))
    (reply,) = await results(transport, 1)
    assert reply["body"]["ok"] is False
    assert "not-a-code" not in caplog.text + repr(transport.sent)
    await process.aclose()


async def test_with_the_direct_channel_only_the_newest_screen_process_is_asked(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("sys.platform", "win32")
    monkeypatch.setattr(bridge, "shared_client", lambda: None)
    asked: list[ScreenProcess] = []

    async def unlock_codes(self: ScreenProcess) -> list[str]:
        asked.append(self)
        return ["ab" * 32]

    monkeypatch.setattr(ScreenProcess, "unlock_codes", unlock_codes)
    pc, process, transport = assemble(direct=True)
    assert pc.direct is not None
    assert lane_detached_types(pc) == UNLOCK_TYPES | RTC_TYPES
    create = pc.direct._screen_factory
    assert create is not None
    create()
    newest = create()
    await process(message("request", {"requestId": str(uuid7())}))
    (reply,) = await results(transport, 1)
    assert reply["body"] == {"ok": True}
    assert asked == [newest]
    (sent,) = [m["body"] for m in transport.sent if m["type"] == "pc.unlock.codes.v1"]
    assert sent["codes"] == ["ab" * 32]
    await process.aclose()
