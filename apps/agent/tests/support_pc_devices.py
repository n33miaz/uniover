"""Shared setup for PC device tests."""

import asyncio

from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.core import (
    Command,
    CommandResult,
    EnvelopeFactory,
    EnvelopeGate,
    HandleCommand,
    ResultStatus,
)
from uniover_agent.core.pc.devices import DeviceApprovals
from uniover_agent.core.pc.lane import PcLane
from uniover_agent.ports.pc_devices import ApprovalScope, DeviceRecord

from .support import AGENT_ID

DEVICE = "3fa9c10d7be2465a3fa9c10d7be2465a"


class Memory:
    """A fake file-backed device store."""

    def __init__(self, records: dict[str, DeviceRecord] | None = None) -> None:
        self.records = dict(records or {})
        self.saves = 0
        self.seen = False

    def api_seen(self) -> bool:
        return self.seen

    def mark_api_seen(self) -> None:
        self.seen = True

    def load(self) -> dict[str, DeviceRecord]:
        return dict(self.records)

    def save(self, records: dict[str, DeviceRecord]) -> None:
        self.records = dict(records)
        self.saves += 1


class Prompt:
    """A fake owner prompt."""

    def __init__(self) -> None:
        self.asked: list[str] = []
        self.codes: list[str] = []
        self.gate = asyncio.Event()
        self.answers: list[bool | None] = []
        self.active = 0
        self.peak = 0
        self.closed = False

    async def ask(
        self, name: str, scope: ApprovalScope = ApprovalScope.CONTROL, code: str = ""
    ) -> bool | None:
        self.asked.append(name)
        self.codes.append(code)
        self.active += 1
        self.peak = max(self.peak, self.active)
        try:
            await self.gate.wait()
            return self.answers.pop(0) if self.answers else True
        finally:
            self.active -= 1

    async def aclose(self) -> None:
        self.closed = True


async def settle() -> None:
    for _ in range(20):
        await asyncio.sleep(0)


class Clockwork:
    def __init__(self) -> None:
        self.now = 1_000.0

    def __call__(self) -> float:
        return self.now


ANNOUNCED: list[tuple[str, str]] = []


def make(
    prompt: Prompt | None = None,
    memory: Memory | None = None,
    *,
    answered: bool = True,
    supports: bool = True,
) -> tuple[DeviceApprovals, Prompt, Memory, Clockwork]:
    prompt = prompt or Prompt()
    memory = memory or Memory()
    clock = Clockwork()
    approvals = DeviceApprovals(memory, prompt, now=clock, ask_on_pc=True)
    ANNOUNCED.clear()
    approvals.bind_api(
        answered=lambda: answered,
        supports=lambda: supports,
        announce=lambda device, state: ANNOUNCED.append((device, state)),
    )
    return approvals, prompt, memory, clock


class Probe:
    def __init__(self) -> None:
        self.log: list[str] = []

    async def click(self, command: Command) -> CommandResult:
        self.log.append(f"click:{command.body['action']}")
        return CommandResult(command.id, ResultStatus.OK)

    async def pointer(self, command: Command) -> CommandResult:
        self.log.append("move")
        return CommandResult(command.id, ResultStatus.OK)


def lane_with(
    approvals: DeviceApprovals, probe: Probe, closed: list[str]
) -> tuple[PcLane, FakeTransport]:
    clock = FakeClock()
    transport = FakeTransport()
    lane = PcLane(
        HandleCommand(
            {
                "pc.click.v1": probe.click,
                "pc.pointer.v1": probe.pointer,
                "pc.power.v1": probe.click,
            },
            clock,
        ),
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
        transport,
        silent_types={"pc.pointer.v1"},
        on_cloud_pc_input=lambda *a: closed.append("direct-closed"),
        devices=approvals,
    )
    return lane, transport


def click(command_id: str, device: str | None = DEVICE) -> Command:
    return Command(
        command_id,
        "pc.click.v1",
        {"button": "LEFT", "action": "CLICK"},
        device_id=device,
        device_name="iPhone (Safari)" if device else None,
    )


def results(transport: FakeTransport) -> dict[str, str]:
    return {
        m["correlationId"]: (m["body"].get("error") or {}).get("code", "") for m in transport.sent
    }
