"""Montagem comum dos testes do modo da TV."""

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTvRemote
from uniover_agent.core import TvSessionError, TvSessionManager, TvState
from uniover_agent.core.domain import TvMode
from uniover_agent.core.tv.presence import TvPresenceStatus

AGENT_ID = "pc-casa"


class Rig:
    def __init__(
        self, remote: FakeTvRemote | None = None, *, hibernate_seconds: float = 100_000
    ) -> None:
        self.clock = FakeClock()
        self.remote = remote or FakeTvRemote()
        self.network = True
        self.manager = TvSessionManager(
            self.clock, self.remote, liveness=self._liveness, hibernate_seconds=hibernate_seconds
        )
        self.states: list[TvState] = []
        self.manager.subscribe(self.states.append)

    async def _liveness(self) -> bool:
        return self.network

    def status(self) -> TvPresenceStatus:
        presence = self.manager.presence
        assert presence is not None
        return presence.status

    def mode(self) -> TvMode | None:
        return self.manager.snapshot().mode


class StandbyRemote(FakeTvRemote):
    power_mode: TvMode | None = "standby"


async def failed_open(rig: Rig) -> None:
    with pytest.raises(TvSessionError):
        await rig.manager.wake()
