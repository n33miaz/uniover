"""What the files service holds and answers with: its settings, the transfer and the channel it
keeps, and the refusals of a command."""

import uuid
from dataclasses import dataclass
from typing import Final

from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.pc.devices import DEVICE_DENIED, DEVICE_UNKNOWN, DeviceDecision
from uniover_agent.core.pc.files.transfer import FilesChannel, Job

_REFUSED_DEVICE: Final = {
    DeviceDecision.DENIED: DEVICE_DENIED,
    DeviceDecision.UNKNOWN: DEVICE_UNKNOWN,
}


@dataclass(frozen=True, slots=True)
class FilesSettings:
    # How long an accepted transfer keeps its turn while the phone has not opened the channel.
    pick_up_seconds: float = 30.0
    max_lifetime_seconds: float = 900.0
    accept_timeout_seconds: float = 12.0
    tick_seconds: float = 0.5
    # How often the copies the phone already downloaded are looked at.
    sent_tick_seconds: float = 300.0
    # On: every offer has to prove its key, as in the control. Off: an app that never proved one is
    # still accepted by its device id; after the first proof, only that key is.
    bind_to_key: bool = False


@dataclass(slots=True)
class _Current:
    job: Job
    device: str | None
    since: float


@dataclass(slots=True)
class _Open:
    session: str
    parent: str
    channel: FilesChannel
    deadline: float
    device: str | None
    # The owner also allowed the file manager to the key at the other end.
    manager: bool


class _Refused(Exception):  # noqa: N818 - an answer, not an error
    """A command that ends with a code that is not about a file."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code: Final = code


def _own_id(value: object) -> str:
    """The id in the one spelling the names of the parts use."""
    return str(uuid.UUID(str(value)))


def _refused(command: Command, code: str) -> CommandResult:
    return CommandResult(command.id, ResultStatus.REJECTED, "pedido de arquivo recusado", code)
