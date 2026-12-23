"""Arquivos de mídia: layout, transcrição atômica, entrega por pedaços e uso de disco."""

import json
import os
import stat
import sys
from collections.abc import Callable, Iterator
from pathlib import Path
from types import SimpleNamespace

import pytest

from uniover_agent.adapters.media_store import (
    InvalidMediaCodeError,
    LinkedMediaPathError,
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


LinkFolder = Callable[[Path, Path], None]
FOLDERS = pytest.mark.parametrize("folder", [".", "videos", "videos/transcricoes"])


@pytest.fixture
def link_folder() -> Iterator[LinkFolder]:
    """Makes a folder link that needs no privilege; only the link itself is removed at the end."""
    links: list[Path] = []

    def make(link: Path, target: Path) -> None:
        if sys.platform == "win32":
            import _winapi  # noqa: PLC0415 - Windows only

            _winapi.CreateJunction(str(target), str(link))
        else:
            link.symlink_to(target, target_is_directory=True)
        links.append(link)

    yield make
    for link in links:
        link.unlink()


def linked_store(tmp_path: Path, folder: str, link_folder: LinkFolder) -> tuple[MediaStore, Path]:
    """A store with one of its folders replaced by a link to an outside folder with its files."""
    root = tmp_path / "midia"
    outside = tmp_path / "outside"
    MediaStore(outside).write_transcript("abc", [], "pt", "small")
    MediaStore(outside).path("abc", "video").write_bytes(b"outside")
    link = root / folder
    link.parent.mkdir(parents=True, exist_ok=True)
    link_folder(link, outside / folder)
    return MediaStore(root), outside


def snapshot(folder: Path) -> dict[Path, bytes]:
    return {path: path.read_bytes() for path in folder.rglob("*") if path.is_file()}


def mark_as_link(monkeypatch: pytest.MonkeyPatch, linked: Path, mode: int, attributes: int) -> None:
    """Reports `linked` as a link: creating a file link on Windows needs a privilege."""
    real = os.lstat

    def lstat(path: Path) -> object:
        info = real(path)
        if Path(path) != linked:
            return info
        return SimpleNamespace(
            st_mode=mode,
            st_file_attributes=attributes,
            st_nlink=1,
            st_ino=info.st_ino,
            st_dev=info.st_dev,
            st_size=info.st_size,
            st_mtime=info.st_mtime,
        )

    monkeypatch.setattr(os, "lstat", lstat)


@FOLDERS
def test_a_linked_folder_is_never_written_through(
    tmp_path: Path, folder: str, link_folder: LinkFolder
) -> None:
    store, outside = linked_store(tmp_path, folder, link_folder)
    before = snapshot(outside)

    with pytest.raises(LinkedMediaPathError):
        store.write_transcript("abc", [TranscriptSegment(0.0, 1.0, "new")], "pt", "small")

    assert snapshot(outside) == before


@FOLDERS
def test_a_linked_folder_is_never_read_listed_or_deleted_through(
    tmp_path: Path, folder: str, link_folder: LinkFolder
) -> None:
    store, outside = linked_store(tmp_path, folder, link_folder)
    before = snapshot(outside)

    assert store.read_chunk("abc", "transcript", 0, 4) is None
    assert store.stored() == []
    with pytest.raises(LinkedMediaPathError):
        store.delete("abc")
    assert snapshot(outside) == before


@pytest.mark.parametrize(
    ("mode", "attributes"),
    [(stat.S_IFLNK, 0), (stat.S_IFREG, 0x400)],
    ids=["symlink", "reparse-point"],
)
def test_a_linked_file_is_not_read_counted_or_replaced(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mode: int, attributes: int
) -> None:
    store = MediaStore(tmp_path)
    store.write_transcript("abc", [], "pt", "small")
    target = store.path("abc", "transcript")
    before = target.read_bytes()
    mark_as_link(monkeypatch, target, mode, attributes)

    assert store.read_chunk("abc", "transcript", 0, 4) is None
    assert store.stored() == []
    with pytest.raises(LinkedMediaPathError):
        store.write_transcript("abc", [], "en", "small")
    assert target.read_bytes() == before


def test_a_file_with_a_second_name_is_not_delivered(tmp_path: Path) -> None:
    store = MediaStore(tmp_path / "midia")
    outside = tmp_path / "outside.txt"
    outside.write_bytes(b"outside")
    store.path("abc", "video").parent.mkdir(parents=True)
    os.link(outside, store.path("abc", "video"))

    assert store.read_chunk("abc", "video", 0, 4) is None
    store.delete("abc")
    assert outside.read_bytes() == b"outside"


def test_a_temporary_name_that_already_exists_is_never_written_through(tmp_path: Path) -> None:
    store = MediaStore(tmp_path / "midia")
    outside = tmp_path / "outside.txt"
    outside.write_bytes(b"outside")
    target = store.path("abc", "transcript")
    target.parent.mkdir(parents=True)
    os.link(outside, target.with_name("abc.json.tmp"))

    store.write_transcript("abc", [], "pt", "small")

    assert outside.read_bytes() == b"outside"
    assert json.loads(target.read_text(encoding="utf-8"))["language"] == "pt"


def test_two_writers_of_one_transcript_do_not_share_a_temporary_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = MediaStore(tmp_path)
    real = os.replace

    def replace_after_another_writer(source: Path, target: Path) -> None:
        monkeypatch.setattr(os, "replace", real)
        store.write_transcript("abc", [], "en", "small")
        real(source, target)

    monkeypatch.setattr(os, "replace", replace_after_another_writer)
    store.write_transcript("abc", [], "pt", "small")

    target = store.path("abc", "transcript")
    assert json.loads(target.read_text(encoding="utf-8"))["language"] == "pt"
    assert [path.name for path in target.parent.iterdir()] == ["abc.json"]


def test_a_folder_swapped_for_a_link_while_opening_is_not_delivered(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, link_folder: LinkFolder
) -> None:
    store = MediaStore(tmp_path / "midia")
    outside = MediaStore(tmp_path / "outside")
    for each, data in ((store, b"inside"), (outside, b"outside")):
        each.path("abc", "video").parent.mkdir(parents=True)
        each.path("abc", "video").write_bytes(data)
    videos = store.path("abc", "video").parent
    real = Path.open

    def swap_then_open(path: Path, mode: str) -> object:
        monkeypatch.setattr(Path, "open", real)
        videos.rename(tmp_path / "moved")
        link_folder(videos, outside.path("abc", "video").parent)
        return real(path, mode)

    monkeypatch.setattr(Path, "open", swap_then_open)

    assert store.read_chunk("abc", "video", 0, 7) is None


def test_a_file_removed_while_listing_is_skipped(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = MediaStore(tmp_path)
    store.path("a", "video").parent.mkdir(parents=True)
    for code in ("a", "b"):
        store.path(code, "video").write_bytes(b"x")
    real = os.lstat

    def lstat(path: Path) -> os.stat_result:
        if Path(path) == store.path("a", "video"):
            raise FileNotFoundError
        return real(path)

    monkeypatch.setattr(os, "lstat", lstat)

    assert [media.code for media in store.stored()] == ["b"]
