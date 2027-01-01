"""The scan that sizes what a cleanup could free: it follows no link and changes nothing."""

import json
import os
import subprocess
import sys
from collections.abc import Callable, Iterator
from contextlib import AbstractContextManager, nullcontext
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Final

import pytest
from jsonschema import Draft202012Validator

from uniover_agent.adapters import pc_cleanup_scan
from uniover_agent.adapters.pc_cleanup_scan import BinUnreadableError, PcCleanupScan, hold
from uniover_agent.composition import pc_cleanup
from uniover_agent.core.pc.cleanup_scan import PLACES, TEMP_DAYS, CleanupReport

CONTRACT: Final = Path(__file__).resolve().parents[3] / "contracts" / "pc-cleanup"
NOW: Final = datetime(2026, 11, 5, 12, tzinfo=UTC).timestamp()
DAY: Final = 86400.0
CHROME: Final = ("Google", "Chrome", "User Data")
# Everything that changes a file or a folder, as Python itself reports it.
CHANGES: Final = {
    "os.chmod",
    "os.link",
    "os.mkdir",
    "os.remove",
    "os.rename",
    "os.rmdir",
    "os.symlink",
    "os.truncate",
    "os.utime",
    "shutil.move",
    "shutil.rmtree",
}
LinkFolder = Callable[[Path, Path], None]

_watching: list[str] | None = None


def _audit(event: str, args: tuple[Any, ...]) -> None:
    if _watching is None:
        return
    writes = event == "open" and isinstance(args[2], int) and args[2] & (os.O_WRONLY | os.O_RDWR)
    if event in CHANGES or writes:
        _watching.append(event)


