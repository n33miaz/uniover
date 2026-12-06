"""Boundary and recovery tests for the log queue and cleanup-day marker."""

import io
import logging
import threading
from datetime import date
from pathlib import Path
from unittest.mock import patch

import pytest

from uniover_agent.adapters.cleanup_day_file import CLEANUP_DAY_FILE, CleanupDayFile
from uniover_agent.adapters.log_offload import OffloadHandler

DAY = date(2026, 11, 5)
NEXT_DAY = date(2026, 11, 6)


def record(message: str) -> logging.LogRecord:
    return logging.LogRecord(__name__, logging.INFO, __file__, 1, message, (), None)


def test_queue_accepts_exact_capacity_while_destination_is_busy() -> None:
    entered = threading.Event()
    release = threading.Event()
    stream = io.StringIO()
    target = logging.StreamHandler(stream)
    write = target.emit

    def gated_write(log_record: logging.LogRecord) -> None:
        if log_record.getMessage() == "in flight":
            entered.set()
            release.wait()
        write(log_record)

    with patch.object(target, "emit", side_effect=gated_write):
        handler = OffloadHandler(target, maxsize=2)
        try:
            handler.handle(record("in flight"))
            assert entered.wait(5)
            assert not handler.drain(0)

            handler.handle(record("first queued"))
            handler.handle(record("second queued"))
            assert handler.dropped == 0
            handler.handle(record("one too many"))
            assert handler.dropped == 1

            release.set()
            assert handler.drain(5)
            assert handler.drain(0)
            assert handler.dropped == 0
        finally:
            release.set()
            handler.close()

    first, notice, *queued = stream.getvalue().splitlines()
    assert first == "in flight"
    assert notice.endswith("1 linhas foram descartadas")
    assert queued == ["first queued", "second queued"]


def test_empty_queue_can_be_drained_repeatedly_with_no_wait() -> None:
    stream = io.StringIO()
    handler = OffloadHandler(logging.StreamHandler(stream))
    try:
        assert handler.drain(0)
        handler.flush()
        assert handler.drain(0)
        assert stream.getvalue() == ""
    finally:
        handler.close()


def test_failed_destination_write_does_not_stop_delivery() -> None:
    target = logging.Handler()
    with patch.object(target, "emit", side_effect=[OSError("write failed"), None]) as emit:
        handler = OffloadHandler(target)
        try:
            handler.handle(record("failed write"))
            handler.handle(record("next write"))
            assert handler.drain(5)
            assert [call.args[0].getMessage() for call in emit.call_args_list] == [
                "failed write",
                "next write",
            ]
        finally:
            handler.close()


@pytest.mark.xfail(
    strict=True, raises=AssertionError, reason="Repeated close queues another sentinel"
)
def test_repeated_close_leaves_the_queue_drained() -> None:
    handler = OffloadHandler(logging.StreamHandler(io.StringIO()), drain=0)
    handler.close()
    handler.close()

    assert handler.drain(0)


@pytest.mark.parametrize(("size", "expected"), [(1023, DAY), (1024, DAY), (1025, None)])
def test_cleanup_marker_size_limit_is_in_bytes(
    tmp_path: Path, size: int, expected: date | None
) -> None:
    prefix = b'{"light":"2026-11-05","padding":"' + b"\xc3\xa9" * 100
    (tmp_path / CLEANUP_DAY_FILE).write_bytes(prefix.ljust(size - 2, b"x") + b'"}')

    assert CleanupDayFile(tmp_path).load() == expected


def test_cleanup_marker_can_be_loaded_after_repeated_empty_reads(tmp_path: Path) -> None:
    path = tmp_path / CLEANUP_DAY_FILE
    path.write_bytes(b"")
    store = CleanupDayFile(tmp_path)

    assert store.load() is None
    assert store.load() is None
    store.save(DAY)
    assert store.load() == DAY
    assert store.load() == DAY


def test_cleanup_marker_can_be_read_after_a_transient_read_error(tmp_path: Path) -> None:
    store = CleanupDayFile(tmp_path)
    store.save(DAY)

    with patch.object(Path, "read_text", side_effect=PermissionError("read denied")) as read:
        assert store.load() is None
        read.assert_called_once_with(encoding="utf-8-sig")

    assert store.load() == DAY


def test_partial_cleanup_marker_write_preserves_the_day_and_allows_retry(tmp_path: Path) -> None:
    store = CleanupDayFile(tmp_path)
    store.save(DAY)

    def partial_write(path: Path, data: str, *, encoding: str) -> int:
        path.write_bytes(data[:5].encode(encoding))
        raise OSError("write interrupted")

    with patch.object(Path, "write_text", autospec=True, side_effect=partial_write):
        store.save(NEXT_DAY)

    assert store.load() == DAY
    assert [path.name for path in tmp_path.iterdir()] == [CLEANUP_DAY_FILE]
    store.save(NEXT_DAY)
    store.save(NEXT_DAY)
    assert store.load() == NEXT_DAY
    assert [path.name for path in tmp_path.iterdir()] == [CLEANUP_DAY_FILE]
