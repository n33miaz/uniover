"""Edges of the in-use marks and of the wait clock that the update flow tests do not reach."""

import os
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import update_in_use as module

NOW = 1_800_000_000.0
WINDOW = 60.0
CEILING = 600.0
SHA = "a" * 40
OTHER = "b" * 40
MARKERS = [module.TV_LAST_USE_FILE, module.PC_LAST_USE_FILE]
CHECKS = {module.TV_LAST_USE_FILE: module.tv_in_use, module.PC_LAST_USE_FILE: module.pc_in_use}
MALFORMED = [
    b"",
    b"\n",
    SHA.encode(),
    f"{SHA}|".encode(),
    f"{SHA}|soon".encode(),
    f"{SHA}|soon|again".encode(),
    f"{NOW:.0f}\n".encode(),
    b"\xff\xfe\x00broken",
]


@pytest.fixture
def source(tmp_path: Path) -> Path:
    (tmp_path / "runtime").mkdir()
    return tmp_path / "app"


def mark(source: Path, name: str, age: float) -> None:
    path = source.parent / "runtime" / name
    path.write_text("", encoding="ascii")
    os.utime(path, (NOW - age, NOW - age))


def clock(source: Path) -> Path:
    return source.parent / "runtime" / module.TV_WAIT_FILE


def set_clock(source: Path, content: str) -> None:
    clock(source).write_text(content, encoding="utf-8", newline="\n")


def stored(source: Path) -> str:
    return clock(source).read_text(encoding="utf-8")


def break_call(
    monkeypatch: pytest.MonkeyPatch, method: str, target: Path, error: OSError
) -> list[Path]:
    """Make `Path.<method>` raise for `target` only; returns the calls that hit it."""
    real: Callable[..., Any] = getattr(Path, method)
    hits: list[Path] = []

    def fake(path: Path, *args: Any, **kwargs: Any) -> Any:
        if path == target:
            hits.append(path)
            raise error
        return real(path, *args, **kwargs)

    monkeypatch.setattr(Path, method, fake)
    return hits


def wait(source: Path, *, sha: str = SHA, in_use: bool = True, ceiling: float = CEILING) -> bool:
    return module.should_wait_for_tv(source, NOW, sha=sha, in_use=in_use, max_defer_seconds=ceiling)


@pytest.mark.parametrize("name", MARKERS)
@pytest.mark.parametrize(
    ("age", "in_use"),
    [
        (0.0, True),
        (WINDOW - 1, True),
        (WINDOW, False),
        (-(WINDOW - 1), True),
        (-WINDOW, False),
    ],
)
def test_the_window_is_open_on_both_ends(source: Path, name: str, age: float, in_use: bool) -> None:
    mark(source, name, age)
    assert CHECKS[name](source, NOW, WINDOW) is in_use


@pytest.mark.parametrize("name", MARKERS)
@pytest.mark.parametrize("idle_seconds", [0.0, -1.0])
def test_a_window_of_zero_or_less_never_counts_as_use(
    source: Path, name: str, idle_seconds: float
) -> None:
    mark(source, name, 0)
    assert CHECKS[name](source, NOW, idle_seconds) is False
    assert module.control_in_use(source, NOW, idle_seconds) is False


