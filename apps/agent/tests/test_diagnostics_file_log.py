"""Do registro de erro à ocorrência: o que o tratador aceita, ignora e repassa ao gravador."""

import logging
import sys
from datetime import UTC, datetime
from types import TracebackType

import pytest

from uniover_agent.adapters import diagnostics_file
from uniover_agent.adapters.diagnostics_file_log import DiagnosticsLogHandler, component_of
from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.core.diagnostics import DiagnosticsRecorder

from .test_diagnostics import MemoryStore

type ExcInfo = tuple[type[BaseException], BaseException, TracebackType | None]


@pytest.fixture
def store() -> MemoryStore:
    return MemoryStore()


@pytest.fixture
def handler(store: MemoryStore) -> DiagnosticsLogHandler:
    clock = FakeClock(datetime(2026, 10, 31, 12, 0, tzinfo=UTC))
    return DiagnosticsLogHandler(DiagnosticsRecorder(store, clock))


def make_record(
    message: str = "falha",
    *args: object,
    name: str = "uniover_agent.core.tv.session",
    exc_info: ExcInfo | None = None,
) -> logging.LogRecord:
    return logging.LogRecord(name, logging.ERROR, __file__, 1, message, args, exc_info)


def test_an_agent_error_becomes_one_event_with_its_component(
    handler: DiagnosticsLogHandler, store: MemoryStore
) -> None:
    handler.emit(make_record("falha %d", 7))

    [event] = store.events
    assert (event.kind, event.severity, event.component) == ("error.logged", "error", "tv.session")
    assert event.detail == "falha 7"


def test_recorded_and_foreign_records_are_ignored(
    handler: DiagnosticsLogHandler, store: MemoryStore
) -> None:
    recorded = make_record()
    recorded.recorded = True

    handler.emit(recorded)
    handler.emit(make_record(name="outra.biblioteca"))

    assert store.events == []


def test_a_message_that_cannot_be_formatted_is_still_recorded(
    handler: DiagnosticsLogHandler, store: MemoryStore
) -> None:
    handler.emit(make_record("falha %d", "texto"))

    assert [event.detail for event in store.events] == ["mensagem de erro ilegível"]


def test_the_exception_type_is_recorded_without_its_text(
    handler: DiagnosticsLogHandler, store: MemoryStore
) -> None:
    try:
        raise ValueError("segredo")
    except ValueError as error:
        handler.emit(make_record(exc_info=(type(error), error, sys.exc_info()[2])))

    [event] = store.events
    assert "ValueError" in event.detail
    assert "segredo" not in event.detail


def test_only_errors_are_handled_by_default(handler: DiagnosticsLogHandler) -> None:
    assert handler.level == logging.ERROR


def test_a_name_without_usable_characters_has_no_component() -> None:
    assert component_of("uniover_agent.core.") is None


def test_the_queue_module_still_offers_both_names() -> None:
    assert diagnostics_file.DiagnosticsLogHandler is DiagnosticsLogHandler
    assert diagnostics_file.component_of is component_of
