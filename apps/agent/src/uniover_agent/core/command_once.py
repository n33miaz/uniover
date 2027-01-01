"""One touch is done once: what was already done for an operation is answered, not done again.

The browser may send a request again by itself when the connection ends without an answer, and the
second one may reach another server. Both carry the same `operationId`, and this agent is the only
point the two have in common. Each lane keeps its own memory and uses it only on its own loop."""

import asyncio
import logging
import time
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, replace
from typing import Final

from uniover_agent.core.domain import Command, CommandResult, ResultStatus

_log = logging.getLogger(__name__)

# Declared in the `hello` (only to an API that lists it): the commands of the TV and the scroll may
# carry `operationId`, and the same operation is done once.
ONCE_CAPABILITY: Final = "command.once.v1"
# The browser sends the request again at once; the API waits up to 25 s for the agent to return.
ONCE_SECONDS: Final = 120.0
ONCE_CAPACITY: Final = 512
# What changes something. A question is left out: its answer travels apart, for each request.
_PREFIXES: Final = ("tv.key.", "tv.text.", "pc.click.", "pc.key.", "pc.text.")
_TYPES: Final = frozenset(
    {
        "tv.app.launch.v1",
        "tv.settings.open.v1",
        "tv.input.select.v1",
        "tv.power.off.v1",
        "tv.power.on.v1",
        "pc.pointer.v1",
        "pc.pointer.zoom.v1",
        "pc.media.v1",
        "pc.volume.v1",
        "pc.app.launch.v1",
        "pc.clipboard.set.v1",
        "pc.power.v1",
        "pc.power.v2",
    }
)
_CUT: Final = "o comando foi interrompido e pode não ter terminado"


@dataclass(slots=True)
class _Done:
    """The first command of an operation and, once it ends, its result."""

    command_id: str
    at: float
    result: asyncio.Future[CommandResult]


class CommandOnce:
    """Remembers the last operations, bounded in number and in time, only in memory."""

    def __init__(self, monotonic: Callable[[], float] = time.monotonic) -> None:
        self._monotonic = monotonic
        self._operations: OrderedDict[tuple[str | None, str], _Done] = OrderedDict()
        # The id of each repeated command and the one that was done in its place.
        self._repeats: OrderedDict[str, str] = OrderedDict()

    def __len__(self) -> int:
        return len(self._operations)

    async def run(
        self, command: Command, execute: Callable[[], Awaitable[CommandResult]]
    ) -> CommandResult:
        """Runs `execute`, or answers with the result of the first command of the same operation
        (waiting for it when it is still being done)."""
        known = self._find(command)
        if known is not None:
            self._repeats[command.id] = known.command_id
            while len(self._repeats) > ONCE_CAPACITY:
                self._repeats.popitem(last=False)
            # `wait` and not `await`: a second that is cancelled leaves the first alone.
            await asyncio.wait([known.result])
            return replace(known.result.result(), command_id=command.id)
        entry = self._remember(command)
        if entry is None:
            return await execute()
        try:
            result = await execute()
        except BaseException:
            # Nobody knows how far it went: it is never done again, and never said to be done.
            entry.result.set_result(CommandResult(command.id, ResultStatus.FAILED, _CUT))
            raise
        entry.result.set_result(result)
        return result

    def first(self, command: Command) -> bool:
        """For a command without an answer: whether it is the first of its operation."""
        if self._find(command) is not None:
            return False
        entry = self._remember(command)
        if entry is not None:
            entry.result.set_result(CommandResult(command.id, ResultStatus.OK))
        return True

    def original(self, command_id: str) -> str:
        """The command that was done in the place of this one; itself when it was not a repeat."""
        return self._repeats.get(command_id, command_id)

    def _find(self, command: Command) -> _Done | None:
        key = _key(command)
        if key is None:
            return None
        now = self._monotonic()
        # In the order of arrival: the oldest come first.
        while self._operations and now - next(iter(self._operations.values())).at > ONCE_SECONDS:
            self._operations.popitem(last=False)
        known = self._operations.get(key)
        if known is not None:
            _log.info("operação %s repetida: %s não é feito de novo", key[1], command.type)
        return known

    def _remember(self, command: Command) -> _Done | None:
        key = _key(command)
        if key is None:
            return None
        if len(self._operations) >= ONCE_CAPACITY:
            self._operations.popitem(last=False)
        entry = _Done(command.id, self._monotonic(), asyncio.get_running_loop().create_future())
        self._operations[key] = entry
        return entry


def _key(command: Command) -> tuple[str | None, str] | None:
    if command.operation_id is None:
        return None
    if command.type not in _TYPES and not command.type.startswith(_PREFIXES):
        return None
    return command.device_id, command.operation_id
