"""The count of deliveries an hour survives a restart and never falls early."""

from pathlib import Path

import pytest

from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.adapters.tv_access_begins import BEGINS_FILE, AccessBegins


def begins(path: Path, clock: FakeClock, per_hour: int = 2) -> AccessBegins:
    return AccessBegins(path / "runtime", per_hour, clock.monotonic)


def test_another_process_sees_the_same_count(tmp_path: Path) -> None:
    clock = FakeClock()
    clock.advance(5000)
    assert [begins(tmp_path, clock).take() for _ in range(3)] == [True, True, False]
    clock.advance(3599)
    assert not begins(tmp_path, clock).take()
    clock.advance(1)
    assert begins(tmp_path, clock).take()


def test_after_a_boot_the_clock_starts_again_and_the_count_stays(tmp_path: Path) -> None:
    before = FakeClock()
    before.advance(90_000)
    for _ in range(2):
        begins(tmp_path, before).take()
    after = FakeClock()
    after.advance(60)
    assert not begins(tmp_path, after).take()
    after.advance(3599)
    assert not begins(tmp_path, after).take()
    after.advance(1)
    assert begins(tmp_path, after).take()


@pytest.mark.parametrize("text", ["", "{", "5", '["x"]', "[null]", "\xff"])
def test_a_count_that_cannot_be_read_is_full_for_an_hour(tmp_path: Path, text: str) -> None:
    clock = FakeClock()
    file = tmp_path / "runtime" / BEGINS_FILE
    file.parent.mkdir()
    file.write_bytes(text.encode("latin-1"))
    assert not begins(tmp_path, clock).take()
    clock.advance(3600)
    assert begins(tmp_path, clock).take()


def test_a_count_that_cannot_be_written_allows_nothing(tmp_path: Path) -> None:
    (tmp_path / "runtime").write_text("a file where the folder should be")
    with pytest.raises(OSError):
        begins(tmp_path, FakeClock()).take()