@pytest.mark.parametrize("name", MARKERS)
def test_a_mark_that_cannot_be_read_counts_as_idle(
    source: Path, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    mark(source, name, 0)
    hits = break_call(
        monkeypatch, "stat", source.parent / "runtime" / name, PermissionError("denied")
    )
    assert CHECKS[name](source, NOW, WINDOW) is False
    assert module.control_in_use(source, NOW, WINDOW) is False
    assert hits


@pytest.mark.parametrize("name", MARKERS)
def test_either_mark_alone_puts_the_control_in_use(source: Path, name: str) -> None:
    mark(source, name, 1)
    assert module.control_in_use(source, NOW, WINDOW) is True


@pytest.mark.parametrize("name", MARKERS)
def test_a_staged_source_reads_the_marks_of_the_installation(source: Path, name: str) -> None:
    mark(source, name, 1)
    staged = source.parent / "app.staging" / SHA
    assert CHECKS[name](staged, NOW, WINDOW) is True


@pytest.mark.parametrize(("in_use", "ceiling"), [(False, CEILING), (True, 0.0), (True, -1.0)])
def test_no_wait_and_no_clock_when_idle_or_without_a_ceiling(
    source: Path, in_use: bool, ceiling: float
) -> None:
    assert wait(source, in_use=in_use, ceiling=ceiling) is False
    assert not clock(source).exists()


def test_the_first_wait_starts_the_clock_and_creates_the_folder(tmp_path: Path) -> None:
    source = tmp_path / "app"
    assert wait(source) is True
    assert stored(source) == f"{SHA}|{NOW:.0f}\n"


@pytest.mark.parametrize(("elapsed", "waits"), [(CEILING - 1, True), (CEILING, False)])
def test_the_wait_ends_exactly_at_the_ceiling(source: Path, elapsed: float, waits: bool) -> None:
    set_clock(source, f"{SHA}|{NOW - elapsed:.0f}\n")
    assert wait(source) is waits


def test_a_start_in_the_future_is_restarted_now_and_keeps_the_return_mark(source: Path) -> None:
    set_clock(source, f"{SHA}|{NOW + 3600:.0f}|again\n")
    assert wait(source) is True
    assert stored(source) == f"{SHA}|{NOW:.0f}|again\n"


def test_a_new_commit_keeps_the_start_and_the_return_mark(source: Path) -> None:
    set_clock(source, f"{SHA}|{NOW - 30:.0f}|again\n")
    assert wait(source, sha=OTHER) is True
    assert stored(source) == f"{OTHER}|{NOW - 30:.0f}|again\n"


def test_a_clock_already_right_is_not_rewritten(
    source: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    set_clock(source, f"{SHA}|{NOW - 30:.0f}\n")
    hits = break_call(monkeypatch, "write_text", clock(source), PermissionError("denied"))
    assert wait(source) is True
    assert hits == []


@pytest.mark.parametrize("start", ["nan", "inf", "-inf"])
def test_a_start_that_is_not_finite_still_reaches_the_ceiling(source: Path, start: str) -> None:
    set_clock(source, f"{SHA}|{start}")
    assert wait(source) is True
    later = NOW + CEILING + 1
    assert (
        module.should_wait_for_tv(source, later, sha=SHA, in_use=True, max_defer_seconds=CEILING)
        is False
    )


@pytest.mark.parametrize("content", MALFORMED)
def test_a_malformed_clock_is_replaced_by_a_new_wait(source: Path, content: bytes) -> None:
    clock(source).write_bytes(content)
    assert wait(source) is True
    assert stored(source) == f"{SHA}|{NOW:.0f}\n"


@pytest.mark.parametrize("content", MALFORMED)
def test_settle_and_the_return_mark_leave_a_malformed_clock_alone(
    source: Path, content: bytes
) -> None:
    clock(source).write_bytes(content)
    module.settle_tv_wait(source, in_use=False, max_defer_seconds=CEILING)
    module.mark_tv_busy_again(source, SHA)
    assert clock(source).read_bytes() == content


def test_an_unreadable_clock_is_replaced_by_a_new_wait(
    source: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    set_clock(source, f"{SHA}|{NOW - CEILING:.0f}\n")
    hits = break_call(monkeypatch, "read_text", clock(source), PermissionError("denied"))
    assert wait(source) is True
    assert hits
    assert clock(source).read_bytes().decode().strip() == f"{SHA}|{NOW:.0f}"


@pytest.mark.parametrize("method", ["mkdir", "write_text"])
@pytest.mark.parametrize("previous", [None, f"{OTHER}|{NOW - 30:.0f}\n"])
def test_no_wait_when_the_clock_cannot_be_saved(
    source: Path, monkeypatch: pytest.MonkeyPatch, method: str, previous: str | None
) -> None:
    if previous is not None:
        set_clock(source, previous)
    target = clock(source).parent if method == "mkdir" else clock(source)
    hits = break_call(monkeypatch, method, target, PermissionError("denied"))
    assert wait(source) is False
    assert hits


@pytest.mark.parametrize("again", ["", "|again"])
def test_settle_keeps_the_clock_while_in_use(source: Path, again: str) -> None:
    content = f"{SHA}|{NOW:.0f}{again}\n"
    set_clock(source, content)
    module.settle_tv_wait(source, in_use=True, max_defer_seconds=CEILING)
    assert stored(source) == content


def test_settle_clears_the_clock_in_use_when_there_is_no_ceiling(source: Path) -> None:
    set_clock(source, f"{SHA}|{NOW:.0f}\n")
    module.settle_tv_wait(source, in_use=True, max_defer_seconds=0)
    assert not clock(source).exists()


def test_settle_without_a_clock_creates_nothing(source: Path) -> None:
    module.settle_tv_wait(source, in_use=False, max_defer_seconds=CEILING)
    assert not clock(source).exists()


def test_settle_survives_a_clock_it_cannot_delete(
    source: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    set_clock(source, f"{SHA}|{NOW:.0f}\n")
    hits = break_call(monkeypatch, "unlink", clock(source), PermissionError("denied"))
    with caplog.at_level("DEBUG", logger="uniover_agent.adapters.self_update"):
        module.settle_tv_wait(source, in_use=False, max_defer_seconds=CEILING)
    assert hits and clock(source).exists()
    assert len(caplog.records) == 1


def test_settle_keeps_the_return_mark_it_cannot_drop(
    source: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    content = f"{SHA}|{NOW:.0f}|again\n"
    set_clock(source, content)
    hits = break_call(monkeypatch, "write_text", clock(source), PermissionError("denied"))
    module.settle_tv_wait(source, in_use=False, max_defer_seconds=CEILING)
    assert hits
    assert stored(source) == content


def test_the_return_mark_takes_the_new_commit_and_keeps_the_start(source: Path) -> None:
    set_clock(source, f"{SHA}|{NOW - 30:.0f}\n")
    module.mark_tv_busy_again(source, OTHER)
    assert stored(source) == f"{OTHER}|{NOW - 30:.0f}|again\n"


def test_the_return_mark_does_not_start_a_wait(source: Path) -> None:
    module.mark_tv_busy_again(source, SHA)
    assert not clock(source).exists()


def test_a_return_mark_that_cannot_be_saved_leaves_the_clock(
    source: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    content = f"{SHA}|{NOW:.0f}\n"
    set_clock(source, content)
    hits = break_call(monkeypatch, "write_text", clock(source), PermissionError("denied"))
    module.mark_tv_busy_again(source, SHA)
    assert hits
    assert stored(source) == content
