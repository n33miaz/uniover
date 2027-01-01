"""Apoio dos testes das bordas dos rastros de queda e de partida."""

from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from tests.test_diagnostics import MemoryStore
from uniover_agent.adapters.diagnostics_file import FileDiagnosticStore
from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.core.diagnostics import DiagnosticsRecorder

START = datetime(2026, 12, 6, 12, 0, tzinfo=UTC)


def make_recorder() -> tuple[DiagnosticsRecorder, MemoryStore]:
    store = MemoryStore()
    return DiagnosticsRecorder(store, FakeClock(START)), store


def queued(base: Path) -> list[Any]:
    return FileDiagnosticStore(base / "runtime").take(100)
