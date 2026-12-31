"""The files of a start are read before Python asks for them, only when the supervisor says so."""

import json
import os
import subprocess
import sys
import threading
from pathlib import Path
from types import ModuleType, SimpleNamespace

import pytest

from uniover_agent import start_ahead, start_steps


def _module(name: str, **spec: str | None) -> ModuleType:
    module = ModuleType(name)
    module.__spec__ = SimpleNamespace(**spec)  # type: ignore[assignment]
    return module


@pytest.fixture
def listing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    path = tmp_path / "runtime" / start_ahead.LIST_FILE
    path.parent.mkdir()
    monkeypatch.setenv(start_ahead.VARIABLE, str(path))
    return path


def test_every_listed_file_is_read_and_a_missing_one_is_skipped(
    tmp_path: Path, listing: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    files = [tmp_path / f"{n}.pyc" for n in range(20)]
    for file in files:
        file.write_bytes(b"x" * 10)
    listing.write_text("\n".join(map(str, [tmp_path / "gone.pyc", *files])), encoding="utf-8")
    seen: list[str] = []
    real = start_ahead.read_file

    def noted(name: str) -> None:
        seen.append(name)
        real(name)

    monkeypatch.setattr(start_ahead, "read_file", noted)
    for thread in start_ahead.begin():
        assert thread.daemon
        thread.join(10)
    assert sorted(seen) == sorted(map(str, [tmp_path / "gone.pyc", *files]))
    # The children of the agent do not read them again.
    assert start_ahead.VARIABLE not in os.environ


@pytest.mark.parametrize("content", [None, b"", b"\xff\xfe\x00broken"])
def test_a_list_that_cannot_be_used_never_stops_the_start(
    listing: Path, content: bytes | None
) -> None:
    if content is not None:
        listing.write_bytes(content)
    for thread in start_ahead.begin():
        thread.join(10)


def test_without_the_variable_nothing_is_read(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(start_ahead.VARIABLE, raising=False)
    before = threading.active_count()
    assert start_ahead.begin() == []
    assert threading.active_count() == before


def test_the_list_holds_what_was_loaded_when_the_connection_was_asked(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    compiled, source, native, late = (
        tmp_path / name for name in ("a.pyc", "b.py", "c.pyd", "late.pyc")
    )
    for file in (compiled, source, native, late):
        file.write_bytes(b"x")
    modules = {
        "a": _module("a", cached=str(compiled), origin=str(tmp_path / "a.py")),
        "b": _module("b", cached=str(tmp_path / "b.pyc"), origin=str(source)),
        "c": _module("c", cached=None, origin=str(native)),
        "built": _module("built", cached=None, origin="built-in"),
        "bare": ModuleType("bare"),
    }
    monkeypatch.setattr(sys, "modules", modules)
    start_ahead.remember()
    modules["late"] = _module("late", cached=str(late), origin=None)
    monkeypatch.undo()
    runtime = tmp_path / "runtime"
    runtime.mkdir()
    start_ahead.save(runtime)
    text = (runtime / start_ahead.LIST_FILE).read_text(encoding="utf-8")
    assert text.split("\n") == [str(compiled), str(source), str(native)]
    assert [file.name for file in runtime.iterdir()] == [start_ahead.LIST_FILE]
    start_ahead.save(tmp_path / "no such folder")  # never an error


def test_the_package_reads_ahead_before_its_other_modules(listing: Path) -> None:
    listing.write_text(__file__, encoding="utf-8")
    code = (
        "import json, os, sys, uniover_agent;"
        "print(json.dumps(['uniover_agent.start_ahead' in sys.modules,"
        "'uniover_agent.main' in sys.modules, 'UNIOVER_START_FILES' in os.environ]))"
    )
    for wanted, environment in (
        ([True, False, False], dict(os.environ)),
        ([False] * 3, {k: v for k, v in os.environ.items() if k != start_ahead.VARIABLE}),
    ):
        done = subprocess.run(  # noqa: S603 - this Python and the code above
            [sys.executable, "-c", code], env=environment, capture_output=True, check=True
        )
        assert json.loads(done.stdout) == wanted


@pytest.mark.skipif(sys.platform != "win32", reason="needs Windows")
@pytest.mark.parametrize("boost", ["1", ""])
def test_the_high_class_of_the_start_counts_from_the_first_line(
    listing: Path, monkeypatch: pytest.MonkeyPatch, boost: str
) -> None:
    monkeypatch.setenv("UNIOVER_START_BOOST", boost)
    code = (
        "import uniover_agent;"
        "from uniover_agent.adapters import windows_scheduling as w; print(w.read_priorities()[0])"
    )
    done = subprocess.run(  # noqa: S603 - this Python and the code above
        [sys.executable, "-c", code], capture_output=True, check=True
    )
    # Without it the class is the one of whoever runs the tests.
    assert (int(done.stdout) == 0x80) is (boost == "1")


def test_main_is_one_of_the_steps(monkeypatch: pytest.MonkeyPatch) -> None:
    from uniover_agent import main as entry  # noqa: PLC0415

    monkeypatch.setattr(start_steps, "_STEPS", {"code": 1.0})
    with pytest.raises(SystemExit):
        entry.main(["--help"])
    assert list(start_steps.steps()) == ["code", "main"]
