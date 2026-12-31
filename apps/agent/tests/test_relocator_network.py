"""Testes diretos do acompanhamento das redes do PC, com relógio virtual."""

import logging

import pytest

from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.core.tv.relocator_network import NetworkChangeTracker

STABLE = 10.0
BURST = 60.0
MEMORY = 600.0

# Faixas reservadas para documentação (RFC 5737).
HOME = ("192.0.2.0/24",)
OFFICE = ("198.51.100.0/24",)
CAFE = ("203.0.113.0/24",)
NOTHING: tuple[str, ...] = ()


class Networks:
    """Leitura das redes controlada pelo teste."""

    def __init__(self) -> None:
        self.current: tuple[str, ...] = HOME
        self.error: Exception | None = None

    async def __call__(self) -> tuple[str, ...]:
        if self.error is not None:
            raise self.error
        return self.current


class Harness:
    def __init__(self) -> None:
        self.clock = FakeClock()
        self.networks = Networks()
        self.tracker = NetworkChangeTracker(
            self.clock,
            self.networks,
            stable_seconds=STABLE,
            burst_interval_seconds=BURST,
            memory_seconds=MEMORY,
            poll_seconds=5.0,
        )

    async def read(self, networks: tuple[str, ...], after: float = 0.0) -> bool:
        self.clock.advance(after)
        self.networks.current = networks
        return await self.tracker.poll()

    async def switch(self, networks: tuple[str, ...], after: float = 0.0) -> bool:
        """Troca de rede e espera ela ficar estável."""
        await self.read(networks, after)
        return await self.read(networks, STABLE)


@pytest.fixture
async def home() -> Harness:
    """Acompanhamento que já leu a rede inicial."""
    harness = Harness()
    await harness.read(HOME)
    return harness


@pytest.mark.parametrize(
    ("requested", "applied"), [(-1.0, 0.1), (0.0, 0.1), (0.1, 0.1), (7.5, 7.5)]
)
def test_poll_interval_has_a_floor(requested: float, applied: float) -> None:
    tracker = NetworkChangeTracker(
        FakeClock(),
        None,
        stable_seconds=STABLE,
        burst_interval_seconds=BURST,
        memory_seconds=MEMORY,
        poll_seconds=requested,
    )

    assert tracker.poll_seconds == applied


async def test_without_a_signature_reader_it_stays_disabled() -> None:
    tracker = NetworkChangeTracker(
        FakeClock(),
        None,
        stable_seconds=STABLE,
        burst_interval_seconds=BURST,
        memory_seconds=MEMORY,
        poll_seconds=5.0,
    )

    assert tracker.enabled is False
    assert await tracker.poll() is False
    assert await tracker.take_change() is False
    assert tracker.take_back() is False


async def test_first_reading_is_only_the_baseline() -> None:
    harness = Harness()

    assert harness.tracker.enabled is True
    assert await harness.read(HOME) is False
    assert await harness.read(HOME, STABLE) is False
    assert await harness.tracker.take_change() is False
    assert harness.tracker.take_back() is False


async def test_change_counts_only_after_being_stable(home: Harness) -> None:
    assert await home.read(OFFICE) is False
    assert await home.read(OFFICE, STABLE - 1) is False
    assert await home.read(OFFICE, 1) is True
    assert home.tracker.burst_is_new is True


async def test_change_is_reported_until_taken_once(home: Harness) -> None:
    await home.switch(OFFICE)

    assert await home.read(OFFICE) is True
    assert await home.tracker.take_change() is True
    assert await home.tracker.take_change() is False
    assert await home.read(OFFICE) is False


async def test_take_change_reads_the_network_itself(home: Harness) -> None:
    home.networks.current = OFFICE
    assert await home.tracker.take_change() is False

    home.clock.advance(STABLE)

    assert await home.tracker.take_change() is True


async def test_taking_a_change_is_logged(home: Harness, caplog: pytest.LogCaptureFixture) -> None:
    await home.switch(OFFICE)

    with caplog.at_level(logging.INFO):
        await home.tracker.take_change()
        await home.tracker.take_change()

    assert [record.levelno for record in caplog.records] == [logging.INFO]


async def test_flapping_back_cancels_the_candidate(home: Harness) -> None:
    await home.read(OFFICE)
    await home.read(HOME, STABLE - 1)

    assert await home.read(OFFICE, 1) is False
    assert await home.read(OFFICE, STABLE - 1) is False
    assert await home.read(OFFICE, 1) is True


async def test_another_candidate_restarts_the_wait(home: Harness) -> None:
    await home.read(OFFICE)

    assert await home.read(CAFE, STABLE) is False
    assert await home.read(CAFE, STABLE - 1) is False
    assert await home.read(CAFE, 1) is True


