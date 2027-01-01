"""Bordas da reserva entre processos e da checagem de processo vivo."""

import os
import subprocess
import sys
from pathlib import Path

import pytest

from tests.support_crash_startup import queued
from uniover_agent.adapters.startup_trace import (
    CLAIM_MAX_SECONDS,
    CLAIM_UNREADABLE_SECONDS,
    process_alive,
    record_startup_failure,
)

# --- startup_trace: reserva entre processos -----------------------------------------------------


def write_claim(base: Path, content: str | bytes, *, mtime: float) -> Path:
    runtime = base / "runtime"
    runtime.mkdir(parents=True, exist_ok=True)
    claim = runtime / "startup-failure.cofre.txt.claim"
    if isinstance(content, bytes):
        claim.write_bytes(content)
    else:
        claim.write_text(content, encoding="ascii")
    os.utime(claim, (mtime, mtime))
    return claim


@pytest.mark.parametrize("content", ["", "abc", "-5", "12 34"])
def test_a_claim_without_a_process_number_is_taken_after_exactly_the_unreadable_limit(
    tmp_path: Path, content: str
) -> None:
    claim = write_claim(tmp_path, content, mtime=2000.0)

    at_limit = 2000.0 + CLAIM_UNREADABLE_SECONDS
    assert not record_startup_failure("cofre", "x", base=tmp_path, clock=lambda: at_limit)
    assert claim.exists()
    assert record_startup_failure("cofre", "x", base=tmp_path, clock=lambda: at_limit + 0.001)
    assert not claim.exists()


def test_a_claim_of_a_live_process_holds_up_to_exactly_the_maximum_age(tmp_path: Path) -> None:
    claim = write_claim(tmp_path, str(os.getpid()), mtime=2000.0)

    assert not record_startup_failure(
        "cofre", "x", base=tmp_path, clock=lambda: 2000.0 + CLAIM_MAX_SECONDS
    )
    assert claim.exists()
    assert record_startup_failure(
        "cofre", "x", base=tmp_path, clock=lambda: 2000.0 + CLAIM_MAX_SECONDS + 0.001
    )


def test_a_fresh_claim_of_a_live_process_blocks_even_when_the_clock_is_behind(
    tmp_path: Path,
) -> None:
    write_claim(tmp_path, str(os.getpid()), mtime=5000.0)
    assert not record_startup_failure("cofre", "x", base=tmp_path, clock=lambda: 1000.0)


def test_a_fresh_claim_of_a_process_that_no_longer_exists_is_taken_at_once(
    tmp_path: Path,
) -> None:
    claim = write_claim(tmp_path, "0", mtime=2000.0)

    assert record_startup_failure("cofre", "x", base=tmp_path, clock=lambda: 2000.0)
    assert not claim.exists()


def test_a_claim_that_is_a_folder_blocks_without_raising(tmp_path: Path) -> None:
    claim = tmp_path / "runtime" / "startup-failure.cofre.txt.claim"
    claim.mkdir(parents=True)

    assert record_startup_failure("cofre", "x", base=tmp_path, clock=lambda: 1000.0) is False
    assert claim.is_dir()


def test_an_abandoned_claim_that_cannot_be_removed_blocks_without_raising(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    claim = write_claim(tmp_path, "0", mtime=2000.0)

    def refuse(self: Path, missing_ok: bool = False) -> None:
        raise PermissionError(13, "Access is denied")

    monkeypatch.setattr(Path, "unlink", refuse)

    assert record_startup_failure("cofre", "x", base=tmp_path, clock=lambda: 2000.0) is False
    monkeypatch.undo()
    assert claim.exists() and queued(tmp_path) == []


def test_the_claim_is_released_after_each_attempt(tmp_path: Path) -> None:
    for moment in (1000.0, 1001.0):

        def fixed_clock(at: float = moment) -> float:
            return at

        record_startup_failure("cofre", "x", base=tmp_path, clock=fixed_clock)
        assert list((tmp_path / "runtime").glob("*.claim")) == []


# --- startup_trace: processo vivo ---------------------------------------------------------------


@pytest.mark.parametrize("pid", [0, -1, -(2**31)])
def test_a_non_positive_process_number_is_never_alive(pid: int) -> None:
    assert process_alive(pid) is False


def test_the_current_process_is_alive() -> None:
    assert process_alive(os.getpid()) is True


def test_a_process_that_already_exited_is_not_alive() -> None:
    finished = subprocess.Popen([sys.executable, "-I", "-c", "pass"])
    finished.wait(timeout=60)
    assert process_alive(finished.pid) is False


@pytest.mark.skipif(sys.platform != "win32", reason="o truncamento é da chamada do Windows")
def test_a_process_number_beyond_32_bits_is_not_mistaken_for_a_live_one() -> None:
    assert process_alive(2**32 + os.getpid()) is False
