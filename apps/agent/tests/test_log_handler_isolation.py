"""A test that attaches a log handler and leaves it there must not pass it on to the next one."""

import logging
from collections.abc import Iterator

import pytest

LOGGERS = ("", "uniover_agent")


class _Handler(logging.Handler):
    closed = False

    def emit(self, record: logging.LogRecord) -> None:
        pass

    def close(self) -> None:
        self.closed = True
        super().close()


@pytest.fixture(scope="module")
def leftovers() -> Iterator[list[tuple[logging.Logger, _Handler]]]:
    """Checked at module teardown, which runs after the per-test cleanup of the only test here."""
    existing = []
    for name in LOGGERS:
        logger, handler = logging.getLogger(name), _Handler()
        logger.addHandler(handler)
        existing.append((logger, handler))
    added: list[tuple[logging.Logger, _Handler]] = []
    try:
        yield added
        for logger, handler in added:
            assert handler not in logger.handlers, f"left on {logger.name}"
            assert handler.closed, f"removed from {logger.name} but not closed"
        for logger, handler in existing:
            assert handler in logger.handlers, f"older handler removed from {logger.name}"
            assert not handler.closed
    finally:
        for logger, handler in existing + added:
            logger.removeHandler(handler)


def test_handlers_added_by_a_test_are_removed_after_it(
    leftovers: list[tuple[logging.Logger, _Handler]],
) -> None:
    for name in LOGGERS:
        logger, handler = logging.getLogger(name), _Handler()
        logger.addHandler(handler)
        leftovers.append((logger, handler))
