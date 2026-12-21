"""Fila de mídia: quem baixa, quem transcreve, a janela noturna e o teto de disco."""

from datetime import time

import pytest

from uniover_agent.core.media_queue import (
    MediaItem,
    MediaPolicy,
    MediaQueue,
    StoredMedia,
    codes_to_evict,
    in_window,
)


def item(code: str, decision: str) -> MediaItem:
    return MediaItem(code, f"https://example.test/{code}", decision)  # type: ignore[arg-type]


def queue(*items: MediaItem, policy: MediaPolicy | None = None) -> MediaQueue:
    result = MediaQueue(policy or MediaPolicy())
    result.sync(items)
    return result


def test_only_transcribe_and_keep_items_are_downloaded_by_default() -> None:
    q = queue(item("a", "pending"), item("b", "trash"), item("c", "keep"), item("d", "transcribe"))

    first = q.next_download(0.0)
    assert first is not None
    assert first.code == "c"
    q.mark_downloaded("c")
    second = q.next_download(1000.0)
    assert second is not None
    assert second.code == "d"
    q.mark_downloaded("d")
    assert q.next_download(2000.0) is None


def test_the_downloaded_decisions_are_configurable() -> None:
    q = queue(
        item("a", "keep"),
        item("b", "transcribe"),
        policy=MediaPolicy(download_decisions=frozenset({"transcribe"})),
    )

    chosen = q.next_download(0.0)
    assert chosen is not None
    assert chosen.code == "b"


def test_downloads_run_one_at_a_time() -> None:
    q = queue(item("a", "keep"), item("b", "keep"))
    first = q.next_download(0.0)
    assert first is not None
    q.begin(first, 0.0, download=True)

    assert q.next_download(1000.0) is None
    q.end(0.0)
    q.mark_downloaded("a")
    assert q.next_download(1000.0) is not None


def test_downloads_respect_the_minimum_gap() -> None:
    q = queue(item("a", "keep"), item("b", "keep"), policy=MediaPolicy(min_gap_seconds=30.0))
    first = q.next_download(100.0)
    assert first is not None
    q.begin(first, 100.0, download=True)
    q.end(100.0)
    q.mark_downloaded("a")

    assert q.next_download(129.0) is None
    assert q.next_download(130.0) is not None


def test_no_download_starts_without_disk_budget() -> None:
    q = queue(item("a", "keep"))

    assert q.next_download(0.0, free_budget_bytes=0) is None
    assert q.next_download(0.0, free_budget_bytes=1) is not None


def test_a_failed_item_is_skipped_until_retried() -> None:
    q = queue(item("a", "keep"))
    q.mark_failed("a")
    assert q.next_download(0.0) is None

    q.retry("a")
    assert q.next_download(0.0) is not None


def test_dropping_the_busy_item_keeps_the_slot_until_its_process_ends() -> None:
    q = queue(item("a", "keep"), item("b", "keep"), policy=MediaPolicy(min_gap_seconds=0.0))
    chosen = q.next_download(0.0)
    assert chosen is not None
    q.begin(chosen, 0.0, download=True)

    q.sync([item("b", "keep")])

    assert q.busy == "a"
    assert q.next_download(1000.0) is None
    q.end(1000.0)
    assert q.busy is None
    nxt = q.next_download(1000.0)
    assert nxt is not None
    assert nxt.code == "b"


def test_the_gap_counts_from_the_end_of_a_long_download() -> None:
    q = queue(item("a", "keep"), item("b", "keep"), policy=MediaPolicy(min_gap_seconds=30.0))
    first = q.next_download(0.0)
    assert first is not None
    q.begin(first, 0.0, download=True)
    q.end(100.0)
    q.mark_downloaded("a")

    assert q.next_download(129.0) is None
    assert q.next_download(130.0) is not None


def test_the_gap_does_not_follow_a_transcription() -> None:
    q = queue(item("a", "transcribe"), item("b", "keep"), policy=MediaPolicy(min_gap_seconds=30.0))
    q.mark_downloaded("a")
    chosen = q.next_transcription(time(2, 0))
    assert chosen is not None
    q.begin(chosen, 0.0, download=False)
    q.end(100.0)

    assert q.next_download(100.0) is not None


def test_an_evicted_item_is_downloaded_again_before_it_is_transcribed() -> None:
    q = queue(item("a", "transcribe"))
    q.mark_downloaded("a")

    q.forget("a")

    assert q.next_transcription(time(2, 0)) is None
    again = q.next_download(0.0)
    assert again is not None
    assert again.code == "a"


