"""The cause of a command the TV did not take, when this PC knows more than "no answer"."""

import logging
from collections.abc import Awaitable, Callable
from dataclasses import replace
from typing import Final

from uniover_agent.core.domain import Command, CommandResult
from uniover_agent.core.handle_command import Handler
from uniover_agent.core.tv.session_types import TV_UNREACHABLE

_log = logging.getLogger(__name__)

# The TV did not answer and its address is on no network of this PC. The API passes the code to the
# app and keeps it in the record of the command.
TV_OTHER_NETWORK: Final = "tv_other_network"


def name_other_network(handler: Handler, elsewhere: Callable[[], Awaitable[bool]]) -> Handler:
    """Only `tv_unreachable` may turn into `tv_other_network`: a refusal of the TV keeps its own."""

    async def handle(command: Command) -> CommandResult:
        result = await handler(command)
        if result.code != TV_UNREACHABLE:
            return result
        try:
            if not await elsewhere():
                return result
        except Exception:
            _log.debug("não consegui comparar a rede da TV com as do PC", exc_info=True)
            return result
        return replace(result, code=TV_OTHER_NETWORK, detail="a TV está em outra rede")

    return handle
