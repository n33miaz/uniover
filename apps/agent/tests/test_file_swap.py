"""The shared atomic swap: how many times it tries and when it pauses."""

import os
import time
from pathlib import Path

import pytest

from uniover_agent.adapters.file_swap import REPLACE_ATTEMPTS, replace_file


def refuse_swaps(monkeypatch: pytest.MonkeyPatch, error: OSError) -> tuple[list[int], list[float]]:
    calls: list[int] = []
    pauses: list[float] = []

    def refuse(*_args: object) -> None:
        calls.append(1)
        raise error

    monkeypatch.setattr(os, "replace", refuse)
    monkeypatch.setattr(time, "sleep", pauses.append)
    return calls, pauses


def test_a_lasting_lock_is_raised_after_the_last_attempt_with_growing_pauses(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls, pauses = refuse_swaps(monkeypatch, PermissionError("file in use"))

    with pytest.raises(PermissionError):
        replace_file(tmp_path / "a", tmp_path / "b")

    assert len(calls) == REPLACE_ATTEMPTS
    assert len(pauses) == REPLACE_ATTEMPTS - 1
    assert pauses == sorted(pauses)


def test_an_error_other_than_a_lock_is_not_retried(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls, pauses = refuse_swaps(monkeypatch, OSError("disk full"))

    with pytest.raises(OSError, match="disk full"):
        replace_file(tmp_path / "a", tmp_path / "b")

    assert (len(calls), pauses) == (1, [])
