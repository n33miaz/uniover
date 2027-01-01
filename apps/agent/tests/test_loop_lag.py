import asyncio
import contextlib
import gc
import logging
import sys
import threading
import time
from functools import partial
from pathlib import Path
from typing import Any
from unittest.mock import create_autospec

import pytest
from websockets.asyncio.server import ServerConnection

from uniover_agent.adapters.fakes import FakeSecretStore
from uniover_agent.adapters.loop_lag import (
    KEEPALIVE_LAG_MAX_MS,
    GcPauseTracker,
    LoopLagMonitor,
    awake_clock,
)
from uniover_agent.adapters.process_memory import MemoryCounters, read_memory_counters
from uniover_agent.adapters.system_clock import SystemClock
from uniover_agent.care_setup import build_diagnostics
from uniover_agent.composition import connection as connection_module
from uniover_agent.composition.pc import build_pc
from uniover_agent.composition.system import EXIT_CREDENTIAL_REJECTED
from uniover_agent.config import Settings
from uniover_agent.core.diagnostics import DiagnosticsRecorder

from .support import AGENT_ID, TOKEN, FakeApi, FakeAudio
from .support_pc_composition import FakeInput, FakeLauncher, FakePower


def test_loop_lag_logs_only_when_the_threshold_was_exceeded(
    caplog: pytest.LogCaptureFixture,
) -> None:
    monitor = LoopLagMonitor()

    with caplog.at_level(logging.INFO):
        monitor.observe(0.25)
        monitor.report()
        monitor.observe(0.4)
        monitor.observe(0.3)
        monitor.report()

    messages = [record.message for record in caplog.records]
    assert len(messages) == 1
    assert "400 ms" in messages[0] and "2 amostras" in messages[0]


def test_each_loop_reports_under_its_own_name(caplog: pytest.LogCaptureFixture) -> None:
    main = LoopLagMonitor()
    entry = LoopLagMonitor(name="entrada")

    with caplog.at_level(logging.INFO):
        main.observe(0.5)
        entry.observe(0.9)
        main.report()
        entry.report()

    messages = [record.message for record in caplog.records]
    assert "laço principal" in messages[0] and "500 ms" in messages[0]
    assert "laço entrada" in messages[1] and "900 ms" in messages[1]


@pytest.mark.parametrize("name", ["principal", "entrada"])
@pytest.mark.parametrize(("delay", "level"), [(4.999, logging.INFO), (5.0, logging.WARNING)])
def test_long_lag_warns_and_records_a_diagnostic(
    caplog: pytest.LogCaptureFixture, name: str, delay: float, level: int
) -> None:
    recorder = create_autospec(DiagnosticsRecorder, instance=True)
    monitor = LoopLagMonitor(name=name, memory=lambda: None, recorder=recorder)

    with caplog.at_level(logging.INFO):
        monitor.observe(delay)
        monitor.report()
        monitor.report()

    (record,) = caplog.records
    assert record.levelno == level
    assert f"laço {name}" in record.message and f"{delay * 1_000:.0f} ms" in record.message
    if level == logging.INFO:
        recorder.record.assert_not_called()
    else:
        recorder.record.assert_called_once_with(
            "loop.lag", "warn", record.message, component="loop_lag"
        )


async def _run_steps(
    steps: list[tuple[float, float]], *, name: str = "principal"
) -> tuple[LoopLagMonitor, Any]:
    """Roda o medidor por `steps`: em cada volta, quanto andaram o relógio total (que conta a
    suspensão) e o relógio acordado (que não conta). O relatório sai a cada volta."""
    recorder = create_autospec(DiagnosticsRecorder, instance=True)
    total = awake = 0.0
    pending = iter(steps)

    async def sleep(_: float) -> None:
        nonlocal total, awake
        step = next(pending, None)
        if step is None:
            raise asyncio.CancelledError
        total += step[0]
        awake += step[1]

    monitor = LoopLagMonitor(
        name=name,
        monotonic=lambda: total,
        awake=lambda: awake,
        sleep=sleep,
        report_every=1.0,
        memory=lambda: None,
        recorder=recorder,
    )
    with pytest.raises(asyncio.CancelledError):
        await monitor.run()
    return monitor, recorder


