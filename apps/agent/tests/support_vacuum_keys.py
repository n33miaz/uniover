"""The phone and the robot of a delivery, faked. Every value here is invented."""

import asyncio
import json
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Final

from uniover_agent.adapters.fakes import FakeSecretStore
from uniover_agent.ports.vacuum import Controls, VacuumReading, VacuumRobot

from .support_tv_access import seal as seal_text

SEAL_FILE: Final = Path(__file__).resolve().parents[3] / "contracts" / "vacuum" / "seal.v1.json"
PURPOSE: Final = "uniover-vacuum-key-v1"
AGENT: Final = "pc-casa"
ROBOT: Final = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e01"
OTHER_ROBOT: Final = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e03"
FIRST: Final = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e02"
SECOND: Final = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e04"
CONTENT: Final = {
    "key": "Made-Up+Key#0001",
    "device": "madeupdevice00000001",
    "product": "madeupproduct",
    "version": "3.3",
    "address": "192.0.2.50",
}


def seal(  # noqa: PLR0913 - one for each authenticated value
    public_key: str,
    content: str | None = None,
    *,
    purpose: str = PURPOSE,
    agent: str = AGENT,
    robot: str = ROBOT,
    transfer: str = FIRST,
) -> str:
    """What the app does with the key of a robot."""
    text = json.dumps(CONTENT) if content is None else content
    return seal_text(public_key, text, purpose=purpose, agent=agent, tv=robot, transfer=transfer)


CONTROLS: Final[Controls] = [
    {"id": "power", "kind": "switch", "place": "main", "label": "Ligado", "value": True}
]


class FakeVacuum:
    """`answer` is the address where the robot answers, or what it raises."""

    def __init__(self) -> None:
        self.answer: str | Exception = CONTENT["address"]
        self.read_robots: list[VacuumRobot] = []
        self.commands: list[tuple[VacuumRobot, str, str | bool | None]] = []
        self.during: Callable[[], Awaitable[object]] | None = None

    async def read(self, robot: VacuumRobot) -> VacuumReading:
        self.read_robots.append(robot)
        return VacuumReading(CONTROLS, await self._said())

    async def command(self, robot: VacuumRobot, control: str, value: str | bool | None) -> Controls:
        self.commands.append((robot, control, value))
        await self._said()
        return CONTROLS

    async def _said(self) -> str:
        await asyncio.sleep(0)  # like a real robot, lets the other tasks run
        if self.during is not None:
            await self.during()
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


type Names = set[str]  # `set` is a method of the store below


class BrokenStore(FakeSecretStore):
    """A vault that fails in the calls named in `broken`: `set vacuum-robots`, for example."""

    def __init__(self) -> None:
        super().__init__()
        self.broken: Names = set()

    def _check(self, call: str) -> None:
        if call in self.broken:
            raise OSError(f"{CONTENT['key']} {CONTENT['device']} {CONTENT['address']}")

    def get(self, name: str) -> str | None:
        self._check(f"get {name}")
        return super().get(name)

    def set(self, name: str, value: str) -> None:
        self._check(f"set {name}")
        super().set(name, value)

    def delete(self, name: str) -> None:
        self._check(f"delete {name}")
        super().delete(name)

    @property
    def names(self) -> Names:
        return set(self._data)
