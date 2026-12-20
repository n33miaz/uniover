"""Routing of TV commands across the connection and TV event loops."""

import asyncio
from collections.abc import Awaitable, Callable
from typing import cast
from unittest.mock import AsyncMock, Mock

from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.adapters.pc_input_thread import PcInputThread
from uniover_agent.composition.connection import build_handler
from uniover_agent.composition.tv import TvSetup
from uniover_agent.composition.tv_lane import TvLaneHop
from uniover_agent.core import Command, CommandResult, ResultStatus


async def test_tv_presence_queues_without_blocking_the_connection() -> None:
    presence = Command("presence", "tv.presence.v1")
    key = Command("key", "tv.key.v1", {"key": "HOME"})
    presence_handler = AsyncMock(return_value=CommandResult(presence.id, ResultStatus.OK))
    key_handler = AsyncMock(return_value=CommandResult(key.id, ResultStatus.OK))
    tv = cast(TvSetup, Mock(spec=TvSetup, silent_commands={presence.type}))
    tv.handlers = {presence.type: presence_handler, key.type: key_handler}

    async def run_on_tv(factory: Callable[[], Awaitable[CommandResult]]) -> CommandResult:
        return await factory()

    host = Mock(spec=PcInputThread, call=AsyncMock(side_effect=run_on_tv))
    hop = TvLaneHop(asyncio.get_running_loop(), cast(PcInputThread, host))
    dispatch = build_handler(FakeClock(), tv=tv, tv_hop=hop)

    assert await dispatch(presence) == CommandResult(presence.id, ResultStatus.OK)
    host.post.assert_called_once()
    host.call.assert_not_awaited()
    presence_handler.assert_not_awaited()

    assert await dispatch(key) == CommandResult(key.id, ResultStatus.OK)
    key_handler.assert_awaited_once_with(key)
    host.call.assert_awaited_once()
    host.post.assert_called_once()