@pytest.mark.parametrize("name", ["principal", "entrada"])
async def test_a_real_stall_longer_than_thirty_seconds_is_reported(
    caplog: pytest.LogCaptureFixture, name: str
) -> None:
    # O laço parado 46 s com o PC acordado: os dois relógios andam juntos.
    with caplog.at_level(logging.INFO):
        monitor, recorder = await _run_steps([(46.0, 46.0)], name=name)

    (record,) = caplog.records
    assert record.levelno == logging.WARNING
    assert f"laço {name}" in record.message and "45000 ms" in record.message
    assert monitor.take_keepalive_lag_ms() == 45_000
    recorder.record.assert_called_once_with(
        "loop.lag", "warn", record.message, component="loop_lag"
    )


async def test_resume_is_ignored_and_the_next_lag_is_reported(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Duas horas suspenso (só o relógio total anda) e depois uma parada real de 6 s.
    with caplog.at_level(logging.INFO):
        monitor, recorder = await _run_steps([(7_200.0, 1.0), (7.0, 7.0)])

    (record,) = caplog.records
    assert record.levelno == logging.WARNING
    assert "6000 ms" in record.message and "1 amostras" in record.message
    assert monitor.take_keepalive_lag_ms() == 6_000
    recorder.record.assert_called_once()


async def test_a_stall_around_a_suspension_counts_only_the_awake_time(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Na mesma volta, duas horas suspenso e 40 s parado acordado: vale só a parada.
    with caplog.at_level(logging.INFO):
        monitor, recorder = await _run_steps([(7_241.0, 41.0)])

    (record,) = caplog.records
    assert "40000 ms" in record.message
    assert monitor.take_keepalive_lag_ms() == 40_000
    recorder.record.assert_called_once()


def test_the_awake_clock_follows_real_time_while_awake() -> None:
    before_awake, before_total = awake_clock(), time.monotonic()
    time.sleep(0.2)
    awake_elapsed = awake_clock() - before_awake
    total_elapsed = time.monotonic() - before_total

    # A leitura do Windows anda de tique em tique do relógio (até cerca de 16 ms).
    assert 0.15 <= awake_elapsed <= total_elapsed + 0.05
    if sys.platform == "win32":
        assert awake_clock is not time.monotonic


async def test_run_records_the_long_lag_of_both_loops_on_the_main_loop(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    measured_on: dict[str, threading.Thread] = {}
    recorded_on: dict[str, threading.Thread] = {}
    both_recorded = asyncio.Event()

    async def stalled_once(monitor: LoopLagMonitor) -> None:
        name = monitor._name
        measured_on[name] = threading.current_thread()
        monitor.observe(6.0)
        monitor.report()
        await asyncio.Event().wait()

    monkeypatch.setenv("UNIOVER_HOME", str(tmp_path))
    kit = build_diagnostics(SystemClock())
    original_record = kit.recorder.record

    def spy_record(kind: str, severity: str, detail: str, **kwargs: object) -> None:
        original_record(kind, severity, detail, **kwargs)  # type: ignore[arg-type]
        if kind == "loop.lag":
            assert severity == "warn" and kwargs == {"component": "loop_lag"}
            name = "entrada" if "laço entrada" in detail else "principal"
            recorded_on[name] = threading.current_thread()
            if len(recorded_on) == 2:
                both_recorded.set()

    monkeypatch.setattr(kit.recorder, "record", spy_record)
    monkeypatch.setattr(LoopLagMonitor, "run", stalled_once)
    monkeypatch.setattr(
        connection_module,
        "build_pc",
        partial(
            build_pc,
            platform="win32",
            pc_input=FakeInput(),
            power=FakePower(),
            launcher=FakeLauncher(),
            audio=FakeAudio(),
        ),
    )

    async def script(connection: ServerConnection) -> None:
        # Fecha mesmo sem as duas ocorrências: o teste falha na conferência em vez de ficar preso.
        with contextlib.suppress(TimeoutError):
            async with asyncio.timeout(5):
                await both_recorded.wait()
        await connection.close(4403, "revoked")

    store = FakeSecretStore()
    store.set(AGENT_ID, TOKEN)
    async with FakeApi(script) as api:
        settings = Settings(
            api_url=api.http_url,
            agent_id=AGENT_ID,
            allow_insecure=True,
            pc_control=True,
            pc_direct=False,
            pc_input_thread=True,
        )
        exit_code = await connection_module.run(settings, lambda: store, kit)

    assert exit_code == EXIT_CREDENTIAL_REJECTED
    main_thread = threading.current_thread()
    assert measured_on["principal"] is main_thread
    assert measured_on["entrada"] is not main_thread
    # A entrada mede no laço dela, mas a gravação volta ao laço do agente.
    assert recorded_on == {"principal": main_thread, "entrada": main_thread}


# ---- memória do processo e pausas do GC junto da linha de atraso -------------------------------


def test_keepalive_reports_and_resets_the_recent_loop_lag() -> None:
    monitor = LoopLagMonitor()

    monitor.observe(0.0124)
    monitor.observe(0.0216)

    assert monitor.take_keepalive_lag_ms() == 22
    assert monitor.take_keepalive_lag_ms() == 0


def test_the_keepalive_lag_never_passes_the_contract_ceiling() -> None:
    monitor = LoopLagMonitor()

    monitor.observe(3_600.0)  # uma amostra acima do teto ainda produz um batimento válido

    assert monitor.take_keepalive_lag_ms() == KEEPALIVE_LAG_MAX_MS == 600_000


def test_the_lag_line_carries_page_faults_working_set_and_gc(
    caplog: pytest.LogCaptureFixture,
) -> None:
    samples = iter(
        [MemoryCounters(1_000, 80 * 1024 * 1024), MemoryCounters(1_750, 85 * 1024 * 1024)]
    )
    clock = iter([10.0, 10.0, 10.0, 10.0, 10.0, 10.125, 20.0, 20.0, 20.0])
    tracker = GcPauseTracker(clock=lambda: next(clock))
    monitor = LoopLagMonitor(memory=lambda: next(samples), gc_pauses=tracker)
    monitor.report()  # o primeiro minuto: só fixa a base das falhas de página

    tracker.callback("start", {"generation": 2})  # 10.0
    tracker.callback("stop", {"generation": 2})  # 10.0 -> 0 ms
    tracker.callback("start", {"generation": 0})
    tracker.callback("stop", {"generation": 0})
    tracker.callback("start", {"generation": 2})  # 10.0
    tracker.callback("stop", {"generation": 2})  # 10.125 -> 125 ms
    with caplog.at_level(logging.INFO):
        monitor.observe(0.4)
        monitor.report()

    message = caplog.records[0].message
    assert "400 ms" in message and "1 amostras" in message
    assert "falhas de página +750" in message
    assert "conjunto de trabalho 85 MB" in message
    assert "gen2 máx 125.0 ms" in message
    assert "coletas g0/g1/g2 1/0/2" in message


def test_without_a_lag_the_extras_are_read_but_not_logged(caplog: pytest.LogCaptureFixture) -> None:
    reads: list[int] = []

    def memory() -> MemoryCounters:
        reads.append(1)
        return MemoryCounters(5, 1024)

    monitor = LoopLagMonitor(memory=memory)
    with caplog.at_level(logging.INFO):
        monitor.report()
        monitor.report()

    assert caplog.records == []
    assert len(reads) == 2  # a janela do minuto anda mesmo sem atraso


def test_without_a_memory_reading_the_page_faults_are_omitted(
    caplog: pytest.LogCaptureFixture,
) -> None:
    monitor = LoopLagMonitor(memory=lambda: None)

    with caplog.at_level(logging.INFO):
        monitor.observe(0.5)
        monitor.report()

    message = caplog.records[0].message
    assert "falhas de página" not in message and "conjunto de trabalho" not in message
    assert "gc: gen2 máx 0.0 ms" in message


def test_the_gc_tracker_measures_a_real_generation_two_collection() -> None:
    tracker = GcPauseTracker()
    tracker.install()
    try:
        gc.collect()
    finally:
        tracker.uninstall()

    longest, counts = tracker.take()

    assert longest > 0.0 and counts[2] >= 1
    assert tracker.callback not in gc.callbacks
    assert tracker.take() == (0.0, (0, 0, 0))  # a janela zera a cada leitura


def test_the_gc_callback_is_installed_only_while_the_monitor_runs() -> None:
    async def scenario() -> None:
        tracker = GcPauseTracker()
        stop = asyncio.Event()

        async def sleep(_: float) -> None:
            assert tracker.callback in gc.callbacks
            stop.set()
            raise asyncio.CancelledError

        monitor = LoopLagMonitor(sleep=sleep, memory=lambda: None, gc_pauses=tracker)
        with pytest.raises(asyncio.CancelledError):
            await monitor.run()
        assert stop.is_set() and tracker.callback not in gc.callbacks

    asyncio.run(scenario())


def test_the_real_windows_reading_is_sane() -> None:
    sample = read_memory_counters()

    if sys.platform != "win32":
        assert sample is None
    else:
        assert sample is not None and sample.page_faults > 0
        assert sample.working_set_bytes > 1024 * 1024
