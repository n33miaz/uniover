"""Arquivos de mídia: layout, transcrição atômica, entrega por pedaços e uso de disco."""

import json
import os
from pathlib import Path

import pytest

from uniover_agent.adapters.media_store import (
    InvalidMediaCodeError,
    MediaStore,
    TranscriptSegment,
    default_root,
)
from uniover_agent.core.media_queue import codes_to_evict


def test_files_live_under_the_documented_layout(tmp_path: Path) -> None:
    store = MediaStore(tmp_path)

    assert store.path("abc", "video") == tmp_path / "videos" / "abc.mp4"
    assert store.path("abc", "poster") == tmp_path / "videos" / "abc.jpg"
    assert store.path("abc", "transcript") == tmp_path / "videos" / "transcricoes" / "abc.json"


def test_the_default_root_is_under_local_app_data() -> None:
    assert default_root("C:/Users/x/AppData/Local") == Path(
        "C:/Users/x/AppData/Local/UniOver/midia"
    )


@pytest.mark.parametrize("value", [None, "", "   "])
def test_the_default_root_needs_local_app_data(
    monkeypatch: pytest.MonkeyPatch, value: str | None
) -> None:
    monkeypatch.delenv("LOCALAPPDATA", raising=False)
    with pytest.raises(RuntimeError):
        default_root(value)


@pytest.mark.parametrize("code", ["", "../x", "a/b", "a\\b", "a.b", "x" * 65])
def test_a_code_that_is_not_a_plain_name_is_refused(tmp_path: Path, code: str) -> None:
    with pytest.raises(InvalidMediaCodeError):
        MediaStore(tmp_path).path(code, "video")


@pytest.mark.parametrize("code", ["CON", "nul", "Aux", "prn", "COM1", "lpt9", "com0"])
def test_a_windows_device_name_is_refused(tmp_path: Path, code: str) -> None:
    with pytest.raises(InvalidMediaCodeError):
        MediaStore(tmp_path).path(code, "video")


def test_a_file_in_the_wrong_folder_does_not_count_toward_the_cap(tmp_path: Path) -> None:
    store = MediaStore(tmp_path)
    store.path("abc", "video").parent.mkdir(parents=True)
    (store.path("abc", "video").parent / "abc.json").write_bytes(b"x" * 10)

    assert store.stored() == []
    store.delete("abc")
    assert store.used_bytes() == 0


def test_a_failed_swap_leaves_no_temporary_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = MediaStore(tmp_path)

    def locked(source: object, target: object) -> None:
        raise PermissionError

    monkeypatch.setattr(os, "replace", locked)
    with pytest.raises(PermissionError):
        store.write_transcript("abc", [], "pt", "small")

    assert list(store.path("abc", "transcript").parent.iterdir()) == []


def test_a_transcript_is_written_with_segments_language_and_model(tmp_path: Path) -> None:
    store = MediaStore(tmp_path)

    store.write_transcript("abc", [TranscriptSegment(0.0, 1.5, "olá")], "pt", "small")

    body = json.loads(store.path("abc", "transcript").read_text(encoding="utf-8"))
    assert body == {
        "language": "pt",
        "model": "small",
        "segments": [{"s": 0.0, "e": 1.5, "t": "olá"}],
    }
    assert [p.name for p in store.path("abc", "transcript").parent.iterdir()] == ["abc.json"]


def test_a_failed_swap_keeps_the_previous_transcript(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = MediaStore(tmp_path)
    store.write_transcript("abc", [TranscriptSegment(0.0, 1.0, "old")], "pt", "small")

    def locked(source: object, target: object) -> None:
        raise PermissionError

    monkeypatch.setattr(os, "replace", locked)
    with pytest.raises(PermissionError):
        store.write_transcript("abc", [TranscriptSegment(0.0, 1.0, "new")], "pt", "small")

    body = json.loads(store.path("abc", "transcript").read_text(encoding="utf-8"))
    assert body["segments"][0]["t"] == "old"


def test_a_file_is_delivered_in_chunks_until_the_last_one(tmp_path: Path) -> None:
    store = MediaStore(tmp_path)
    store.path("abc", "video").parent.mkdir(parents=True)
    store.path("abc", "video").write_bytes(b"0123456789")

    assert store.read_chunk("abc", "video", 0, 4) == (b"0123", False)
    assert store.read_chunk("abc", "video", 4, 4) == (b"4567", False)
    assert store.read_chunk("abc", "video", 8, 4) == (b"89", True)
    assert store.read_chunk("abc", "video", 10, 4) == (b"", True)


def test_a_missing_file_or_a_bad_range_is_not_delivered(tmp_path: Path) -> None:
    store = MediaStore(tmp_path)

    assert store.read_chunk("abc", "video", 0, 4) is None
    store.path("abc", "video").parent.mkdir(parents=True)
    store.path("abc", "video").write_bytes(b"x")
    assert store.read_chunk("abc", "video", -1, 4) is None
    assert store.read_chunk("abc", "video", 0, 0) is None


def test_disk_use_adds_every_file_of_a_video_and_feeds_the_cap(tmp_path: Path) -> None:
    store = MediaStore(tmp_path)
    store.write_transcript("old", [], "pt", "small")
    for code, size, mtime in (("old", 60, 100), ("new", 60, 200)):
        for kind in ("video", "poster"):
            path = store.path(code, kind)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"x" * (size // 2))
            os.utime(path, (mtime, mtime))
    os.utime(store.path("old", "transcript"), (100, 100))

    stored = {media.code: media for media in store.stored()}
    assert stored["new"].size_bytes == 60
    assert stored["old"].size_bytes > 60
    assert store.used_bytes() == sum(media.size_bytes for media in stored.values())
    assert codes_to_evict(store.stored(), store.used_bytes() - 1) == ["old"]


def test_deleting_a_video_removes_all_its_files_and_nothing_else(tmp_path: Path) -> None:
    store = MediaStore(tmp_path)
    store.write_transcript("a", [], "pt", "small")
    store.write_transcript("b", [], "pt", "small")
    for kind in ("video", "poster"):
        store.path("a", kind).write_bytes(b"x")
        store.path("b", kind).write_bytes(b"x")

    store.delete("a")

    assert [media.code for media in store.stored()] == ["b"]
    store.delete("a")  # idempotent