async def test_order_of_the_addresses_is_not_a_change(home: Harness) -> None:
    await home.switch(HOME + OFFICE)
    await home.tracker.take_change()

    assert await home.switch(OFFICE + HOME) is False


async def test_new_network_bursts_even_right_after_another(home: Harness) -> None:
    await home.switch(OFFICE)
    await home.tracker.take_change()

    assert await home.switch(CAFE) is True
    assert home.tracker.burst_is_new is True


async def test_known_network_does_not_burst_within_the_interval(home: Harness) -> None:
    await home.switch(OFFICE)
    await home.tracker.take_change()

    assert await home.switch(HOME, BURST - STABLE - 1) is False
    assert await home.tracker.take_change() is False


async def test_known_network_bursts_again_after_the_interval(home: Harness) -> None:
    await home.switch(OFFICE)
    await home.tracker.take_change()

    assert await home.switch(HOME, BURST - STABLE) is True
    assert home.tracker.burst_is_new is False


@pytest.mark.parametrize(("away", "is_new"), [(MEMORY, False), (MEMORY + 1, True)])
async def test_network_is_forgotten_after_the_memory_window(
    home: Harness, away: float, is_new: bool
) -> None:
    await home.switch(OFFICE)
    await home.tracker.take_change()

    # HOME foi vista pela última vez na primeira leitura, em t=0.
    assert await home.switch(HOME, away - 2 * STABLE) is True
    assert home.tracker.burst_is_new is is_new


async def test_staying_on_a_network_keeps_it_remembered(home: Harness) -> None:
    await home.read(HOME, MEMORY)
    await home.switch(OFFICE, 1)
    await home.tracker.take_change()

    assert await home.switch(HOME, BURST) is True
    assert home.tracker.burst_is_new is False


async def test_return_of_the_same_network_is_back_and_not_a_change(home: Harness) -> None:
    assert await home.read(NOTHING) is False
    assert home.tracker.take_back() is False

    assert await home.read(HOME, 1) is True
    assert await home.tracker.take_change() is False
    assert home.tracker.take_back() is True
    assert home.tracker.take_back() is False
    assert await home.read(HOME) is False


async def test_network_appearing_after_an_empty_first_reading_is_back() -> None:
    harness = Harness()
    await harness.read(NOTHING)

    assert await harness.read(HOME, 1) is True
    assert harness.tracker.take_back() is True
    assert await harness.tracker.take_change() is False


@pytest.mark.parametrize(("gap", "reported"), [(BURST - 1, False), (BURST, True)])
async def test_return_is_reported_at_most_once_per_interval(
    home: Harness, gap: float, reported: bool
) -> None:
    await home.read(NOTHING)
    await home.read(HOME)
    home.tracker.take_back()

    await home.read(NOTHING)

    assert await home.read(HOME, gap) is reported
    assert home.tracker.take_back() is reported
    # A volta descartada não reaparece depois.
    assert await home.read(HOME, BURST) is False


async def test_coming_back_on_another_network_still_waits_for_stability(home: Harness) -> None:
    await home.read(NOTHING)

    assert await home.read(OFFICE, 1) is True
    assert home.tracker.take_back() is True
    assert await home.tracker.take_change() is False

    home.clock.advance(STABLE)

    assert await home.tracker.take_change() is True
    assert home.tracker.burst_is_new is True


async def test_empty_reading_keeps_a_pending_change(home: Harness) -> None:
    await home.switch(OFFICE)

    assert await home.read(NOTHING) is True
    assert await home.tracker.take_change() is True


async def test_failed_reading_is_logged_once_per_failure_streak(
    home: Harness, caplog: pytest.LogCaptureFixture
) -> None:
    home.networks.error = OSError("unavailable")
    assert await home.tracker.poll() is False
    assert await home.tracker.poll() is False
    assert len(caplog.records) == 1

    home.networks.error = None
    await home.tracker.poll()
    home.networks.error = OSError("unavailable")
    await home.tracker.poll()

    assert [record.levelno for record in caplog.records] == [logging.ERROR, logging.ERROR]


async def test_failed_reading_is_not_a_lost_network(home: Harness) -> None:
    home.networks.error = OSError("unavailable")
    await home.tracker.poll()
    home.networks.error = None

    assert await home.read(HOME) is False
    assert home.tracker.take_back() is False


async def test_failed_reading_keeps_a_pending_change(home: Harness) -> None:
    await home.switch(OFFICE)
    home.networks.error = OSError("unavailable")

    assert await home.tracker.poll() is True
    assert await home.tracker.take_change() is True
    assert await home.tracker.poll() is False


async def test_failed_reading_keeps_a_pending_return(home: Harness) -> None:
    await home.read(NOTHING)
    await home.read(HOME)
    home.networks.error = OSError("unavailable")

    assert await home.tracker.poll() is True
    assert home.tracker.take_back() is True