def test_an_evicted_item_with_nothing_left_to_do_is_not_downloaded_again() -> None:
    # Re-downloading it would push the oldest file past the cap, evict it, and loop forever.
    q = queue(item("a", "keep"), item("b", "transcribe"), policy=MediaPolicy(min_gap_seconds=0.0))
    q.mark_downloaded("a")
    q.mark_downloaded("b")
    q.mark_transcribed("b")

    q.forget("a")
    q.forget("b")

    assert q.next_download(1000.0) is None
    assert q.next_transcription(time(2, 0)) is None


def test_the_cap_never_evicts_the_busy_item_or_one_awaiting_transcription() -> None:
    q = queue(item("a", "transcribe"), item("b", "keep"), item("c", "keep"))
    q.mark_downloaded("a")
    q.mark_downloaded("b")
    busy = q.next_download(0.0)
    assert busy is not None
    q.begin(busy, 0.0, download=True)
    stored = [StoredMedia(code, 60, float(age)) for age, code in enumerate("abc")]

    assert codes_to_evict(stored, 100, keep=q.protected()) == ["b"]


def test_a_second_begin_while_busy_is_refused() -> None:
    q = queue(item("a", "keep"), item("b", "keep"))
    q.begin(item("a", "keep"), 0.0, download=True)

    with pytest.raises(RuntimeError):
        q.begin(item("b", "keep"), 0.0, download=True)
    assert q.busy == "a"


@pytest.mark.parametrize(
    ("decision", "expected"),
    [("transcribe", True), ("keep", True), ("pending", True), ("trash", False)],
)
def test_only_inbox_items_outside_the_trash_are_delivered(decision: str, expected: bool) -> None:
    q = queue(item("a", decision))

    assert q.deliverable("a") is expected
    assert q.deliverable("unknown") is False


@pytest.mark.parametrize(
    ("now", "expected"),
    [
        (time(0, 59), False),
        (time(1, 0), True),
        (time(5, 59), True),
        (time(6, 0), False),
        (time(12, 0), False),
    ],
)
def test_the_default_window_is_one_to_six(now: time, expected: bool) -> None:
    assert in_window(now, time(1, 0), time(6, 0)) is expected


def test_a_window_can_cross_midnight() -> None:
    assert in_window(time(23, 30), time(22, 0), time(2, 0))
    assert in_window(time(1, 0), time(22, 0), time(2, 0))
    assert not in_window(time(12, 0), time(22, 0), time(2, 0))


def test_an_empty_window_is_always_closed() -> None:
    assert not in_window(time(3, 0), time(3, 0), time(3, 0))


def test_transcription_waits_for_the_window_and_the_download() -> None:
    q = queue(item("a", "transcribe"), item("b", "keep"))

    assert q.next_transcription(time(3, 0)) is None  # not downloaded yet
    q.mark_downloaded("a")
    q.mark_downloaded("b")
    assert q.next_transcription(time(12, 0)) is None  # outside the window
    chosen = q.next_transcription(time(3, 0))
    assert chosen is not None
    assert chosen.code == "a"  # keep items are never transcribed


def test_transcription_runs_one_process_at_a_time_and_once_per_item() -> None:
    q = queue(item("a", "transcribe"), item("b", "transcribe"))
    q.mark_downloaded("a")
    q.mark_downloaded("b")
    first = q.next_transcription(time(2, 0))
    assert first is not None
    q.begin(first, 0.0, download=False)

    assert q.next_transcription(time(2, 0)) is None
    q.end(0.0)
    q.mark_transcribed("a")
    second = q.next_transcription(time(2, 0))
    assert second is not None
    assert second.code == "b"


def test_eviction_removes_the_oldest_first_until_it_fits() -> None:
    stored = [
        StoredMedia("new", 40, 300.0),
        StoredMedia("old", 40, 100.0),
        StoredMedia("mid", 40, 200.0),
    ]

    assert codes_to_evict(stored, 100) == ["old"]
    assert codes_to_evict(stored, 50) == ["old", "mid"]
    assert codes_to_evict(stored, 120) == []


def test_eviction_spares_protected_codes() -> None:
    stored = [StoredMedia("old", 40, 100.0), StoredMedia("new", 40, 300.0)]

    assert codes_to_evict(stored, 50, keep=frozenset({"old"})) == ["new"]
