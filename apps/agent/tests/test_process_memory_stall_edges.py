import asyncio
import logging
import sys
from pathlib import Path
from typing import TextIO
from unittest.mock import MagicMock

import pytest

from uniover_agent.adapters.process_memory import MemoryCounters, read_memory_counters
from uniover_agent.adapters.stall_dump import (
    MAX_FILE_BYTES,
    STALL_FILE,
    DumpBudget,
    StallDumper,
)

# ---- process_memory ----------------------------------------------------------------------------


def test_memory_counters_are_a_plain_pair() -> None:
    counters = MemoryCounters(7, 4096)

    assert counters == (7, 4096)
    assert counters.page_faults == 7 and counters.working_set_bytes == 4096


@pytest.mark.parametrize("platform", ["linux", "darwin", "cygwin", "win32 ", ""])
def test_any_platform_other_than_exactly_win32_reads_nothing(
    monkeypatch: pytest.MonkeyPatch, platform: str
) -> None:
    monkeypatch.setattr("uniover_agent.adapters.process_memory.sys.platform", platform)

    assert read_memory_counters() is None


@pytest.mark.skipif(sys.platform != "win32", reason="a leitura real só existe no Windows")
def test_a_failing_windows_call_returns_none(monkeypatch: pytest.MonkeyPatch) -> None:
    import ctypes  # noqa: PLC0415

    kernel32 = MagicMock()
    kernel32.K32GetProcessMemoryInfo.return_value = 0
    monkeypatch.setattr(ctypes, "WinDLL", lambda *args, **kwargs: kernel32)

    assert read_memory_counters() is None
    kernel32.K32GetProcessMemoryInfo.assert_called_once()


@pytest.mark.skipif(sys.platform != "win32", reason="a leitura real só existe no Windows")
def test_repeated_real_readings_never_go_backwards_in_page_faults() -> None:
    readings = [read_memory_counters() for _ in range(5)]

    assert all(reading is not None for reading in readings)
    faults = [reading.page_faults for reading in readings if reading is not None]
    assert faults == sorted(faults)


@pytest.mark.skipif(sys.platform != "win32", reason="a leitura real só existe no Windows")
def test_the_real_reading_is_made_of_plain_ints() -> None:
    reading = read_memory_counters()

    assert reading is not None
    assert type(reading.page_faults) is int and type(reading.working_set_bytes) is int


# ---- DumpBudget: limites exatos ----------------------------------------------------------------


def test_budget_gap_is_inclusive_at_exactly_the_minimum() -> None:
    budget = DumpBudget(min_gap=600.0)
    budget.record(100.0, "d")

    assert not budget.allows(699.999, "d", 0)
    assert budget.allows(700.0, "d", 0)


def test_budget_allows_the_last_dump_of_the_day_and_blocks_the_next() -> None:
    budget = DumpBudget(min_gap=0.0, per_day=3)
    for index in range(2):
        budget.record(float(index), "d")
    assert budget.allows(10.0, "d", 0)

    budget.record(10.0, "d")

    assert not budget.allows(11.0, "d", 0)


def test_budget_with_an_empty_state_allows_a_zero_size_file_at_time_zero() -> None:
    assert DumpBudget().allows(0.0, "d", 0)


def test_budget_size_cap_wins_over_a_fresh_day_and_an_elapsed_gap() -> None:
    budget = DumpBudget(max_bytes=10)
    budget.record(0.0, "d1")

    assert budget.allows(10_000.0, "d2", 9)
    assert not budget.allows(10_000.0, "d2", 10)
    assert not budget.allows(10_000.0, "d2", 11)


def test_budget_rollover_resets_the_daily_count_but_keeps_the_gap() -> None:
    budget = DumpBudget(min_gap=600.0, per_day=1)
    budget.record(1_000.0, "d1")

    assert not budget.allows(1_100.0, "d2", 0)  # o dia virou, mas o intervalo ainda não passou
    assert budget.allows(1_600.0, "d2", 0)


def test_budget_going_back_to_a_previous_day_starts_counting_again() -> None:
    budget = DumpBudget(min_gap=0.0, per_day=1)
    budget.record(0.0, "d2")
    budget.record(1.0, "d1")  # relógio de parede voltou um dia

    assert not budget.allows(2.0, "d1", 0)
    assert budget.allows(2.0, "d2", 0)  # contador do d2 foi zerado pelo d1


def test_budget_recording_many_times_in_a_row_is_deterministic() -> None:
    budget = DumpBudget(min_gap=0.0, per_day=5)
    for index in range(5):
        budget.record(float(index), "d")

    assert not budget.allows(5.0, "d", 0)
    assert not budget.allows(5.0, "d", 0)  # perguntar de novo não muda a resposta


def test_budget_with_zero_per_day_never_allows_a_dump() -> None:
    budget = DumpBudget(per_day=0)

    assert not budget.allows(0.0, "2026-11-11", 0)


