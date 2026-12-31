import asyncio
import os
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import Mock, patch

import pytest

from uniover_agent.adapters import absence_diary
from uniover_agent.adapters.absence_diary import (
    LONG_ABSENCE_SECONDS,
    AbsenceDiary,
    likely_reason,
)
from uniover_agent.adapters.fakes import FakeClock


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock(datetime(2026, 11, 5, 12, tzinfo=UTC))


def test_uptime_is_unavailable_on_non_windows_platforms() -> None:
    with patch.object(absence_diary, "sys", platform="linux"):
        assert absence_diary.windows_uptime_seconds() is None


@pytest.mark.parametrize(
    ("gap", "reported"), [(LONG_ABSENCE_SECONDS - 1, False), (LONG_ABSENCE_SECONDS, True)]
)
def test_start_reports_at_the_exact_absence_threshold(
    tmp_path: Path, clock: FakeClock, gap: float, reported: bool
) -> None:
    path = tmp_path / "last-alive"
    previous = clock.now().timestamp() - gap
    path.write_text(f"{previous:.0f}", encoding="ascii")
    os.utime(path, (previous, previous))
    diary = AbsenceDiary(path, clock, uptime=lambda: None)

    diary.start()

    assert len(diary.reasons) == int(reported)
    assert path.read_text(encoding="ascii") == f"{clock.now().timestamp():.0f}"


def test_uptime_equal_to_the_absence_does_not_indicate_a_reboot() -> None:
    gap = LONG_ABSENCE_SECONDS

    assert "com o PC ligado" in likely_reason(gap, gap, process_restarted=True)
    assert "ligado ou reiniciado" in likely_reason(gap, gap - 1, process_restarted=True)


@pytest.mark.parametrize("contents", [b"", b" \n\t", b"\xff"], ids=["empty", "blank", "non-ascii"])
def test_invalid_mark_uses_the_file_date(tmp_path: Path, clock: FakeClock, contents: bytes) -> None:
    path = tmp_path / "last-alive"
    path.write_bytes(contents)
    previous = clock.now().timestamp() - LONG_ABSENCE_SECONDS
    os.utime(path, (previous, previous))
    diary = AbsenceDiary(path, clock, uptime=lambda: None)

    diary.start()

    assert len(diary.reasons) == 1
    assert path.read_text(encoding="ascii") == f"{clock.now().timestamp():.0f}"


@pytest.mark.parametrize("failed_read", ["read_text", "stat", "both"])
def test_start_uses_any_readable_mark_and_still_writes_a_beat(
    tmp_path: Path, clock: FakeClock, failed_read: str
) -> None:
    path = tmp_path / "last-alive"
    previous = clock.now().timestamp() - LONG_ABSENCE_SECONDS
    path.write_text(f"{previous:.0f}", encoding="ascii")
    os.utime(path, (previous, previous))
    diary_path = Mock(wraps=path)
    if failed_read in {"read_text", "both"}:
        diary_path.read_text.side_effect = PermissionError("cannot read mark")
    if failed_read in {"stat", "both"}:
        diary_path.stat.side_effect = PermissionError("cannot read file date")
    diary = AbsenceDiary(diary_path, clock, uptime=lambda: None)

    diary.start()

    assert len(diary.reasons) == (0 if failed_read == "both" else 1)
    assert path.read_text(encoding="ascii") == f"{clock.now().timestamp():.0f}"


def test_beat_can_write_again_after_write_and_timestamp_failures(
    tmp_path: Path, clock: FakeClock
) -> None:
    path = tmp_path / "last-alive"
    previous = clock.now().timestamp() - LONG_ABSENCE_SECONDS
    path.write_text(f"{previous:.0f}", encoding="ascii")
    os.utime(path, (previous, previous))
    diary = AbsenceDiary(path, clock, uptime=lambda: None)

    with (
        patch.object(Path, "write_text", side_effect=PermissionError("cannot write mark")),
        patch.object(os, "utime", side_effect=PermissionError("cannot touch mark")) as touch,
    ):
        diary.beat()

    touch.assert_called_once_with(path)
    assert path.read_text(encoding="ascii") == f"{previous:.0f}"
    assert path.stat().st_mtime == previous
    diary.beat()
    assert path.read_text(encoding="ascii") == f"{clock.now().timestamp():.0f}"


def test_repeated_reconnects_report_once_per_outage_at_the_exact_threshold(
    tmp_path: Path, clock: FakeClock
) -> None:
    diary = AbsenceDiary(tmp_path / "last-alive", clock, uptime=lambda: None)
    diary.connected()
    assert diary.reasons == []

    for count in (1, 2):
        diary.disconnected()
        clock.advance(LONG_ABSENCE_SECONDS)
        diary.connected()
        assert (
            diary.reasons == ["a conexão com a API ficou fora por 3 min (rede ou servidor)"] * count
        )

        clock.advance(LONG_ABSENCE_SECONDS)
        diary.connected()
        assert len(diary.reasons) == count


def test_repeated_disconnects_preserve_the_start_of_the_outage(
    tmp_path: Path, clock: FakeClock
) -> None:
    diary = AbsenceDiary(tmp_path / "last-alive", clock, uptime=lambda: None)

    diary.disconnected()
    clock.advance(LONG_ABSENCE_SECONDS - 1)
    diary.disconnected()
    clock.advance(1)
    diary.connected()

    assert diary.reasons == ["a conexão com a API ficou fora por 3 min (rede ou servidor)"]


@pytest.mark.parametrize("contents", ["nan", "inf"])
def test_nonfinite_mark_uses_the_file_date(tmp_path: Path, clock: FakeClock, contents: str) -> None:
    path = tmp_path / "last-alive"
    path.write_text(contents, encoding="ascii")
    previous = clock.now().timestamp() - LONG_ABSENCE_SECONDS
    os.utime(path, (previous, previous))
    diary = AbsenceDiary(path, clock, uptime=lambda: None)

    diary.start()

    assert len(diary.reasons) == 1


def test_a_healthy_reading_restarts_the_unhealthy_beat_count(
    tmp_path: Path, clock: FakeClock, caplog: pytest.LogCaptureFixture
) -> None:
    diary = AbsenceDiary(tmp_path / "last-alive", clock, uptime=lambda: None)
    healthy = Mock(side_effect=[False, True, False, asyncio.CancelledError])
    diary.require_healthy(healthy)

    with caplog.at_level("ERROR"), pytest.raises(asyncio.CancelledError):
        asyncio.run(diary.run())

    assert [record for record in caplog.records if record.name == absence_diary.__name__] == []
