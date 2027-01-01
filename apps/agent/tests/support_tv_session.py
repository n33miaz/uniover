"""Setup shared by the TV session tests."""

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTvRemote
from uniover_agent.core import SessionState, TvSessionError, TvSessionManager, TvState
from uniover_agent.ports import TvCertificateRefused


def state_of(manager: TvSessionManager) -> SessionState:
    # Função à parte: o mypy estreita `manager.state` depois de um `assert` e acusaria o próximo.
    return manager.state


class Rig:
    """Gerenciador com relógio e controle falsos, mais tudo o que ele publicou."""

    def __init__(self, **kwargs: float) -> None:
        self.clock = FakeClock()
        self.remote = FakeTvRemote()
        self.manager = TvSessionManager(self.clock, self.remote, **kwargs)  # type: ignore[arg-type]
        self.states: list[TvState] = []
        self.repairs = 0
        self.manager.subscribe(self.states.append)
        self.manager.on_needs_repair(self._repair)

    def _repair(self) -> None:
        self.repairs += 1


async def refused_until_not_paired(rig: Rig) -> None:
    """Leva a TV a `not_paired` por recusas confirmadas (três, com o intervalo entre elas)."""
    rig.remote.connect_errors = [TvCertificateRefused("recusado") for _ in range(50)]
    for _ in range(3):
        with pytest.raises(TvSessionError):
            await rig.manager.wake()
        rig.clock.advance(30)
    assert rig.manager.snapshot().connection == "not_paired"