@pytest.fixture
def changes(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """What the code under test changed on the disk; an audit hook cannot be taken off."""
    found: list[str] = []
    if not getattr(sys, "_uniover_cleanup_audit", False):
        sys.addaudithook(_audit)
        sys._uniover_cleanup_audit = True  # type: ignore[attr-defined]
    monkeypatch.setattr(sys.modules[__name__], "_watching", found)
    return found


@pytest.fixture
def local(tmp_path: Path) -> Path:
    # The real path: the temporary folder may come with a short name.
    folder = Path(os.path.realpath(tmp_path)) / "me" / "AppData" / "Local"
    folder.mkdir(parents=True)
    return folder


@pytest.fixture
def documents(local: Path) -> Path:
    folder = local.parents[1] / "Documents"
    put(folder / "letter.txt", 5000)
    return folder


@pytest.fixture
def link_folder() -> Iterator[LinkFolder]:
    """A junction on Windows, which needs no privilege; only the link is removed at the end."""
    links: list[Path] = []

    def make(link: Path, target: Path) -> None:
        link.parent.mkdir(parents=True, exist_ok=True)
        if sys.platform == "win32":
            import _winapi  # noqa: PLC0415 - only exists on Windows

            _winapi.CreateJunction(str(target), str(link))
        else:
            link.symlink_to(target, target_is_directory=True)
        links.append(link)

    yield make
    for link in links:
        link.unlink()


def put(file: Path, size: int, *, days: float = 30) -> Path:
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_bytes(b"x" * size)
    os.utime(file, (NOW - days * DAY, NOW - days * DAY))
    return file


def scan(local: Path, **changed: Any) -> CleanupReport:
    options: dict[str, Any] = {"recycle_bin": lambda: (0, 0), "now": lambda: NOW} | changed
    return PcCleanupScan(local, **options).scan()


def snapshot(folder: Path) -> dict[str, tuple[int, int, int]]:
    found = {}
    for path in folder.rglob("*"):
        info = path.lstat()
        found[str(path)] = (info.st_mode, info.st_size, info.st_mtime_ns)
    return found


def test_each_category_has_its_own_size(local: Path) -> None:
    put(local / "Temp" / "a.tmp", 10)
    put(local / "Temp" / "deep" / "er" / "b.tmp", 20)
    put(local.joinpath(*CHROME, "Default", "Cache", "Cache_Data", "f_1"), 100)
    put(local.joinpath(*CHROME, "Profile 2", "Code Cache", "js", "f_2"), 200)
    put(local / "Mozilla" / "Firefox" / "Profiles" / "x.default" / "cache2" / "f", 400)
    put(local / "D3DSCache" / "s" / "f", 1000)
    put(local / "Microsoft" / "Windows" / "Explorer" / "thumbcache_256.db", 2000)

    sizes = scan(local, recycle_bin=lambda: (7000, 3)).sizes

    assert {name: (size.bytes, size.items) for name, size in sizes.items()} == {
        "temp": (30, 2),
        "recycleBin": (7000, 3),
        "browserCache": (700, 3),
        "systemCache": (3000, 2),
    }
    assert all(size.complete and not size.links for size in sizes.values())


def test_what_is_not_a_cache_is_never_counted(local: Path, documents: Path) -> None:
    profile = local.joinpath(*CHROME, "Default")
    for name in ("History", "Login Data", "Bookmarks"):
        put(profile / name, 50)
    put(profile / "Service Worker" / "CacheStorage" / "f", 50)
    put(local / "Microsoft" / "Windows" / "Explorer" / "other.db", 50)
    put(local / "Microsoft" / "Windows" / "INetCache" / "Content.Outlook" / "a.docx", 50)
    put(local / "UniOver" / "config" / "agent.toml", 50)

    assert documents.is_dir()
    assert [size.bytes for size in scan(local).sizes.values()] == [0, 0, 0, 0]


def test_a_recent_temporary_file_is_kept_apart(local: Path) -> None:
    put(local / "Temp" / "old", 10, days=TEMP_DAYS + 1)
    put(local / "Temp" / "new", 300, days=TEMP_DAYS - 1)

    temp = scan(local).sizes["temp"]

    assert (temp.bytes, temp.items, temp.kept_bytes) == (10, 1, 300)


def test_a_linked_folder_inside_an_allowed_one_is_not_entered(
    local: Path, documents: Path, link_folder: LinkFolder
) -> None:
    put(local / "Temp" / "a.tmp", 10)
    link_folder(local / "Temp" / "docs", documents)

    temp = scan(local).sizes["temp"]

    assert (temp.bytes, temp.links) == (10, 1)


@pytest.mark.parametrize("parts", [("Temp",), (*CHROME, "Default", "Cache")])
def test_an_allowed_folder_that_is_a_link_is_not_entered(
    local: Path, documents: Path, link_folder: LinkFolder, parts: tuple[str, ...]
) -> None:
    link_folder(local.joinpath(*parts), documents)

    sizes = scan(local).sizes

    assert sum(size.bytes for size in sizes.values()) == 0
    assert sum(size.links for size in sizes.values()) == 1


def test_a_link_above_an_allowed_folder_is_not_crossed(
    local: Path, documents: Path, link_folder: LinkFolder
) -> None:
    put(documents / "Default" / "Cache" / "mine.txt", 5000)
    put(documents / "Profile 1" / "Cache" / "mine.txt", 5000)
    link_folder(local.joinpath(*CHROME), documents)

    cache = scan(local).sizes["browserCache"]

    assert cache.bytes == 0
    assert cache.links > 0


def test_a_linked_profile_is_not_crossed(
    local: Path, documents: Path, link_folder: LinkFolder
) -> None:
    put(documents / "Cache" / "mine.txt", 5000)
    link_folder(local.joinpath(*CHROME, "Profile 1"), documents)

    cache = scan(local).sizes["browserCache"]

    assert cache.bytes == 0
    assert cache.links > 0


def test_a_folder_swapped_for_a_link_during_the_scan_is_not_entered(
    local: Path, documents: Path, link_folder: LinkFolder
) -> None:
    victim = local / "Temp" / "sub"
    put(victim / "a.tmp", 10)

    def swapping(folder: str) -> AbstractContextManager[object]:
        if folder.endswith("sub") and not victim.is_symlink() and not victim.is_junction():
            victim.rename(local / "moved")
            link_folder(victim, documents)
        return hold(folder)

    temp = scan(local, hold=swapping).sizes["temp"]

    assert (temp.bytes, temp.links) == (0, 1)


@pytest.mark.skipif(sys.platform == "win32", reason="a file link needs a privilege on Windows")
def test_a_linked_file_is_not_counted(local: Path, documents: Path) -> None:
    (local / "Temp").mkdir()
    (local / "Temp" / "link.txt").symlink_to(documents / "letter.txt")

    temp = scan(local).sizes["temp"]

    assert (temp.bytes, temp.items, temp.links) == (0, 0, 1)


def test_the_scan_changes_nothing(
    local: Path, documents: Path, link_folder: LinkFolder, changes: list[str]
) -> None:
    for place in PLACES:
        names = [part.replace("*", "1") for part in place.parts]
        put(local.joinpath(*names, (place.files or "f").replace("*", "1")), 10)
    link_folder(local / "Temp" / "docs", documents)
    before = snapshot(local.parents[1])
    changes.clear()

    report = scan(local)

    assert changes == []
    assert snapshot(local.parents[1]) == before
    assert sum(size.items for size in report.sizes.values()) == len(PLACES)


def test_the_watch_over_changes_sees_a_deletion(local: Path, changes: list[str]) -> None:
    put(local / "a", 1)
    changes.clear()

    (local / "a").unlink()

    assert changes == ["os.remove"]


def test_a_folder_that_cannot_be_read_is_counted_and_the_rest_goes_on(local: Path) -> None:
    put(local / "Temp" / "closed" / "a", 10)
    put(local / "Temp" / "open" / "b", 20)

    def refusing(folder: str) -> AbstractContextManager[object]:
        if folder.endswith("closed"):
            raise PermissionError(13, "denied")
        return nullcontext()

    temp = scan(local, hold=refusing).sizes["temp"]

    assert (temp.bytes, temp.unreadable, temp.complete) == (20, 1, True)


def test_a_recycle_bin_that_does_not_answer_is_unreadable(local: Path) -> None:
    def broken() -> tuple[int, int]:
        raise BinUnreadableError

    assert scan(local, recycle_bin=broken).sizes["recycleBin"].unreadable == 1


def test_the_scan_stops_at_its_deadline_and_says_so(local: Path) -> None:
    for number in range(5):
        put(local / "Temp" / str(number), 10)
    put(local / "D3DSCache" / "f", 10)
    ticks = iter(range(100))

    sizes = scan(local, seconds=3, clock=lambda: float(next(ticks))).sizes

    assert 0 < sizes["temp"].items < 5
    assert not sizes["temp"].complete
    assert not sizes["systemCache"].complete


def test_the_report_follows_the_contract_and_carries_no_name(local: Path) -> None:
    put(local / "Temp" / "private-name.txt", 10)
    schema = json.loads((CONTRACT / "scan.v1.schema.json").read_text("utf-8"))

    body = scan(local).as_body()

    Draft202012Validator(schema).validate(body)
    assert body["at"] == "2026-11-05T12:00:00Z"
    assert "private-name" not in json.dumps(body)


@pytest.mark.skipif(sys.platform != "win32", reason="precisa do Windows")
def test_the_real_folders_and_recycle_bin_of_this_user_can_be_read() -> None:
    folder = pc_cleanup_scan.user_local_folder()

    size, items = pc_cleanup_scan.windows_recycle_bin()

    assert folder.is_dir()
    assert size >= 0
    assert items >= 0


@pytest.mark.parametrize(
    ("folder", "profiles", "allowed"),
    [
        (r"C:\Users\me\AppData\Local", r"C:\Users", True),
        (r"c:\users\me\AppData\Local", r"C:\Users", True),
        (r"C:\Windows\System32\config\systemprofile\AppData\Local", r"C:\Users", False),
        (r"C:\Users", r"C:\Users", False),
        (r"C:\Users2\me\AppData\Local", r"C:\Users", False),
        ("", r"C:\Users", False),
        (r"C:\Users\me\AppData\Local", "", False),
    ],
)
def test_only_the_folder_of_a_person_is_scanned(folder: str, profiles: str, allowed: bool) -> None:
    assert pc_cleanup_scan.belongs_to_a_person(folder, profiles) is allowed


def test_the_command_prints_the_report(
    local: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    put(local / "Temp" / "a", 10)
    monkeypatch.setattr(pc_cleanup, "user_local_folder", lambda: local)
    monkeypatch.setattr(pc_cleanup, "windows_recycle_bin", lambda: (5, 1))

    monkeypatch.setattr(sys, "argv", ["pc_cleanup"])
    pc_cleanup.main()

    categories = json.loads(capsys.readouterr().out)["categories"]
    assert categories["recycleBin"]["bytes"] == 5


def test_the_command_refuses_arguments() -> None:
    command = [sys.executable, "-m", "uniover_agent.composition.pc_cleanup", "--delete"]

    done = subprocess.run(command, capture_output=True, check=False, text=True)  # noqa: S603

    assert done.returncode == 2
    assert done.stdout == ""
