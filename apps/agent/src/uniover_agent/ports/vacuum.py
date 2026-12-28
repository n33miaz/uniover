"""Port of the robot vacuum: what the agent asks of one on the local network."""

from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any, Protocol

# The `controls` of `vacuum.state.v1`, ready to be sent.
type Controls = list[dict[str, Any]]


class Refusal(StrEnum):
    """The codes of `contracts/README.md`. `UNCERTAIN`: a command left and nothing confirmed it."""

    UNREACHABLE = "unreachable"
    NOT_PAIRED = "not_paired"
    NOT_KNOWN = "not_known"
    INVALID = "invalid"
    FAILED = "failed"
    UNCERTAIN = "uncertain"


class VacuumRefused(Exception):  # noqa: N818 - reads as a fact, not as a generic error
    """`code` is stable and is all that this says: no address, key or text of another exception."""

    def __init__(self, code: Refusal) -> None:
        super().__init__(code.value)
        self.code = code


@dataclass(frozen=True, slots=True)
class VacuumRobot:
    """`device` is the id at the maker. What is private stays out of the text of the object."""

    product: str
    version: str
    device: str = field(repr=False)
    address: str = field(repr=False)
    key: str = field(repr=False)


@dataclass(frozen=True, slots=True)
class VacuumReading:
    """`address` is where the robot answered: another one than was given when it moved."""

    controls: Controls
    address: str = field(repr=False)


class RobotVacuum(Protocol):
    """Both raise `VacuumRefused`."""

    async def read(self, robot: VacuumRobot) -> VacuumReading:
        """What the robot says now. One that left its address is looked for, once."""
        ...

    async def command(self, robot: VacuumRobot, control: str, value: str | bool | None) -> Controls:
        """Sends one command once, and gives what the robot says after it. `value` is `None` in an
        action. `UNREACHABLE` and `NOT_PAIRED`: nothing was sent."""
        ...
