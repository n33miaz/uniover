"""Power readings that arrive while the TV session channels close."""

import asyncio

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTvRemote
from uniover_agent.core import TvSessionManager, TvState
from uniover_agent.core.domain import TvMode


class GatedCloseRemote(FakeTvRemote):
    """Segura o fechamento em um evento para entregar avisos enquanto o canal fecha."""

    def __init__(self, power_mode: TvMode | None = "standby") -> None:
        super().__init__()
        self.power_mode = power_mode
        self.closing = asyncio.Event()
        self.release = asyncio.Event()

    async def disconnect(self) -> None:
        self.disconnects += 1
        self.closing.set()
        await self.release.wait()
        self._connected = False


@pytest.mark.parametrize("reported_mode", ["standby", "off"])
@pytest.mark.parametrize("initial_power", [False, True])
@pytest.mark.parametrize("drop_first", [False, True])
async def test_power_reading_while_channels_close_keeps_mode_when_channel_drops(
    reported_mode: TvMode, initial_power: bool, drop_first: bool
) -> None:
    clock = FakeClock()
    remote = GatedCloseRemote(reported_mode)
    manager = TvSessionManager(clock, remote)
    states: list[TvState] = []
    manager.subscribe(states.append)

    await manager.wake()
    remote.push_power(initial_power)
    clock.advance(300)

    hibernating = asyncio.create_task(manager.hibernate_if_idle())
    await remote.closing.wait()
    if drop_first:
        remote.drop()
        remote.push_power(False)
    else:
        remote.push_power(False)
        remote.drop()
    remote.release.set()

    assert await hibernating is True
    await manager.settle()
    assert manager.snapshot() == TvState("unknown", None, None, "hibernating", mode=reported_mode)
    assert manager.presence is not None
    assert manager.presence.status == reported_mode
    assert "disconnected" not in {state.connection for state in states}
    assert remote.disconnects == 1


async def test_standby_arriving_while_channels_close_survives_trailing_off_without_detail() -> None:
    clock = FakeClock()
    remote = GatedCloseRemote("standby")
    manager = TvSessionManager(clock, remote)

    await manager.wake()
    remote.push_power(True)
    clock.advance(300)

    hibernating = asyncio.create_task(manager.hibernate_if_idle())
    await remote.closing.wait()
    remote.push_power(False)
    remote.power_mode = None
    remote.push_power(False)
    remote.release.set()

    assert await hibernating is True
    assert manager.snapshot() == TvState("unknown", None, None, "hibernating", mode="standby")


async def test_turning_on_while_channels_close_clears_standby_before_off_without_detail() -> None:
    clock = FakeClock()
    remote = GatedCloseRemote("standby")
    manager = TvSessionManager(clock, remote)

    await manager.wake()
    remote.push_power(False)
    assert manager.snapshot().mode == "standby"
    clock.advance(300)

    hibernating = asyncio.create_task(manager.hibernate_if_idle())
    await remote.closing.wait()
    remote.push_power(True)
    remote.power_mode = None
    remote.push_power(False)
    remote.release.set()

    assert await hibernating is True
    assert manager.snapshot() == TvState("unknown", None, None, "hibernating", mode="off")
