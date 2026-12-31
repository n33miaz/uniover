"""O dia da limpeza no disco, lido pelo agendador: virada do dia, marca inválida e ausência."""

import json
import os
from datetime import date, datetime
from pathlib import Path
from unittest.mock import patch

import pytest

from uniover_agent.adapters.cleanup_day_file import CLEANUP_DAY_FILE, CleanupDayFile
from uniover_agent.adapters.fakes import FakeClock, FakeTransport, FakeTvAdb
from uniover_agent.core.envelope_gate import EnvelopeGate
from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.core.tv.cleanup import TvCleanup
from uniover_agent.core.tv.cleanup_schedule import REPEAT_SECONDS, TvCleanupScheduler
from uniover_agent.ports import LaunchableApp

AGENT_ID = "pc-tv"
FOREGROUND = "com.example.video"
DAY_ONE = date(2026, 11, 5)
DAY_TWO = date(2026, 11, 6)


class SteppedClock(FakeClock):
    """Relógio parado em um instante local que o teste move à mão."""

    def __init__(self, day: date) -> None:
        super().__init__()
        self.set_day(day)

    def set_day(self, day: date) -> None:
        # Meio-dia local: nenhum fuso do PC empurra o instante para outro dia.
        self._fixed = datetime(day.year, day.month, day.day, 12).astimezone()


def make(runtime: Path, clock: FakeClock) -> tuple[TvCleanupScheduler, FakeTvAdb, CleanupDayFile]:
    """Um agendador novo (um "reinício do agente") sobre o arquivo real da pasta `runtime`."""
    store = CleanupDayFile(runtime)
    adb = FakeTvAdb([LaunchableApp(FOREGROUND, ".Main")])
    adb.memory_mb = [400, 400]  # sobra memória: avaliar o dia consome uma leitura e não limpa nada
    scheduler = TvCleanupScheduler(
        TvCleanup(adb, clock, allow_app_closing=False),
        adb,
        clock,
        FakeTransport(),
        EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), clock),
        lambda: FOREGROUND,
        day_store=store,
    )
    scheduler.configure(True, False, 160)
    return scheduler, adb, store


async def evaluate(scheduler: TvCleanupScheduler) -> None:
    scheduler.note_session_opened(1)
    await scheduler.run_pending()


def stored_day(runtime: Path) -> object:
    return json.loads((runtime / CLEANUP_DAY_FILE).read_text(encoding="utf-8"))["light"]


async def test_a_missing_file_is_created_with_the_day_of_the_first_evaluation(
    tmp_path: Path,
) -> None:
    runtime = tmp_path / "runtime"
    scheduler, _, store = make(runtime, SteppedClock(DAY_ONE))
    assert store.load() is None

    await evaluate(scheduler)

    assert stored_day(runtime) == "2026-11-05"
    assert store.load() == DAY_ONE


@pytest.mark.parametrize(
    "content",
    [b"", b"{truncado", b'{"light": "ontem"}', b'{"light": "2026-02-30"}', b"[]"],
)
async def test_an_invalid_mark_counts_as_not_evaluated_and_is_replaced_by_a_valid_one(
    tmp_path: Path, content: bytes
) -> None:
    (tmp_path / CLEANUP_DAY_FILE).write_bytes(content)
    scheduler, _, store = make(tmp_path, SteppedClock(DAY_ONE))

    await evaluate(scheduler)

    assert store.load() == DAY_ONE


async def test_a_restart_on_the_same_day_reads_the_saved_mark_and_does_nothing(
    tmp_path: Path,
) -> None:
    clock = SteppedClock(DAY_ONE)
    first, _, _ = make(tmp_path, clock)
    await evaluate(first)

    restarted, adb, _ = make(tmp_path, clock)
    await evaluate(restarted)

    assert len(adb.memory_mb) == 2, "a memória da TV nem foi lida: o dia já estava avaliado"


async def test_a_restart_after_midnight_evaluates_again_and_moves_the_mark(
    tmp_path: Path,
) -> None:
    clock = SteppedClock(DAY_ONE)
    first, _, _ = make(tmp_path, clock)
    await evaluate(first)

    clock.set_day(DAY_TWO)
    restarted, adb, store = make(tmp_path, clock)
    await evaluate(restarted)

    assert len(adb.memory_mb) == 1, "a marca de ontem não vale para hoje: a TV foi avaliada"
    assert store.load() == DAY_TWO


def test_a_leftover_temporary_file_keeps_the_old_mark_until_the_next_save(
    tmp_path: Path,
) -> None:
    store = CleanupDayFile(tmp_path)
    store.save(DAY_ONE)
    locked = PermissionError("arquivo preso")

    with (
        patch.object(os, "replace", side_effect=locked),
        patch.object(Path, "unlink", side_effect=locked) as unlink,
    ):
        store.save(DAY_TWO)  # nem a troca nem a remoção do temporário funcionam, e nada levanta

    unlink.assert_called_once_with(missing_ok=True)
    assert store.load() == DAY_ONE
    assert len(list(tmp_path.iterdir())) == 2, "o temporário ficou para trás"

    store.save(DAY_TWO)

    assert store.load() == DAY_TWO
    assert [path.name for path in tmp_path.iterdir()] == [CLEANUP_DAY_FILE]


async def test_the_same_process_crossing_midnight_evaluates_again(tmp_path: Path) -> None:
    clock = SteppedClock(DAY_ONE)
    scheduler, _, store = make(tmp_path, clock)
    await evaluate(scheduler)
    assert store.load() == DAY_ONE

    clock.set_day(DAY_TWO)
    clock.advance(REPEAT_SECONDS)  # passou também o intervalo mínimo entre limpezas leves
    await evaluate(scheduler)

    assert store.load() == DAY_TWO
