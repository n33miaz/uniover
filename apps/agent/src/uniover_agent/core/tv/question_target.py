"""The TV a question is for: a request that makes a TV ask reaches only the TV this PC drives.

The request may name the TV by the opaque id of the search (`tvId`). An API that does not name it is
answered as before.
"""

from collections.abc import Callable
from typing import Final

from uniover_agent.core.command_runner import AGENT_STOPPING, STOPPING_MESSAGE
from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.handle_command import Handler

# Declared in `agent.hello.v1` once the API lists it: only then may a request carry `tvId`.
TARGET_CAPABILITY: Final = "tv.target.v1"
TV_NOT_SELECTED: Final = "tv_not_selected"


def only_for_this_tv(
    handler: Handler, switching: Callable[[], bool], is_this_tv: Callable[[str], bool]
) -> Handler:
    """`handler`, unless the PC is leaving this TV or the request names another one."""

    async def handle(command: Command) -> CommandResult:
        if command.body.get("cancel") is True:  # giving up asks nothing
            return await handler(command)
        if switching():
            return CommandResult(command.id, ResultStatus.FAILED, STOPPING_MESSAGE, AGENT_STOPPING)
        tv_id = command.body.get("tvId")
        if tv_id is not None and not is_this_tv(tv_id):
            detail = "este PC controla outra TV; escolha esta TV nele e tente de novo"
            return CommandResult(command.id, ResultStatus.REJECTED, detail, TV_NOT_SELECTED)
        return await handler(command)

    return handle
