"""O laço da marca de uso da TV: grava o uso novo, sobrevive a falhas e avisa uma vez só."""

import asyncio
import logging
import os
from pathlib import Path

import pytest

from uniover_agent.adapters import tv_use_marker
from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.adapters.tv_use_marker import MARKER_FILE, TvUseMarker

NOW = 1_800_000_000.0


class StoppingClock(FakeClock):
    def __init__(self, rounds: int) -> None:
        super().__init__()
        self.rounds = rounds

    async def sleep(self, seconds: float) -> None:
        if len(self.sleeps) == self.rounds:
            raise asyncio.CancelledError
        await super().sleep(seconds)


async def test_the_loop_writes_the_use_after_waiting_the_poll_interval(tmp_path: Path) -> None:
    path = tmp_path / MARKER_FILE
    clock = StoppingClock(rounds=1)
    marker = TvUseMarker(path, lambda: 30.0, clock, wall=lambda: NOW, poll_seconds=7.0)

    with pytest.raises(asyncio.CancelledError):
        await marker.run()

    assert clock.sleeps == [7.0]
    assert path.stat().st_mtime == pytest.approx(NOW - 30.0)


async def test_an_unexpected_failure_is_logged_and_the_loop_goes_on(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    path = tmp_path / MARKER_FILE
    ages: list[float | RuntimeError] = [RuntimeError("boom"), 0.0]

    def since_use() -> float:
        value = ages.pop(0)
        if isinstance(value, RuntimeError):
            raise value
        return value

    marker = TvUseMarker(path, since_use, StoppingClock(rounds=2), wall=lambda: NOW)

    with pytest.raises(asyncio.CancelledError):
        await marker.run()

    assert path.stat().st_mtime == pytest.approx(NOW)
    assert "falha ao gravar a marca de uso da TV" in caplog.text


def test_a_write_failure_is_reported_once_until_a_write_succeeds(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    age = {"value": 10.0}
    marker = TvUseMarker(
        tmp_path / MARKER_FILE, lambda: age["value"], FakeClock(), wall=lambda: NOW
    )
    real_utime = os.utime
    broken = {"value": True}

    def utime(path: Path, times: tuple[float, float]) -> None:
        if broken["value"]:
            raise PermissionError("presa")
        real_utime(path, times)

    monkeypatch.setattr(os, "utime", utime)

    def reports() -> int:
        return sum("não consegui gravar" in r.getMessage() for r in caplog.records)

    with caplog.at_level(logging.INFO, logger=tv_use_marker.__name__):
        assert marker.sync() is False
        assert marker.sync() is False
        assert reports() == 1
        broken["value"] = False
        assert marker.sync() is True
        broken["value"] = True
        age["value"] = 0.0
        assert marker.sync() is False
    assert reports() == 2
