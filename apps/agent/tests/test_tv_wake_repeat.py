"""O sinal de ligar pela rede repetido enquanto a TV não atende (`NetworkWake.follow`)."""

from itertools import cycle, pairwise

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTvRemote
from uniover_agent.core import TvSessionManager


class Rig:
    """Uma TV fora da rede que passa a atender `answers_at` segundos depois do primeiro pacote."""

    def __init__(
        self,
        *,
        answers_at: float | None = None,
        probe_seconds: tuple[float, ...] = (0.0,),
        lost: tuple[int, ...] = (),
    ) -> None:
        self.clock = FakeClock()
        self.remote = FakeTvRemote()
        self.sent_at: list[float] = []
        self.failed: list[float] = []
        probes = cycle(probe_seconds)

        async def alive() -> bool:
            self.clock.advance(next(probes))
            return (
                answers_at is not None
                and bool(self.sent_at)
                and self.clock.monotonic() - self.sent_at[0] >= answers_at
            )

        async def wake_on_lan() -> bool:
            self.sent_at.append(self.clock.monotonic())
            return len(self.sent_at) not in lost

        self.manager = TvSessionManager(
            self.clock, self.remote, liveness=alive, wake_on_lan=wake_on_lan
        )
        self.manager.on_wake_failed(lambda: self.failed.append(self.since_first()))

    def since_first(self) -> float:
        return self.clock.monotonic() - self.sent_at[0]

    async def turn_on(self) -> list[float]:
        """Pede para ligar, espera o fim e devolve quando cada pacote saiu, a partir do primeiro."""
        await self.manager.power_on()
        await self.manager.settle()
        return [at - self.sent_at[0] for at in self.sent_at]


async def test_a_tv_that_answers_at_ten_seconds_gets_no_packet_after_it() -> None:
    rig = Rig(answers_at=10)
    assert await rig.turn_on() == [float(second) for second in range(10)]
    assert rig.manager.snapshot().connection == "hot"
    assert (rig.remote.keys, rig.failed) == ([], [])


async def test_a_tv_that_never_answers_gets_one_packet_a_second_for_forty_seconds() -> None:
    rig = Rig()
    assert await rig.turn_on() == [float(second) for second in range(40)]
    assert (rig.remote.keys, rig.failed) == ([], [40.0])


@pytest.mark.parametrize(("probe_seconds", "gap"), [(0.4, 1.0), (1.5, 1.5)])
async def test_the_time_of_the_probe_counts_in_the_interval_and_in_the_limit(
    probe_seconds: float, gap: float
) -> None:
    rig = Rig(probe_seconds=(probe_seconds,))
    sent = await rig.turn_on()
    gaps = [after - before for before, after in pairwise(sent)]
    # Só o primeiro intervalo ainda não sabe quanto o teste de vida demora.
    assert gaps == pytest.approx([1 + probe_seconds] + [gap] * (len(gaps) - 1))
    assert 40 - gap <= sent[-1] < 40
    assert rig.failed[0] <= 40 + probe_seconds


async def test_a_probe_faster_than_the_one_before_does_not_bring_the_packet_forward() -> None:
    sent = await Rig(probe_seconds=(1.5, 0.25)).turn_on()
    assert min(after - before for before, after in pairwise(sent)) >= 1


async def test_a_packet_that_fails_does_not_end_the_wait() -> None:
    rig = Rig(answers_at=10, lost=(2, 3, 4))
    assert len(await rig.turn_on()) == 10
    assert rig.manager.snapshot().connection == "hot"
    assert rig.failed == []
