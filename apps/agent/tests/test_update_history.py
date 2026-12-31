"""Edges and error paths of the update history, straight on the module and its files."""

import logging
from pathlib import Path

import pytest

from uniover_agent.adapters import update_history as history
from uniover_agent.adapters.current_pointer import STAGING_DIR
from uniover_agent.adapters.update_basics import VERSION_FILE

SHA = "a" * 40
OTHER = "b" * 40
NOW = 1_800_000_000.0
DAY = 86_400.0
NOT_SHAS = ["", "main", "a" * 39, "a" * 41, "A" * 40, "g" * 40]


@pytest.fixture
def source(tmp_path: Path) -> Path:
    (tmp_path / "app").mkdir()
    (tmp_path / "runtime").mkdir()
    return tmp_path / "app"


def put(source: Path, name: str, text: str) -> None:
    (source.parent / "runtime" / name).write_text(text, encoding="utf-8")


def test_without_files_there_is_no_history(source: Path) -> None:
    assert history.lowdisk_deferred(source) == set()
    assert history.deferred_versions(source, NOW, disk_ok=True) == set()
    assert history.blocked_versions(source) == []
    assert history.swapped_recently(source, NOW) is False


def test_history_that_cannot_be_read_counts_as_empty(source: Path) -> None:
    # A folder where the file should be: an OSError on Windows and on Linux.
    for name in (
        history.DEFERRED_LOWDISK_FILE,
        history.DEFERRED_VERSIONS_FILE,
        history.BLOCKED_VERSIONS_FILE,
        history.LAST_ATTEMPT_FILE,
    ):
        (source.parent / "runtime" / name).mkdir()

    assert history.lowdisk_deferred(source) == set()
    assert history.deferred_versions(source, NOW) == set()
    assert history.blocked_versions(source) == []
    assert history.swapped_recently(source, NOW) is False


@pytest.mark.parametrize(
    "line",
    [f"{sha}|{NOW:.0f}" for sha in NOT_SHAS]
    + [SHA, f"{SHA}|", f"{SHA}|soon", f"{SHA}|{NOW:.0f}|disk"],
)
def test_a_broken_return_line_is_skipped_and_the_others_still_count(
    source: Path, line: str
) -> None:
    text = f"{line}\n  {OTHER}|{NOW:.0f}  \n"
    put(source, history.DEFERRED_VERSIONS_FILE, text)
    put(source, history.DEFERRED_LOWDISK_FILE, text)

    assert history.deferred_versions(source, NOW) == {OTHER}
    assert history.lowdisk_deferred(source) == {(OTHER, NOW)}


@pytest.mark.parametrize(
    ("elapsed", "deferred"),
    [(DAY - 1, True), (DAY, False), (-DAY, True), (-DAY - 1, False)],
)
def test_a_return_is_deferred_up_to_one_period_on_either_side(
    source: Path, elapsed: float, deferred: bool
) -> None:
    put(source, history.DEFERRED_VERSIONS_FILE, f"{SHA}|{NOW:.0f}\n")

    assert history.deferred_versions(source, NOW + elapsed) == ({SHA} if deferred else set())


def test_a_disk_mark_from_another_return_does_not_exempt(source: Path) -> None:
    put(source, history.DEFERRED_VERSIONS_FILE, f"{SHA}|{NOW:.0f}\n")
    put(source, history.DEFERRED_LOWDISK_FILE, f"{SHA}|{NOW - 1:.0f}\n{OTHER}|{NOW:.0f}\n")

    assert history.deferred_versions(source, NOW, disk_ok=True) == {SHA}


def test_a_staged_source_reads_the_history_of_the_installation(tmp_path: Path) -> None:
    staged = tmp_path / STAGING_DIR / SHA
    (tmp_path / "runtime").mkdir()
    (tmp_path / "runtime" / history.BLOCKED_VERSIONS_FILE).write_text(OTHER, encoding="ascii")

    assert history.blocked_versions(staged) == [OTHER]


def test_the_blocked_list_keeps_its_order_and_only_full_commits(source: Path) -> None:
    lines = [f"  {OTHER}  ", *NOT_SHAS, f"{SHA} broken", SHA]
    put(source, history.BLOCKED_VERSIONS_FILE, "\r\n".join(lines))

    assert history.blocked_versions(source) == [OTHER, SHA]


def test_the_blocked_list_of_an_old_installation_is_read_until_the_new_one_exists(
    source: Path,
) -> None:
    (source.parent / history.BLOCKED_VERSIONS_FILE).write_text(SHA, encoding="ascii")
    assert history.blocked_versions(source) == [SHA]

    # The new file wins even when empty: the old list does not come back.
    put(source, history.BLOCKED_VERSIONS_FILE, "")
    assert history.blocked_versions(source) == []


def test_an_attempt_is_recorded_with_whole_seconds_and_replaces_the_last(source: Path) -> None:
    history.record_attempt(source, OTHER, NOW - DAY)
    history.record_attempt(source, SHA, NOW + 0.4)

    record = source.parent / "runtime" / history.LAST_ATTEMPT_FILE
    assert record.read_text(encoding="utf-8") == f"{SHA}|{NOW:.0f}"


def test_an_attempt_that_cannot_be_recorded_is_only_warned(
    source: Path, caplog: pytest.LogCaptureFixture
) -> None:
    (source.parent / "runtime" / history.LAST_ATTEMPT_FILE).mkdir()

    history.record_attempt(source, SHA, NOW)

    assert [record.levelno for record in caplog.records] == [logging.WARNING]


@pytest.mark.parametrize(
    ("installed", "elapsed", "recent"),
    [
        (SHA, 0, True),
        (SHA, 599, True),
        (SHA, 600, False),
        (SHA, -1, False),
        (OTHER, 0, False),
        (None, 0, False),
    ],
)
def test_a_swap_is_recent_only_for_the_version_in_use_within_the_interval(
    source: Path,
    monkeypatch: pytest.MonkeyPatch,
    installed: str | None,
    elapsed: float,
    recent: bool,
) -> None:
    monkeypatch.setenv("UNIOVER_UPDATE_MIN_INTERVAL_SECONDS", "600")
    if installed is not None:
        (source / VERSION_FILE).write_text(f"{installed}\n", encoding="ascii")
    history.record_attempt(source, SHA, NOW)

    assert history.swapped_recently(source, NOW + elapsed) is recent


@pytest.mark.parametrize(("value", "expected"), [("600", 600), ("-1", 86_400), ("often", 86_400)])
def test_the_interval_is_the_configured_one_or_the_default_when_refused(
    monkeypatch: pytest.MonkeyPatch, value: str, expected: int
) -> None:
    monkeypatch.setenv("UNIOVER_UPDATE_MIN_INTERVAL_SECONDS", value)

    assert history.min_interval_seconds() == expected
