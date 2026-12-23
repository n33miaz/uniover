"""A commit that leaves the files the installation uses as they are is not a new version."""

import json
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
import pytest

from uniover_agent.adapters import current_pointer as pointer
from uniover_agent.adapters import self_update as module
from uniover_agent.adapters.update_basics import UpdateResult, read_version
from uniover_agent.adapters.update_status import FileUpdateStatus, record_result
from uniover_agent.config import Settings
from uniover_agent.core import PcUseTracker

from .test_pc_direct_composition import build
from .test_self_update_staged import NEW, NEXT, OLD, Pc
from .test_update_when_idle import NOW

AGENT_FILE = "apps/agent/src/uniover_agent/main.py"
REAL_DIGEST = module.install_files_digest
ICON = "apps/web/public/icons/icon-192.png"
BASE = {AGENT_FILE: "1" * 40, ICON: "2" * 40, "apps/api/Program.cs": "3" * 40}


class GitHub:
    """The recursive tree of each commit, as the GitHub API answers it."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.trees: dict[str, dict[str, Any]] = {}
        self.asked: list[str] = []
        monkeypatch.setattr(module, "install_files_digest", REAL_DIGEST)
        monkeypatch.setattr(httpx, "get", self.get)

    def commit(self, sha: str, files: dict[str, str], *, truncated: bool = False) -> None:
        entries = [
            {"path": path, "type": "blob", "mode": "100644", "sha": blob}
            for path, blob in files.items()
        ]
        self.trees[sha] = {"tree": entries, "truncated": truncated}

    def get(self, url: str, **_: Any) -> httpx.Response:
        sha = url.split("/trees/")[1].split("?", maxsplit=1)[0]
        self.asked.append(sha)
        request = httpx.Request("GET", url)
        if sha not in self.trees:
            return httpx.Response(404, request=request)
        return httpx.Response(200, json=self.trees[sha], request=request)


@pytest.fixture
def github(monkeypatch: pytest.MonkeyPatch) -> GitHub:
    hub = GitHub(monkeypatch)
    hub.commit(OLD, BASE)
    return hub


@pytest.fixture
def pc(tmp_path: Path) -> Pc:
    return Pc(tmp_path / "UniOver")


def shown(pc: Pc, result: UpdateResult) -> tuple[str, str | None, str | None]:
    path = pc.base / "runtime" / "update-status.json"
    record_result(path, result, datetime.fromtimestamp(NOW, UTC))
    status = FileUpdateStatus(path, pc.source).read()
    return status.outcome, status.installed_sha, status.latest_sha


def test_a_commit_without_agent_changes_is_current_with_no_download(pc: Pc, github: GitHub) -> None:
    github.commit(NEW, BASE | {"apps/api/Program.cs": "4" * 40})

    result = pc.prepare(NEW)

    assert (result.outcome, result.latest, pc.downloads) == ("up_to_date", NEW, [])
    assert pointer.read_prepared(pc.base) is None
    # The supervisor restarts when this file changes: it keeps naming the installed package.
    assert read_version(pc.source) == OLD
    assert shown(pc, result) == ("up_to_date", NEW, NEW)


def test_the_next_commits_compare_with_the_installed_files_in_one_request(
    pc: Pc, github: GitHub
) -> None:
    github.commit(NEW, BASE)
    github.commit(NEXT, BASE)
    pc.prepare(NEW)
    github.asked.clear()

    assert pc.prepare(NEW).outcome == "up_to_date"
    assert github.asked == []
    assert pc.prepare(NEXT).outcome == "up_to_date"
    assert github.asked == [NEXT]

    github.commit("d" * 40, BASE | {AGENT_FILE: "5" * 40})
    assert pc.prepare("d" * 40).outcome == "prepared"


@pytest.mark.parametrize("path", [AGENT_FILE, ICON, "apps/agent/uv.lock"])
def test_a_change_in_any_installed_file_is_a_new_version(pc: Pc, github: GitHub, path: str) -> None:
    github.commit(NEW, BASE | {path: "9" * 40})
    assert pc.prepare(NEW).outcome == "prepared"
    assert pc.downloads == [NEW]


def test_a_removed_file_is_a_new_version(pc: Pc, github: GitHub) -> None:
    github.commit(OLD, BASE | {"apps/agent/old.py": "8" * 40})
    github.commit(NEW, BASE)
    assert pc.prepare(NEW).outcome == "prepared"


@pytest.mark.parametrize("doubt", ["installed", "new", "truncated", "no_icon"])
def test_without_a_sure_comparison_the_update_goes_on(pc: Pc, github: GitHub, doubt: str) -> None:
    github.commit(NEW, BASE)
    if doubt == "installed":
        del github.trees[OLD]
    elif doubt == "new":
        del github.trees[NEW]
    elif doubt == "truncated":
        github.commit(NEW, BASE, truncated=True)
    else:
        files = {AGENT_FILE: BASE[AGENT_FILE]}
        github.commit(OLD, files)
        github.commit(NEW, files)
    assert pc.prepare(NEW).outcome == "prepared"


def test_a_record_that_cannot_be_written_does_not_count(
    pc: Pc, github: GitHub, monkeypatch: pytest.MonkeyPatch
) -> None:
    def full(*_: Any, **__: Any) -> None:
        raise OSError("disk full")

    github.commit(NEW, BASE)
    monkeypatch.setattr(module, "write_same_files", full)
    assert pc.prepare(NEW).outcome == "prepared"


def test_a_prepared_version_is_dropped_when_the_branch_returns_to_the_installed_files(
    pc: Pc, github: GitHub
) -> None:
    github.commit(NEW, BASE | {AGENT_FILE: "5" * 40})
    github.commit(NEXT, BASE)
    assert pc.prepare(NEW).outcome == "prepared"

    assert pc.prepare(NEXT).outcome == "up_to_date"
    assert pointer.read_prepared(pc.base) is None


def test_the_branch_back_at_the_installed_commit_still_reads_as_current(
    pc: Pc, github: GitHub
) -> None:
    github.commit(NEW, BASE)
    pc.prepare(NEW)
    assert shown(pc, pc.prepare(OLD)) == ("up_to_date", OLD, OLD)


@pytest.mark.parametrize(
    "text",
    [
        "{",
        "[]",
        json.dumps({"installed": NEXT, "current": NEW, "files": "x"}),
        json.dumps({"installed": OLD, "current": "other", "files": "x"}),
    ],
)
def test_a_record_of_another_version_or_a_broken_one_is_ignored(pc: Pc, text: str) -> None:
    (pc.source / ".same-files.json").write_text(text, encoding="utf-8")
    status = FileUpdateStatus(pc.base / "runtime" / "update-status.json", pc.source).read()
    assert status.installed_sha == OLD


def block(pc: Pc, *commits: str) -> None:
    path = pc.base / "runtime" / module.BLOCKED_VERSIONS_FILE
    path.write_text("".join(f"{sha}\n" for sha in commits), encoding="ascii")


BROKEN = BASE | {AGENT_FILE: "5" * 40}


def test_a_commit_with_the_files_of_a_blocked_one_is_refused(pc: Pc, github: GitHub) -> None:
    github.commit(NEW, BROKEN)
    github.commit(NEXT, BROKEN | {"apps/api/Program.cs": "4" * 40})
    block(pc, NEW)

    result = pc.prepare(NEXT)

    assert (result.outcome, result.latest, result.blocked) == ("blocked", NEXT, NEXT)
    assert result == pc.prepare(NEW)
    assert pc.downloads == []
    assert pointer.read_prepared(pc.base) is None


@pytest.mark.parametrize("path", [AGENT_FILE, ICON, "apps/agent/uv.lock"])
def test_a_commit_that_changes_a_file_of_the_blocked_one_gets_in(
    pc: Pc, github: GitHub, path: str
) -> None:
    github.commit(NEW, BROKEN)
    github.commit(NEXT, BROKEN | {path: "6" * 40})
    block(pc, NEW)
    assert pc.prepare(NEXT).outcome == "prepared"
    assert pc.downloads == [NEXT]


def test_the_files_of_a_blocked_commit_are_read_once(pc: Pc, github: GitHub) -> None:
    later = "d" * 40
    for sha in (NEW, NEXT, later):
        github.commit(sha, BROKEN)
    block(pc, NEW)
    assert pc.prepare(NEXT).outcome == "blocked"
    assert github.asked == [OLD, NEXT, NEW]
    github.asked.clear()

    assert pc.prepare(later).outcome == "blocked"
    assert NEW not in github.asked
    # The list the supervisor reads and writes stays as it left it.
    listed = pc.base / "runtime" / module.BLOCKED_VERSIONS_FILE
    assert listed.read_text(encoding="ascii").split() == [NEW]


def test_an_older_blocked_commit_counts_too(pc: Pc, github: GitHub) -> None:
    github.commit(NEW, BROKEN)
    github.commit(NEXT, BROKEN)
    # The newest one is unknown to GitHub: it does not hide the others.
    block(pc, NEW, "e" * 40)
    assert pc.prepare(NEXT).outcome == "blocked"


@pytest.mark.parametrize("doubt", ["blocked", "new", "truncated"])
def test_without_a_sure_comparison_with_the_blocked_one_the_update_goes_on(
    pc: Pc, github: GitHub, doubt: str
) -> None:
    github.commit(NEW, BROKEN, truncated=doubt == "truncated")
    github.commit(NEXT, BROKEN)
    block(pc, NEW)
    if doubt != "truncated":
        del github.trees[NEW if doubt == "blocked" else NEXT]
    assert pc.prepare(NEXT).outcome == "prepared"


@pytest.mark.parametrize("text", ["{", "[]", json.dumps({NEW: "x"}), json.dumps({NEW: 1})])
def test_a_broken_record_of_blocked_files_is_read_again(pc: Pc, github: GitHub, text: str) -> None:
    fix = "d" * 40
    github.commit(NEW, BROKEN)
    github.commit(NEXT, BROKEN)
    github.commit(fix, BROKEN | {AGENT_FILE: "6" * 40})
    block(pc, NEW)
    record = pc.base / "runtime" / ".blocked-files.json"
    record.write_text(text, encoding="utf-8")
    assert pc.prepare(fix).outcome == "prepared"
    record.write_text(text, encoding="utf-8")
    assert pc.prepare(NEXT).outcome == "blocked"


def test_the_refusal_does_not_depend_on_writing_the_record(
    pc: Pc, github: GitHub, monkeypatch: pytest.MonkeyPatch
) -> None:
    def full(*_: Any, **__: Any) -> None:
        raise OSError("disk full")

    github.commit(NEW, BROKEN)
    github.commit(NEXT, BROKEN)
    block(pc, NEW)
    monkeypatch.setattr(pointer, "replace_text", full)
    assert pc.prepare(NEXT).outcome == "blocked"


def test_a_prepared_version_is_dropped_when_an_equal_one_gets_blocked(
    pc: Pc, github: GitHub
) -> None:
    github.commit(NEW, BROKEN)
    github.commit(NEXT, BROKEN)
    assert pc.prepare(NEXT).outcome == "prepared"
    block(pc, NEW)

    assert pc.prepare(NEXT).outcome == "blocked"
    assert pointer.read_prepared(pc.base) is None


def test_the_installed_files_stay_current_even_if_an_equal_commit_is_blocked(
    pc: Pc, github: GitHub
) -> None:
    github.commit(NEW, BASE)
    github.commit(NEXT, BASE)
    block(pc, NEW)
    assert pc.prepare(NEXT).outcome == "up_to_date"


def test_a_commit_gets_in_when_the_block_is_lifted(pc: Pc, github: GitHub) -> None:
    github.commit(NEW, BROKEN)
    github.commit(NEXT, BROKEN)
    block(pc, NEW)
    assert pc.prepare(NEXT).outcome == "blocked"
    block(pc)
    assert pc.prepare(NEXT).outcome == "prepared"


def test_both_comparisons_share_one_deadline(
    pc: Pc, github: GitHub, monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = [0.0]

    def slow(url: str, **kwargs: Any) -> httpx.Response:
        clock[0] += module.SAME_FILES_BUDGET_SECONDS * 0.75
        return github.get(url, **kwargs)

    github.commit(NEW, BROKEN)
    github.commit(NEXT, BROKEN)
    block(pc, NEW)
    monkeypatch.setattr(httpx, "get", slow)
    monkeypatch.setattr(time, "monotonic", lambda: clock[0])
    assert pc.prepare(NEXT).outcome == "prepared"
    assert github.asked == [OLD, NEXT]


def test_an_open_direct_session_counts_as_use_until_it_closes() -> None:
    now = [100.0]
    is_open = [True]
    use = PcUseTracker(lambda: now[0])
    use.watch_session(lambda: is_open[0])

    now[0] = 500.0
    assert use.seconds_since_use() == 0.0
    is_open[0] = False
    now[0] = 530.0
    assert use.seconds_since_use() == 30.0


def test_the_agent_watches_the_direct_session(monkeypatch: pytest.MonkeyPatch) -> None:
    setup = build(Settings())
    assert setup is not None and setup.direct is not None
    assert setup.use.seconds_since_use() is None

    monkeypatch.setattr(type(setup.direct), "authenticated", property(lambda _: True))
    assert setup.use.seconds_since_use() == 0.0
