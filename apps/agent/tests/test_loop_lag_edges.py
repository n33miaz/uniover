"""Bordas do medidor de atraso do laço: relógio que volta, intervalo zero, atraso acima do
limite e reinício da medição. Tudo com relógio falso, sem espera real."""

import asyncio
import gc
import logging

import pytest

from uniover_agent.adapters.loop_lag import (
    KEEPALIVE_LAG_MAX_MS,
    LONG_DELAY_SECONDS,
    GcPauseTracker,
    LoopLagMonitor,
)
from uniover_agent.adapters.process_memory import MemoryCounters


class _Clocks:
    """Dois relógios falsos que só andam quando o `sleep` falso aplica um passo."""

    def __init__(self, steps: list[tuple[float, float]]) -> None:
        self.total = 0.0
        self.awake = 0.0
        self.sleeps: list[float] = []
        self._pending = iter(steps)

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        step = next(self._pending, None)
        if step is None:
            raise asyncio.CancelledError
        self.total += step[0]
        self.awake += step[1]


async def _run(
    steps: list[tuple[float, float]],
    *,
    interval: float = 1.0,
    report_every: float = 1.0,
    monitor: LoopLagMonitor | None = None,
) -> tuple[LoopLagMonitor, _Clocks]:
    clocks = _Clocks(steps)
    monitor = monitor or LoopLagMonitor(
        interval=interval,
        report_every=report_every,
        monotonic=lambda: clocks.total,
        awake=lambda: clocks.awake,
        sleep=clocks.sleep,
        memory=lambda: None,
    )
    with pytest.raises(asyncio.CancelledError):
        await monitor.run()
    return monitor, clocks


# ---- relógio que volta -------------------------------------------------------------------------


