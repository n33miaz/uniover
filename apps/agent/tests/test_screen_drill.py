"""The screen drill relies on a picture that tells its time, a cut that spares new links."""

import os
import sys
import time
from pathlib import Path

import pytest

from . import screen_drill as drill


def read_time(taken_ms: int) -> int:
    image = drill.picture(taken_ms)
    wide, high = drill.WIDTH // drill.COLUMNS, drill.HEIGHT // drill.ROWS
    word = 0
    for row in range(drill.ROWS):
        for column in range(drill.COLUMNS):
            pixel = image.getpixel((column * wide + wide // 2, row * high + high // 2))
            word = word << 1 | (pixel == (255, 255, 255))
    assert (word >> drill.CHECK_BITS) % 61 == word & (2**drill.CHECK_BITS - 1)
    return word >> drill.CHECK_BITS


def test_each_picture_carries_the_time_it_was_taken() -> None:
    now = drill.now_ms()

    assert read_time(now) == now
    assert read_time(now + 1) == now + 1


@pytest.mark.skipif(sys.platform == "win32", reason="the drill runs on Linux")
def test_a_cut_is_later_than_what_was_open_and_earlier_than_what_opens_next(tmp_path: Path) -> None:
    assert drill.last_cut_ns(tmp_path) == 0
    opened = time.time_ns() - 1_000_000_000

    (tmp_path / drill.CUT_FILE).touch()
    os.utime(tmp_path / drill.CUT_FILE)

    assert opened < drill.last_cut_ns(tmp_path) < time.time_ns() + 1_000_000_000


def test_the_cost_of_typing_is_reported_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    summary = tmp_path / "summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))

    drill.report_typing(tmp_path)
    drill.report_typing(tmp_path)

    assert summary.read_text(encoding="utf-8").count("Comparing, median (ms)") == 1