# ---- StallDumper: bordas -----------------------------------------------------------------------


class Clock:
    def __init__(self) -> None:
        self.now = 1_000.0

    def __call__(self) -> float:
        return self.now


class Harness:
    def __init__(self, logs: Path, **options: object) -> None:
        options.setdefault("stall", 0.4)
        self.clock = Clock()
        self.arms: list[float] = []
        self.disarms = 0
        self.handle: TextIO | None = None
        self.dumper = StallDumper(
            logs,
            monotonic=self.clock,
            today=lambda: "2026-11-11",
            stamp=lambda: "2026-11-11 10:00:00",
            arm=self._arm,
            disarm=self._disarm,
            **options,  # type: ignore[arg-type]
        )

    def _arm(self, timeout: float, handle: TextIO) -> None:
        self.arms.append(timeout)
        self.handle = handle

    def _disarm(self) -> None:
        self.disarms += 1

    def tick(self, advance: float = 0.1) -> None:
        self.clock.now += advance
        self.dumper.tick()

    def dump(self, text: str = "Thread 0x1:\n  File x\n") -> None:
        assert self.handle is not None
        with Path(self.handle.name).open("a", encoding="utf-8") as other:
            other.write(text)

    def confirm_dump(self, gap: float = 0.5) -> None:
        self.dump()
        self.tick(gap)
        self.tick(0.1)


def test_a_stall_of_exactly_the_deadline_is_checked_and_reported_at_the_deadline(
    tmp_path: Path,
) -> None:
    harness = Harness(tmp_path, stall=0.5)  # valores exatos em binário: sem erro de soma
    harness.tick(0.25)
    harness.dump()
    harness.tick(0.5)
    harness.tick(0.0)

    assert harness.dumper.dumps == 1
    assert "~500 ms" in (tmp_path / STALL_FILE).read_text(encoding="utf-8")


def test_a_gap_just_under_the_deadline_does_not_read_the_disk(tmp_path: Path) -> None:
    harness = Harness(tmp_path)
    harness.tick()
    harness.dump()

    harness.tick(0.399)
    harness.tick(0.1)

    assert harness.dumper.dumps == 0


def test_the_reported_duration_never_goes_below_the_deadline(tmp_path: Path) -> None:
    harness = Harness(tmp_path, stall=1.0)
    harness.tick()
    harness.dump()
    harness.tick(1.0)
    harness.tick(0.0)

    assert "~1000 ms" in (tmp_path / STALL_FILE).read_text(encoding="utf-8")


def test_the_reported_duration_is_the_longest_gap_seen_while_the_dump_grew(
    tmp_path: Path,
) -> None:
    harness = Harness(tmp_path)
    harness.tick()
    harness.dump("a\n")
    harness.tick(2.5)
    harness.dump("b\n")
    harness.tick(0.7)  # ainda crescendo, e a demora menor não derruba a maior
    harness.tick(0.1)

    assert "~2500 ms" in (tmp_path / STALL_FILE).read_text(encoding="utf-8")


def test_a_tick_without_new_bytes_after_a_long_gap_is_not_a_dump(tmp_path: Path) -> None:
    harness = Harness(tmp_path)
    harness.tick()

    harness.tick(5.0)
    harness.tick(0.1)

    assert harness.dumper.dumps == 0
    assert (tmp_path / STALL_FILE).stat().st_size == 0


def test_a_dump_that_writes_zero_bytes_is_ignored(tmp_path: Path) -> None:
    harness = Harness(tmp_path)
    harness.tick()
    harness.dump("")
    harness.tick(1.0)
    harness.tick(0.1)

    assert harness.dumper.dumps == 0


def test_two_dumps_in_a_row_count_twice_when_the_budget_allows(tmp_path: Path) -> None:
    harness = Harness(tmp_path, budget=DumpBudget(min_gap=0.0))
    harness.tick()

    harness.confirm_dump()
    harness.confirm_dump()

    assert harness.dumper.dumps == 2
    text = (tmp_path / STALL_FILE).read_text(encoding="utf-8")
    assert text.count("fim da pilha") == 2


def test_the_dump_budget_blocks_a_second_dump_inside_the_gap(tmp_path: Path) -> None:
    harness = Harness(tmp_path)
    harness.tick()
    harness.confirm_dump()
    arms = len(harness.arms)

    harness.tick(1.0)
    harness.tick(1.0)

    assert harness.dumper.dumps == 1
    assert len(harness.arms) == arms and not harness.dumper.armed
    assert harness.disarms == 1  # desarmou uma vez só, não a cada tick


