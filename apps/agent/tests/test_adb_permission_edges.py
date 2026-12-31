import logging
from typing import cast
from unittest.mock import Mock, call

import pytest

from uniover_agent.core.tv.adb_permission import AdbPermissionTracker
from uniover_agent.ports import AdbPermissionState

LOGGER_NAME = "uniover_agent.core.tv.adb_permission"


def test_first_report_with_empty_reason_is_logged_without_a_recorder(
    caplog: pytest.LogCaptureFixture,
) -> None:
    tracker = AdbPermissionTracker()
    listener = Mock()
    tracker.on_change(listener)

    assert tracker.state is None
    assert tracker.reason == ""

    with caplog.at_level(logging.INFO, logger=LOGGER_NAME):
        tracker.report("pending", "")

    assert tracker.state == "pending"
    assert tracker.reason == ""
    listener.assert_called_once_with()
    [record] = caplog.records
    assert record.name == LOGGER_NAME
    assert record.levelno == logging.INFO
    assert "Android TV" in record.getMessage()
    assert "pending" in record.getMessage()


def test_report_with_only_a_different_detail_is_suppressed(
    caplog: pytest.LogCaptureFixture,
) -> None:
    tracker = AdbPermissionTracker()
    recorder = Mock()
    listener = Mock()
    tracker.record_with(recorder)
    tracker.on_change(listener)

    tracker.report("missing", "unproven", "first probe")
    caplog.clear()
    tracker.report("missing", "unproven", "second probe")

    recorder.assert_called_once_with(
        "adb.permission.missing", "warn", "missing: unproven (first probe)"
    )
    listener.assert_called_once_with()
    assert caplog.records == []


def test_recorder_can_write_the_next_change_after_an_io_error(
    caplog: pytest.LogCaptureFixture,
) -> None:
    tracker = AdbPermissionTracker()
    write_error = OSError("diagnostic storage unavailable")
    recorder = Mock(side_effect=[write_error, None])
    tracker.record_with(recorder)
    caplog.set_level(logging.ERROR, logger=LOGGER_NAME)

    tracker.report("pending", "prompt_on_tv")

    assert (tracker.state, tracker.reason) == ("pending", "prompt_on_tv")
    [failure] = caplog.records
    assert failure.name == LOGGER_NAME
    assert failure.levelno == logging.ERROR
    assert failure.exc_info
    assert failure.exc_info[1] is write_error

    caplog.clear()
    tracker.report("granted", "accepted")

    assert recorder.call_args_list == [
        call("adb.permission.pending", "info", "pending: prompt_on_tv"),
        call("adb.permission.granted", "info", "granted: accepted"),
    ]
    assert (tracker.state, tracker.reason) == ("granted", "accepted")
    assert caplog.records == []


def test_unknown_permission_state_does_not_replace_the_last_valid_report() -> None:
    tracker = AdbPermissionTracker()
    tracker.report("granted", "accepted")
    recorder = Mock()
    listener = Mock()
    tracker.record_with(recorder)
    tracker.on_change(listener)

    try:
        tracker.report(cast("AdbPermissionState", "unknown"), "invalid_state")
    except ValueError:
        pass

    assert tracker.state == "granted"
    assert tracker.reason == "accepted"
    recorder.assert_not_called()
    listener.assert_not_called()


@pytest.mark.parametrize(
    ("state", "reason", "expected"),
    [("granted", "accepted", "aceito"), ("missing", "prompt_expired", "sem aceite")],
)
def test_each_step_of_a_request_is_one_line_with_the_make_and_the_time(
    caplog: pytest.LogCaptureFixture, state: AdbPermissionState, reason: str, expected: str
) -> None:
    now = [100.0]
    tracker = AdbPermissionTracker(monotonic=lambda: now[0])
    with caplog.at_level(logging.INFO, logger=LOGGER_NAME):
        tracker.report("pending", "prompt_on_tv")
        now[0] += 12
        tracker.report(state, reason)
        tracker.report("missing", "tv_refused")  # no prompt before it: no time to tell

    sent, answer, later = [record.getMessage() for record in caplog.records]
    assert "Android TV" in sent
    assert "aviso enviado" in sent
    assert expected in answer
    assert "12 s" in answer
    assert " s)" not in later


def test_a_new_reason_while_pending_keeps_the_time_of_the_first_prompt(
    caplog: pytest.LogCaptureFixture,
) -> None:
    now = [100.0]
    tracker = AdbPermissionTracker(monotonic=lambda: now[0])
    with caplog.at_level(logging.INFO, logger=LOGGER_NAME):
        tracker.report("pending", "prompt_on_tv")
        now[0] += 5
        tracker.report("pending", "asked_again")
        now[0] += 7
        tracker.report("granted", "accepted")

    assert "(12 s)" in caplog.records[-1].getMessage()
