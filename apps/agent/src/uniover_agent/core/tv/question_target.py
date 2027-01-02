"""The TV a question is for: a request that makes a TV ask reaches only the TV this PC drives.

The request may name the TV by the opaque id of the search (`tvId`). An API that does not name it is
answered as before.
"""

from collections.abc import Awaitable, Callable
from typing import Final

from uniover_agent.core.command_runner import AGENT_STOPPING, STOPPING_MESSAGE
from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.handle_command import Handler
from uniover_agent.core.tv.session_types import TV_UNREACHABLE

# Declared in `agent.hello.v1` once the API lists it: only then may a request carry `tvId`.
TARGET_CAPABILITY: Final = "tv.target.v1"
# The same for `tv.power.on.v1`, which an older agent refuses with a `tvId`.
POWER_ON_TARGET_CAPABILITY: Final = "tv.power.on.target.v1"
# And for `tv.power.off.v1`.
POWER_OFF_TARGET_CAPABILITY: Final = "tv.power.off.target.v1"
TV_NOT_SELECTED: Final = "tv_not_selected"
NOT_SELECTED_MESSAGE: Final = "este PC controla outra TV; escolha esta TV nele e tente de novo"


def only_for_this_tv(
    handler: Handler,
    switching: Callable[[], bool],
    is_this_tv: Callable[[str], bool],
    silent: Callable[[str], Awaitable[bool]],
) -> Handler:
    """`handler`, unless the PC is leaving this TV or the request names another one.

    `silent`: the named TV is one this PC knows and it does not answer, so choosing it is no use.
    """

    async def handle(command: Command) -> CommandResult:
        if command.body.get("cancel") is True:  # giving up asks nothing
            return await handler(command)
        if switching():
            return CommandResult(command.id, ResultStatus.FAILED, STOPPING_MESSAGE, AGENT_STOPPING)
        tv_id = command.body.get("tvId")
        if tv_id is not None and not is_this_tv(tv_id):
            if await silent(tv_id):
                detail = "a TV escolhida não responde na rede; nenhuma outra TV recebeu o pedido"
                return CommandResult(command.id, ResultStatus.FAILED, detail, TV_UNREACHABLE)
            return CommandResult(
                command.id, ResultStatus.REJECTED, NOT_SELECTED_MESSAGE, TV_NOT_SELECTED
            )
        return await handler(command)

    return handle
