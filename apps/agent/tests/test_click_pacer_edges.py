"""Casos de borda do ClickPacer: intervalo zero, relógio para trás, rajadas e limites."""

import asyncio

import pytest

from uniover_agent.core.pc.click_pacer import MAX_PACE_SECONDS, ClickPacer


class Clock:
    def __init__(self, now: float = 100.0) -> None:
        self.now = now
        self.sleeps: list[float] = []

    def monotonic(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds


def make() -> tuple[ClickPacer, Clock]:
    clock = Clock()
    return ClickPacer(clock.monotonic, clock.sleep), clock


def blocked_pacer() -> tuple[ClickPacer, list[asyncio.Event]]:
    started: list[asyncio.Event] = []

    async def blocked_sleep(_seconds: float) -> None:
        event = asyncio.Event()
        started.append(event)
        await event.wait()

    return ClickPacer(lambda: 0.0, blocked_sleep), started


async def test_wait_without_a_previous_click_returns_at_once() -> None:
    pacer, clock = make()
    await pacer.wait("LEFT", 0.3)
    assert clock.sleeps == []


@pytest.mark.parametrize("gap", [0.0, -0.1, -1000.0])
async def test_zero_or_negative_gap_never_sleeps(gap: float) -> None:
    pacer, clock = make()
    pacer.mark("LEFT")
    await pacer.wait("LEFT", gap)
    assert clock.sleeps == []


async def test_a_different_button_never_sleeps() -> None:
    pacer, clock = make()
    pacer.mark("LEFT")
    await pacer.wait("RIGHT", 0.3)
    assert clock.sleeps == []


async def test_mark_replaces_the_previous_button() -> None:
    pacer, clock = make()
    pacer.mark("LEFT")
    pacer.mark("RIGHT")
    await pacer.wait("LEFT", 0.3)
    assert clock.sleeps == []
    await pacer.wait("RIGHT", 0.3)
    assert clock.sleeps == [pytest.approx(0.3)]


async def test_wait_does_not_mark_by_itself() -> None:
    pacer, clock = make()
    pacer.mark("LEFT")
    await pacer.wait("LEFT", 0.2)
    await pacer.wait("LEFT", 0.2)  # o relógio já andou 0.2: nada falta
    assert clock.sleeps == [pytest.approx(0.2)]


async def test_waits_only_what_is_missing() -> None:
    pacer, clock = make()
    pacer.mark("LEFT")
    clock.now += 0.1
    await pacer.wait("LEFT", 0.3)
    assert clock.sleeps == [pytest.approx(0.2)]


async def test_elapsed_exactly_equal_to_gap_does_not_sleep() -> None:
    pacer, clock = make()
    pacer.mark("LEFT")
    clock.now += 0.25
    await pacer.wait("LEFT", 0.25)
    assert clock.sleeps == []


async def test_elapsed_beyond_gap_does_not_sleep() -> None:
    pacer, clock = make()
    pacer.mark("LEFT")
    clock.now += 10.0
    await pacer.wait("LEFT", 0.3)
    assert clock.sleeps == []


async def test_clock_going_backwards_never_waits_more_than_the_gap() -> None:
    pacer, clock = make()
    pacer.mark("LEFT")
    clock.now -= 50.0  # elapsed negativo: sem o teto a espera seria de 50,3 s
    await pacer.wait("LEFT", 0.3)
    assert clock.sleeps == [pytest.approx(0.3)]


async def test_clock_going_backwards_respects_the_contract_cap() -> None:
    pacer, clock = make()
    pacer.mark("LEFT")
    clock.now -= 50.0
    await pacer.wait("LEFT", 5.0)
    assert clock.sleeps == [pytest.approx(MAX_PACE_SECONDS)]


@pytest.mark.parametrize("gap", [0.4, 0.5, 1.0, 5.0, 1e9])
async def test_wait_is_capped_at_the_contract_limit(gap: float) -> None:
    pacer, clock = make()
    pacer.mark("LEFT")
    await pacer.wait("LEFT", gap)
    assert clock.sleeps == [pytest.approx(MAX_PACE_SECONDS)]


async def test_cap_limits_the_remaining_wait_not_the_requested_gap() -> None:
    pacer, clock = make()
    pacer.mark("LEFT")
    clock.now += 0.25
    await pacer.wait("LEFT", 0.5)  # faltam 0,25 s; cortar o intervalo antes daria 0,15 s
    assert clock.sleeps == [pytest.approx(0.25)]


async def test_tiny_gap_sleeps_exactly_that_gap() -> None:
    pacer, clock = make()
    pacer.mark("LEFT")
    await pacer.wait("LEFT", 0.001)
    assert clock.sleeps == [pytest.approx(0.001)]


async def test_burst_waits_do_not_accumulate() -> None:
    pacer, clock = make()
    pacer.mark("LEFT")
    start = clock.now
    for _ in range(5):
        await pacer.wait("LEFT", 0.2)
        pacer.mark("LEFT")
    assert clock.sleeps == [pytest.approx(0.2)] * 5
    assert clock.now - start == pytest.approx(1.0)


async def test_burst_without_marks_waits_only_once() -> None:
    pacer, clock = make()
    pacer.mark("LEFT")
    for _ in range(4):
        await pacer.wait("LEFT", 0.2)
    assert clock.sleeps == [pytest.approx(0.2)]


async def test_alternating_buttons_in_a_burst_never_sleep() -> None:
    pacer, clock = make()
    for index in range(6):
        button = "LEFT" if index % 2 == 0 else "RIGHT"
        await pacer.wait(button, 0.3)
        pacer.mark(button)
    assert clock.sleeps == []


async def test_urgent_flag_is_read_on_every_wait() -> None:
    pacer, clock = make()
    urgent = [True]
    pacer.bind(lambda: urgent[0])
    pacer.mark("LEFT")
    await pacer.wait("LEFT", 0.3)
    assert clock.sleeps == []
    urgent[0] = False
    await pacer.wait("LEFT", 0.3)
    assert clock.sleeps == [pytest.approx(0.3)]


async def test_hurry_without_waiters_is_harmless() -> None:
    pacer, clock = make()
    pacer.hurry()
    pacer.hurry()
    pacer.mark("LEFT")
    await pacer.wait("LEFT", 0.3)
    assert clock.sleeps == [pytest.approx(0.3)]


async def test_hurry_wakes_every_concurrent_waiter() -> None:
    pacer, started = blocked_pacer()
    pacer.mark("LEFT")
    first = asyncio.ensure_future(pacer.wait("LEFT", 0.4))
    second = asyncio.ensure_future(pacer.wait("LEFT", 0.4))
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert len(started) == 2
    assert not first.done()
    assert not second.done()
    pacer.hurry()
    await asyncio.wait_for(asyncio.gather(first, second), timeout=1)


async def test_hurry_is_not_remembered_for_later_waits() -> None:
    pacer, started = blocked_pacer()
    pacer.mark("LEFT")
    pacer.hurry()  # ninguém esperava: não vale para a próxima espera
    waiting = asyncio.ensure_future(pacer.wait("LEFT", 0.4))
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert len(started) == 1
    assert not waiting.done()
    pacer.hurry()
    await asyncio.wait_for(waiting, timeout=1)


async def test_waiting_set_is_empty_after_hurry_and_after_normal_end() -> None:
    pacer, clock = make()
    pacer.mark("LEFT")
    await pacer.wait("LEFT", 0.3)
    assert clock.sleeps
    assert pacer._waiting == set()

    blocked, _ = blocked_pacer()
    blocked.mark("LEFT")
    waiting = asyncio.ensure_future(blocked.wait("LEFT", 0.4))
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert len(blocked._waiting) == 1
    blocked.hurry()
    await asyncio.wait_for(waiting, timeout=1)
    assert blocked._waiting == set()


async def test_cancelling_a_wait_cleans_up_and_cancels_the_sleep() -> None:
    cancelled: list[bool] = []

    async def slow_sleep(_seconds: float) -> None:
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            cancelled.append(True)
            raise

    pacer = ClickPacer(lambda: 0.0, slow_sleep)
    pacer.mark("LEFT")
    waiting = asyncio.ensure_future(pacer.wait("LEFT", 0.4))
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    waiting.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiting
    await asyncio.sleep(0)
    assert pacer._waiting == set()
    assert cancelled == [True]


async def test_hurry_cancels_the_pending_sleep() -> None:
    cancelled: list[bool] = []

    async def slow_sleep(_seconds: float) -> None:
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            cancelled.append(True)
            raise

    pacer = ClickPacer(lambda: 0.0, slow_sleep)
    pacer.mark("LEFT")
    waiting = asyncio.ensure_future(pacer.wait("LEFT", 0.4))
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    pacer.hurry()
    await asyncio.wait_for(waiting, timeout=1)
    await asyncio.sleep(0)
    assert cancelled == [True]


async def test_hurry_does_not_change_the_last_click() -> None:
    pacer, clock = make()
    pacer.mark("LEFT")
    clock.now += 0.1
    pacer.hurry()
    await pacer.wait("LEFT", 0.3)
    assert clock.sleeps == [pytest.approx(0.2)]