def test_a_dump_in_the_last_slot_of_the_day_stops_arming(tmp_path: Path) -> None:
    harness = Harness(tmp_path, budget=DumpBudget(min_gap=0.0, per_day=1))
    harness.tick()

    harness.confirm_dump()

    assert not harness.dumper.armed
    harness.tick(1_000.0)
    assert not harness.dumper.armed


def test_a_file_one_byte_under_the_cap_is_kept_and_at_the_cap_is_rotated(tmp_path: Path) -> None:
    (tmp_path / STALL_FILE).write_bytes(b"x" * (MAX_FILE_BYTES - 1))
    kept = Harness(tmp_path)
    kept.tick()
    assert not (tmp_path / (STALL_FILE + ".1")).exists()
    kept.dumper.close()

    (tmp_path / STALL_FILE).write_bytes(b"x" * MAX_FILE_BYTES)
    rotated = Harness(tmp_path)
    rotated.tick()

    assert (tmp_path / (STALL_FILE + ".1")).stat().st_size == MAX_FILE_BYTES
    assert (tmp_path / STALL_FILE).stat().st_size == 0
    rotated.dumper.close()


def test_a_failed_rotation_disables_the_watchdog_without_raising(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    (tmp_path / STALL_FILE).write_bytes(b"x" * MAX_FILE_BYTES)

    def refuse(self: Path, target: object) -> Path:
        raise PermissionError("em uso")

    monkeypatch.setattr(Path, "replace", refuse)
    harness = Harness(tmp_path)

    with caplog.at_level(logging.WARNING):
        harness.tick()
        harness.tick()

    assert harness.arms == [] and not harness.dumper.armed
    assert caplog.text.count("não consegui abrir") == 1


def test_a_write_failure_still_counts_the_dump_and_logs_it(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    harness = Harness(tmp_path)
    harness.tick()
    harness.dump()
    harness.tick(0.5)
    handle = harness.dumper._handle
    assert handle is not None
    handle.close()  # a escrita da linha final vai levantar ValueError

    with caplog.at_level(logging.DEBUG):
        harness.tick(0.1)

    assert harness.dumper.dumps == 1
    assert "não consegui anotar a parada" in caplog.text
    assert "pilha da trava gravada" in caplog.text


def test_an_os_error_on_the_final_line_is_swallowed(tmp_path: Path) -> None:
    harness = Harness(tmp_path)
    harness.tick()
    harness.dump()
    harness.tick(0.5)

    class FailingHandle:
        name = str(tmp_path / STALL_FILE)

        def write(self, text: str) -> int:
            raise OSError("disco cheio")

        def close(self) -> None:
            raise OSError("disco cheio")

    harness.dumper._handle = FailingHandle()  # type: ignore[assignment]
    harness.tick(0.1)

    assert harness.dumper.dumps == 1
    harness.dumper.close()  # o erro ao fechar também é engolido
    assert harness.dumper._handle is None


def test_an_unreadable_size_keeps_the_last_known_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    harness = Harness(tmp_path)
    harness.tick()

    def broken(self: Path, **kwargs: object) -> None:
        raise OSError("sem acesso")

    monkeypatch.setattr(Path, "stat", broken)

    assert harness.dumper._size() == 0


def test_close_twice_disarms_once_and_never_raises(tmp_path: Path) -> None:
    harness = Harness(tmp_path)
    harness.tick()

    harness.dumper.close()
    harness.dumper.close()

    assert harness.disarms == 1


def test_close_before_any_tick_is_a_noop(tmp_path: Path) -> None:
    harness = Harness(tmp_path)

    harness.dumper.close()

    assert harness.disarms == 0 and harness.arms == []
    assert not (tmp_path / STALL_FILE).exists()


def test_a_tick_after_close_does_not_rearm(tmp_path: Path) -> None:
    harness = Harness(tmp_path)
    harness.tick()
    harness.dumper.close()

    harness.tick()

    assert harness.dumper.armed is False
    assert len(harness.arms) == 1


def test_a_restarted_run_arms_again_after_the_previous_one_closed(tmp_path: Path) -> None:
    async def fail(seconds: float) -> None:
        raise OSError("falhou")

    harness = Harness(tmp_path, sleep=fail)

    for _ in range(2):
        with pytest.raises(OSError, match="falhou"):
            asyncio.run(harness.dumper.run())

    assert len(harness.arms) == 2
    assert harness.disarms == 2


def test_the_log_folder_is_created_when_missing(tmp_path: Path) -> None:
    harness = Harness(tmp_path / "a" / "b")

    harness.tick()

    assert (tmp_path / "a" / "b" / STALL_FILE).exists()
    harness.dumper.close()


def test_the_first_tick_has_no_gap_and_reads_no_disk(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    harness = Harness(tmp_path)
    harness.dumper._open()
    calls: list[int] = []
    monkeypatch.setattr(harness.dumper, "_check_dump", lambda gap: calls.append(1))

    harness.tick()
    harness.tick(0.1)

    assert calls == []
