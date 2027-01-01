"""Shared pieces of the hang resilience tests."""

import asyncio

from uniover_agent.core import BackoffPolicy

FAST = BackoffPolicy(
    connect_timeout=0.05, send_timeout=0.05, on_connected_timeout=0.05, close_timeout=0.05
)


async def never() -> None:
    await asyncio.Event().wait()


async def ignore(raw: str | bytes) -> None:
    return None