async def test_an_awake_clock_that_goes_backwards_is_not_a_lag(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Cada volta deveria andar 1 s; o relógio acordado recua 30 s: o atraso é cortado em zero.
    with caplog.at_level(logging.INFO):
        monitor, _ = await _run([(1.0, -30.0), (1.0, 1.0)])

    assert caplog.records == []
    assert monitor.take_keepalive_lag_ms() == 0


async def test_a_lag_after_a_backwards_step_is_measured_from_the_new_reading(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # O recuo não deixa dívida: a volta seguinte parte da leitura nova e conta só a sua parada.
    with caplog.at_level(logging.INFO):
        monitor, _ = await _run([(1.0, -30.0), (7.0, 7.0)])

    (record,) = caplog.records
    assert record.levelno == logging.WARNING
    assert "6000 ms" in record.message and "1 amostras" in record.message
    assert monitor.take_keepalive_lag_ms() == 6_000


async def test_a_backwards_total_clock_postpones_the_report_without_losing_samples(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # O relógio de relatório recua: o relatório não sai até ele alcançar a hora marcada, e o atraso
    # acumulado continua valendo.
    steps = [(-0.5, 7.0), (0.4, 1.0), (1.2, 1.0)]  # total: -0.5, -0.1, 1.1
    with caplog.at_level(logging.INFO):
        monitor, _ = await _run(steps, report_every=1.0)

    (record,) = caplog.records
    assert "6000 ms" in record.message and "1 amostras" in record.message
    assert monitor.take_keepalive_lag_ms() == 6_000


def test_a_negative_sample_never_counts_or_raises_the_keepalive_lag(
    caplog: pytest.LogCaptureFixture,
) -> None:
    monitor = LoopLagMonitor()

    with caplog.at_level(logging.INFO):
        monitor.observe(-5.0)
        monitor.report()

    assert caplog.records == []
    assert monitor.take_keepalive_lag_ms() == 0


# ---- intervalo zero ----------------------------------------------------------------------------


async def test_a_zero_interval_with_a_still_clock_has_no_lag(
    caplog: pytest.LogCaptureFixture,
) -> None:
    with caplog.at_level(logging.INFO):
        monitor, clocks = await _run([(0.0, 0.0), (0.0, 0.0)], interval=0.0)

    assert clocks.sleeps == [0.0, 0.0, 0.0]
    assert caplog.records == []
    assert monitor.take_keepalive_lag_ms() == 0


async def test_a_zero_interval_counts_all_the_elapsed_awake_time_as_lag(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Sem intervalo esperado, qualquer tempo acordado que passe na volta é atraso.
    with caplog.at_level(logging.INFO):
        monitor, _ = await _run([(0.5, 0.5)], interval=0.0, report_every=0.0)

    (record,) = caplog.records
    assert record.levelno == logging.INFO
    assert "500 ms" in record.message and "1 amostras" in record.message
    assert monitor.take_keepalive_lag_ms() == 500


async def test_a_zero_report_interval_reports_every_turn(
    caplog: pytest.LogCaptureFixture,
) -> None:
    with caplog.at_level(logging.INFO):
        await _run([(2.0, 2.0), (2.0, 2.0)], report_every=0.0)

    assert [("1000 ms" in record.message) for record in caplog.records] == [True, True]


# ---- atraso acima do limite --------------------------------------------------------------------


@pytest.mark.parametrize(
    ("delay", "level"),
    [
        (LONG_DELAY_SECONDS - 0.001, logging.INFO),
        (LONG_DELAY_SECONDS, logging.WARNING),
        (LONG_DELAY_SECONDS + 0.001, logging.WARNING),
    ],
)
async def test_the_long_delay_limit_is_inclusive_through_the_run_loop(
    caplog: pytest.LogCaptureFixture, delay: float, level: int
) -> None:
    with caplog.at_level(logging.INFO):
        await _run([(1.0 + delay, 1.0 + delay)])

    (record,) = caplog.records
    assert record.levelno == level


async def test_a_stall_above_the_contract_ceiling_is_clamped_in_the_keepalive_only(
    caplog: pytest.LogCaptureFixture,
) -> None:
    stall = KEEPALIVE_LAG_MAX_MS / 1_000 * 6  # uma hora parado, acordado
    with caplog.at_level(logging.INFO):
        monitor, _ = await _run([(1.0 + stall, 1.0 + stall)])

    (record,) = caplog.records
    assert record.levelno == logging.WARNING
    assert f"{stall * 1_000:.0f} ms" in record.message  # o registro guarda o valor inteiro
    assert monitor.take_keepalive_lag_ms() == KEEPALIVE_LAG_MAX_MS


def test_a_lag_exactly_at_the_ceiling_is_not_clamped_and_one_ms_more_is() -> None:
    monitor = LoopLagMonitor()

    monitor.observe(KEEPALIVE_LAG_MAX_MS / 1_000)
    assert monitor.take_keepalive_lag_ms() == KEEPALIVE_LAG_MAX_MS

    monitor.observe(KEEPALIVE_LAG_MAX_MS / 1_000 + 0.001)
    assert monitor.take_keepalive_lag_ms() == KEEPALIVE_LAG_MAX_MS


def test_a_sample_below_the_threshold_still_feeds_the_keepalive_but_not_the_report(
    caplog: pytest.LogCaptureFixture,
) -> None:
    monitor = LoopLagMonitor(threshold=0.25)

    with caplog.at_level(logging.INFO):
        monitor.observe(0.2)
        monitor.report()

    assert caplog.records == []
    assert monitor.take_keepalive_lag_ms() == 200


def test_a_long_delay_is_reported_even_with_a_threshold_above_the_limit(
    caplog: pytest.LogCaptureFixture,
) -> None:
    monitor = LoopLagMonitor(threshold=60.0, memory=lambda: None)

    with caplog.at_level(logging.INFO):
        monitor.observe(LONG_DELAY_SECONDS)
        monitor.report()

    (record,) = caplog.records
    assert record.levelno == logging.WARNING


# ---- reinício da medição -----------------------------------------------------------------------


def test_the_report_window_restarts_after_each_report(caplog: pytest.LogCaptureFixture) -> None:
    monitor = LoopLagMonitor(memory=lambda: None)

    with caplog.at_level(logging.INFO):
        monitor.observe(0.9)
        monitor.observe(0.4)
        monitor.report()
        monitor.observe(0.3)
        monitor.report()

    first, second = (record.message for record in caplog.records)
    assert "900 ms" in first and "2 amostras" in first
    assert "300 ms" in second and "1 amostras" in second


def test_the_keepalive_window_is_independent_of_the_report_window() -> None:
    monitor = LoopLagMonitor(memory=lambda: None)

    monitor.observe(0.8)
    monitor.report()  # zera a janela do relatório, não a do batimento

    assert monitor.take_keepalive_lag_ms() == 800
    assert monitor.take_keepalive_lag_ms() == 0


async def test_running_again_after_a_cancel_restarts_the_page_fault_base() -> None:
    # Na segunda rodada o contador do processo recomeça menor: a base é relida, sem delta negativo.
    readings = iter(
        [
            MemoryCounters(5_000, 10 * 1024 * 1024),  # início da 1ª rodada
            MemoryCounters(5_400, 10 * 1024 * 1024),  # relatório da 1ª rodada
            MemoryCounters(100, 10 * 1024 * 1024),  # início da 2ª rodada
            MemoryCounters(130, 10 * 1024 * 1024),  # relatório da 2ª rodada
        ]
    )
    clocks = _Clocks([(1.0, 1.0)])
    monitor = LoopLagMonitor(
        monotonic=lambda: clocks.total,
        awake=lambda: clocks.awake,
        sleep=clocks.sleep,
        report_every=1.0,
        memory=lambda: next(readings),
    )
    messages: list[str] = []

    class _Capture(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            messages.append(record.getMessage())

    handler = _Capture(level=logging.INFO)
    logger = logging.getLogger("uniover_agent.adapters.loop_lag")
    previous_level = logger.level
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)
    try:
        monitor.observe(0.5)  # amostra que sobra de antes e vai ao relatório da 1ª rodada
        with pytest.raises(asyncio.CancelledError):
            await monitor.run()
        clocks._pending = iter([(1.0, 1.0)])
        monitor.observe(0.5)
        with pytest.raises(asyncio.CancelledError):
            await monitor.run()
    finally:
        logger.removeHandler(handler)
        logger.setLevel(previous_level)

    assert len(messages) == 2
    assert "falhas de página +400" in messages[0]
    assert "falhas de página +30" in messages[1]


async def test_the_gc_callback_is_removed_on_cancel_and_installed_again_on_restart() -> None:
    tracker = GcPauseTracker()
    seen: list[bool] = []
    clocks = _Clocks([(1.0, 1.0)])

    async def sleep(seconds: float) -> None:
        seen.append(tracker.callback in gc.callbacks)
        await clocks.sleep(seconds)

    monitor = LoopLagMonitor(
        monotonic=lambda: clocks.total,
        awake=lambda: clocks.awake,
        sleep=sleep,
        memory=lambda: None,
        gc_pauses=tracker,
    )

    with pytest.raises(asyncio.CancelledError):
        await monitor.run()
    assert tracker.callback not in gc.callbacks

    clocks._pending = iter([])
    with pytest.raises(asyncio.CancelledError):
        await monitor.run()

    assert seen == [True, True, True]
    assert tracker.callback not in gc.callbacks


def test_installing_the_gc_tracker_twice_registers_it_once() -> None:
    tracker = GcPauseTracker()
    tracker.install()
    tracker.install()
    try:
        assert gc.callbacks.count(tracker.callback) == 1
    finally:
        tracker.uninstall()
        tracker.uninstall()  # sair duas vezes não falha

    assert tracker.callback not in gc.callbacks


def test_the_gc_window_restarts_after_each_take() -> None:
    clock = iter([1.0, 1.5, 2.0, 2.1])
    tracker = GcPauseTracker(clock=lambda: next(clock))

    tracker.callback("start", {"generation": 2})
    tracker.callback("stop", {"generation": 2})
    assert tracker.take() == (0.5, (0, 0, 1))

    tracker.callback("start", {"generation": 2})
    tracker.callback("stop", {"generation": 2})
    longest, counts = tracker.take()
    assert longest == pytest.approx(0.1) and counts == (0, 0, 1)


@pytest.mark.parametrize("generation", [-1, 3, 99])
def test_the_gc_tracker_ignores_a_generation_out_of_range(generation: int) -> None:
    clock = iter([1.0, 2.0])
    tracker = GcPauseTracker(clock=lambda: next(clock))

    tracker.callback("start", {"generation": generation})
    tracker.callback("stop", {"generation": generation})

    assert tracker.take() == (0.0, (0, 0, 0))
