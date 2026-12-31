"""Failure contracts of the icon tools, with the operating system replaced by fakes."""

import logging
import zipfile
from collections.abc import Iterator, Sequence
from pathlib import Path
from typing import NoReturn

import pytest

from uniover_agent.adapters.apk_tools import (
    Aapt2Inspector,
    FileIconCache,
    TempApkScratch,
    locate_build_tool,
)
from uniover_agent.adapters.tv_adb_parsing import AdbOutput
from uniover_agent.ports import AppIcon, IconToolError

SECRET = "private-detail"


def fail_with_os_error(*args: object, **kwargs: object) -> NoReturn:
    raise PermissionError(SECRET)


def test_an_unreadable_sdk_root_does_not_hide_the_tool_in_the_next_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("LOCALAPPDATA", raising=False)
    monkeypatch.setenv("ANDROID_HOME", "broken-sdk")
    monkeypatch.setenv("ANDROID_SDK_ROOT", "good-sdk")
    tool = Path("good-sdk") / "build-tools" / "35.0.0" / "tool"

    def glob(root: Path, pattern: str) -> Iterator[Path]:
        if root == Path("broken-sdk"):
            raise PermissionError(SECRET)
        return iter([tool])

    monkeypatch.setattr(Path, "glob", glob)
    monkeypatch.setattr(Path, "is_file", lambda path: path == tool)

    assert locate_build_tool("tool", None) == tool


async def test_an_execution_failure_is_logged_without_paths_or_system_messages(
    caplog: pytest.LogCaptureFixture,
) -> None:
    async def runner(argv: Sequence[str], seconds: float) -> AdbOutput:
        raise PermissionError(SECRET)

    inspector = Aapt2Inspector(Path(SECRET) / "aapt2", runner=runner)

    with pytest.raises(IconToolError):
        await inspector.dump_badging(Path(SECRET) / "app.apk")

    assert "PermissionError" in caplog.text
    assert SECRET not in caplog.text


class FakeArchive:
    """Stands in for `zipfile.ZipFile`: a small declared size, then a scripted read."""

    def __init__(self, outcome: bytes | Exception) -> None:
        self.outcome = outcome

    def __enter__(self) -> FakeArchive:
        return self

    def __exit__(self, *exc_info: object) -> None:
        return None

    def getinfo(self, name: str) -> zipfile.ZipInfo:
        info = zipfile.ZipInfo(name)
        info.file_size = 1
        return info

    def read(self, info: zipfile.ZipInfo) -> bytes:
        if isinstance(self.outcome, Exception):
            raise self.outcome
        return self.outcome


@pytest.mark.parametrize(
    "failure",
    [
        NotImplementedError("unsupported compression"),
        RuntimeError("password required"),
        EOFError("truncated member"),
    ],
)
async def test_a_member_that_cannot_be_decoded_is_a_tool_error(
    failure: Exception, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(zipfile, "ZipFile", lambda path: FakeArchive(failure))

    with pytest.raises(IconToolError) as caught:
        await Aapt2Inspector(Path("aapt2")).read_member(Path("app.apk"), "res/a.png", 4)

    assert caught.value.__cause__ is failure
    assert str(failure) not in str(caught.value)


async def test_a_member_longer_than_it_declares_is_still_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(zipfile, "ZipFile", lambda path: FakeArchive(b"12345"))

    inspector = Aapt2Inspector(Path("aapt2"))

    assert await inspector.read_member(Path("app.apk"), "res/a.png", 4) is None


@pytest.mark.parametrize("operation", ["load", "store"])
def test_the_cache_refuses_a_negative_version(operation: str) -> None:
    cache = FileIconCache(Path("icons"))

    with pytest.raises(ValueError):
        if operation == "load":
            cache.load("com.a.b", -1)
        else:
            cache.store("com.a.b", -1, None)


def test_an_unreadable_entry_is_a_miss_and_other_entries_are_not_tried(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    attempted: list[str] = []

    def read_bytes(path: Path) -> bytes:
        attempted.append(path.suffix)
        raise PermissionError(SECRET)

    monkeypatch.setattr(Path, "read_bytes", read_bytes)
    monkeypatch.setattr(Path, "is_file", lambda path: True)

    assert FileIconCache(Path("icons")).load("com.a.b", 1) is None
    assert attempted == [".png"]
    assert "PermissionError" in caplog.text
    assert SECRET not in caplog.text


def test_a_failed_replacement_keeps_the_previous_entries(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    removed: list[Path] = []
    monkeypatch.setattr(Path, "mkdir", lambda path, **kwargs: None)
    monkeypatch.setattr(Path, "write_bytes", lambda path, data: len(data))
    monkeypatch.setattr(Path, "replace", fail_with_os_error)
    monkeypatch.setattr(Path, "glob", lambda path, pattern: iter([path / "com.a.b-1.r4.png"]))
    monkeypatch.setattr(Path, "unlink", lambda path, **kwargs: removed.append(path))

    FileIconCache(Path("icons")).store("com.a.b", 2, AppIcon("image/png", b"png"))

    assert removed == []
    assert "PermissionError" in caplog.text
    assert SECRET not in caplog.text


@pytest.mark.parametrize("operation", ["purge", "discard"])
def test_an_apk_still_in_use_does_not_break_the_cleanup(
    operation: str, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    monkeypatch.setattr(Path, "glob", lambda path, pattern: iter([path / "left.apk"]))
    monkeypatch.setattr(Path, "unlink", fail_with_os_error)
    scratch = TempApkScratch(Path("scratch"))

    if operation == "purge":
        scratch.purge()
    else:
        scratch.discard(Path("scratch") / "left.apk")

    assert "PermissionError" in caplog.text
    assert SECRET not in caplog.text
