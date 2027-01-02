"""Intervalo entre toques: o que o handler de clique espera antes de enviar."""

import asyncio

import pytest

from uniover_agent.core import Handler
from uniover_agent.core.pc import ClickPacer, pc_handlers

from .support_pc_handlers import APPS, FakeInput, FakeLauncher, FakePower, run


class FakeTime:
    """Relógio e espera de mentira: dormir só adianta o relógio, sem esperar de verdade."""

    def __init__(self) -> None:
        self.now = 100.0
        self.sleeps: list[float] = []

    def monotonic(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(round(seconds, 4))
        self.now += seconds


def paced() -> tuple[dict[str, Handler], FakeInput, FakeTime]:
    pc, clock = FakeInput(), FakeTime()
    pacer = ClickPacer(clock.monotonic, clock.sleep)
    handlers = pc_handlers(
        pc, FakePower(), FakeLauncher(), APPS, shutdown_delay_seconds=45, pacer=pacer
    )
    return dict(handlers), pc, clock


async def test_the_second_tap_waits_for_what_is_missing_of_the_measured_gap() -> None:
    handlers, pc, clock = paced()
    await run(handlers["pc.click.v1"], {"button": "LEFT"})
    clock.now += 0.04  # o pedido do segundo toque chegou 40 ms depois do primeiro
    await run(handlers["pc.click.v2"], {"button": "LEFT", "gapMs": 150})
    assert clock.sleeps == [0.11], "espera os 110 ms que faltam para os 150 medidos"
    assert pc.calls == [("click", "LEFT", "CLICK"), ("click", "LEFT", "CLICK")]


async def test_a_second_tap_that_arrived_late_goes_out_at_once() -> None:
    handlers, _, clock = paced()
    await run(handlers["pc.click.v1"], {"button": "LEFT"})
    clock.now += 0.3
    await run(handlers["pc.click.v2"], {"button": "LEFT", "gapMs": 150})
    assert clock.sleeps == []


async def test_the_wait_never_goes_past_the_gap_the_app_asked_for() -> None:
    handlers, _, clock = paced()
    await run(handlers["pc.click.v1"], {"button": "LEFT"})
    await run(handlers["pc.click.v2"], {"button": "LEFT", "gapMs": 400})
    assert clock.sleeps == [0.4]
    # Mesmo com o relógio andando para trás (não deveria), nunca passa de \`gapMs\`.
    clock.now -= 5
    await run(handlers["pc.click.v2"], {"button": "LEFT", "gapMs": 100})
    assert clock.sleeps[-1] <= 0.1


async def test_without_a_previous_click_or_a_gap_or_with_another_button_nothing_waits() -> None:
    handlers, _, clock = paced()
    await run(handlers["pc.click.v2"], {"button": "LEFT", "gapMs": 200})  # nenhum antes
    assert clock.sleeps == []
    await run(handlers["pc.click.v2"], {"button": "RIGHT", "gapMs": 200})  # outro botão
    assert clock.sleeps == []
    await run(handlers["pc.click.v2"], {"button": "RIGHT", "modifiers": ["CTRL"]})  # sem intervalo
    await run(handlers["pc.click.v2"], {"button": "RIGHT", "modifiers": ["CTRL"], "gapMs": 0})
    assert clock.sleeps == []


async def test_holding_and_releasing_the_button_do_not_count_as_the_previous_tap() -> None:
    handlers, _, clock = paced()
    await run(handlers["pc.click.v1"], {"button": "LEFT", "action": "DOWN"})
    await run(handlers["pc.click.v1"], {"button": "LEFT", "action": "UP"})
    await run(handlers["pc.click.v2"], {"button": "LEFT", "gapMs": 200})
    assert clock.sleeps == []


async def test_the_v2_click_also_counts_as_the_previous_tap_of_the_next() -> None:
    handlers, _, clock = paced()
    await run(handlers["pc.click.v2"], {"button": "LEFT", "modifiers": ["CTRL"]})
    await run(handlers["pc.click.v2"], {"button": "LEFT", "gapMs": 120})
    assert clock.sleeps == [0.12]


# o pacer: a espera nunca passa do intervalo e nunca segura uma soltura


async def test_the_pacer_never_waits_more_than_the_contract_gap() -> None:
    clock = FakeTime()
    pacer = ClickPacer(clock.monotonic, clock.sleep)
    pacer.mark("LEFT")
    await pacer.wait("LEFT", 5.0)  # um pedido que passasse do contrato continua cortado
    assert clock.sleeps == [0.4]


async def test_waits_of_clicks_in_a_row_do_not_add_up() -> None:
    clock = FakeTime()
    pacer = ClickPacer(clock.monotonic, clock.sleep)
    pacer.mark("LEFT")
    await pacer.wait("LEFT", 0.4)  # espera 400 ms
    pacer.mark("LEFT")  # o clique saiu
    clock.now += 0.1
    await pacer.wait("LEFT", 0.4)  # conta do último clique que saiu: faltam 300 ms, não 700
    assert clock.sleeps == [0.4, 0.3]


async def test_the_pacer_does_not_wait_while_a_release_is_waiting() -> None:
    clock = FakeTime()
    pacer = ClickPacer(clock.monotonic, clock.sleep)
    waiting = [True]
    pacer.bind(lambda: waiting[0])
    pacer.mark("LEFT")
    await pacer.wait("LEFT", 0.4)
    assert clock.sleeps == []
    waiting[0] = False
    await pacer.wait("LEFT", 0.4)
    assert clock.sleeps == [0.4]


async def test_a_release_that_arrives_ends_the_wait_in_course() -> None:
    gate = asyncio.Event()
    started = asyncio.Event()
    cancelled: list[bool] = []

    async def blocked_sleep(seconds: float) -> None:
        started.set()
        try:
            await gate.wait()
        except asyncio.CancelledError:
            cancelled.append(True)
            raise

    pacer = ClickPacer(lambda: 0.0, blocked_sleep)
    pacer.mark("LEFT")
    waiting = asyncio.ensure_future(pacer.wait("LEFT", 0.4))
    await started.wait()
    assert not waiting.done()
    pacer.hurry()
    await asyncio.wait_for(waiting, 1)  # terminou sem a espera (o portão nunca abriu)
    assert not gate.is_set()
    await asyncio.sleep(0)
    assert cancelled == [True], "a tarefa da espera foi cancelada, não deixada solta"


async def test_cancelling_a_waiting_click_leaves_no_task_behind() -> None:
    gate = asyncio.Event()
    started = asyncio.Event()
    cancelled: list[bool] = []

    async def blocked_sleep(seconds: float) -> None:
        started.set()
        try:
            await gate.wait()
        except asyncio.CancelledError:
            cancelled.append(True)
            raise

    pacer = ClickPacer(lambda: 0.0, blocked_sleep)
    pacer.mark("LEFT")
    waiting = asyncio.ensure_future(pacer.wait("LEFT", 0.4))
    await started.wait()
    waiting.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiting
    assert pacer._waiting == set()
    await asyncio.sleep(0)
    assert cancelled == [True], "a tarefa da espera também foi cancelada"
