"""Fakes and helpers shared by the PC lane tests."""

import asyncio
from datetime import UTC, datetime
from typing import Any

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
from uniover_agent.core.handle_command import FreshKeyHandler, Handler
from uniover_agent.core.pc.lane import PcLane

from .support import AGENT_ID, dump, envelope


class Lab:
    """Handlers falsos de TV e de PC cuja conclusão o teste controla."""

    def __init__(self) -> None:
        self.tv_gate = asyncio.Event()
        self.pc_gate = asyncio.Event()
        self.down_started = asyncio.Event()
        self.log: list[str] = []

    async def tv(self, command: Command) -> CommandResult:
        self.log.append("tv:start")
        await self.tv_gate.wait()
        self.log.append("tv:end")
        return CommandResult(command.id, ResultStatus.OK)

    async def tv_quick(self, command: Command) -> CommandResult:
        self.log.append("tv:quick")
        return CommandResult(command.id, ResultStatus.OK)

    async def pointer(self, command: Command) -> CommandResult:
        if command.body.get("scrollY"):
            self.log.append(f"scroll:{command.body['scrollY']}")
        else:
            self.log.append(f"pointer:{command.body['dx']}")
        return CommandResult(command.id, ResultStatus.OK)

    async def click(self, command: Command) -> CommandResult:
        action = command.body["action"]
        if action == "DOWN":
            # O DOWN é o lento: sem a ordem garantida, o UP chegaria antes dele.
            self.down_started.set()
            try:
                await self.pc_gate.wait()
            except asyncio.CancelledError:
                self.log.append("click:cancelled")
                raise
        self.log.append(f"click:{action}")
        return CommandResult(command.id, ResultStatus.OK)

    def release(self) -> None:
        # No mesmo registro ordenado dos handlers: prova o que veio antes e depois da soltura.
        self.log.append("release")


def build(
    lab: Lab, *, tv: Handler | None = None, timeout: float | None = None
) -> tuple[ProcessMessage, FakeTransport]:
    clock = FakeClock()
    gate = EnvelopeGate(AGENT_ID)
    transport = FakeTransport()
    handlers: dict[str, Handler] = {
        "tv.key.v1": FreshKeyHandler(tv or lab.tv),
        "pc.pointer.v1": lab.pointer,
        "pc.click.v1": lab.click,
        "pc.media.query.v1": lab.tv,
        "pc.key.v1": lab.tv_quick,
    }
    process = ProcessMessage(
        AGENT_ID,
        gate,
        HandleCommand(handlers, clock),
        EnvelopeFactory(AGENT_ID, gate, clock),
        transport,
        silent_types={"pc.pointer.v1"},
        command_timeout_seconds=timeout,
        release_inputs=lab.release,
    )
    return process, transport


def now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def pointer(dx: int) -> str:
    return dump(envelope("pc.pointer.v1", {"dx": dx, "dy": 0}, ts=now()))


def scroll(amount: int) -> str:
    body = {"dx": 0, "dy": 0, "scrollY": amount}
    return dump(envelope("pc.pointer.v1", body, ts=now()))


def click(action: str) -> str:
    return dump(envelope("pc.click.v1", {"button": "LEFT", "action": action}, ts=now()))


async def settle() -> None:
    for _ in range(10):
        await asyncio.sleep(0)


async def start_blocked_down(lab: Lab, process: ProcessMessage) -> None:
    """Manda um DOWN e só segue quando o handler dele já está de fato parado esperando."""
    await process(click("DOWN"))
    await asyncio.wait_for(lab.down_started.wait(), 1)
    assert not lab.pc_gate.is_set()
    assert lab.log == []


class Probe:
    """Handlers falsos que registram cada movimento e clique que a faixa executa."""

    def __init__(self) -> None:
        self.moves: list[tuple[str, int, int]] = []
        self.times: list[float] = []
        self.log: list[str] = []
        self.gate = asyncio.Event()
        self.refuse_moves = False

    async def pointer(self, command: Command) -> CommandResult:
        if self.refuse_moves:
            return CommandResult(command.id, ResultStatus.FAILED, "recusou", "session_locked")
        self.moves.append((command.id, command.body["dx"], command.body["dy"]))
        self.times.append(asyncio.get_running_loop().time())
        self.log.append(f"move:{command.body['dx']},{command.body['dy']}")
        return CommandResult(command.id, ResultStatus.OK)

    async def click(self, command: Command) -> CommandResult:
        if command.body["action"] == "DOWN":
            await self.gate.wait()
        self.log.append(f"click:{command.body['action']}")
        return CommandResult(command.id, ResultStatus.OK)


def make_lane(probe: Probe, **kwargs: Any) -> PcLane:
    clock = FakeClock()
    gate = EnvelopeGate(AGENT_ID)
    return PcLane(
        HandleCommand({"pc.pointer.v1": probe.pointer, "pc.click.v1": probe.click}, clock),
        EnvelopeFactory(AGENT_ID, gate, clock),
        FakeTransport(),
        silent_types={"pc.pointer.v1"},
        **kwargs,
    )


def move(dx: int, dy: int = 0, command_id: str | None = None, sent_at: str = "agora") -> Command:
    return Command(
        command_id or f"m{dx}-{dy}", "pc.pointer.v1", {"dx": dx, "dy": dy}, sent_at=sent_at
    )


def press(action: str, command_id: str) -> Command:
    return Command(command_id, "pc.click.v1", {"button": "LEFT", "action": action}, sent_at="agora")
