"""One automatic swap per `update_min_interval_seconds`, and the cases that never wait."""

import json
import logging
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
import pytest

from uniover_agent.adapters import current_pointer as pointer
from uniover_agent.adapters import self_update as module
from uniover_agent.adapters.self_update import SelfUpdateError, apply_prepared
from uniover_agent.adapters.update_basics import DRILL_ENV, UpdateResult
from uniover_agent.adapters.update_status import (
    FileUpdateStatus,
    record_result,
    record_updating,
)
from uniover_agent.core.update_report import format_time

from .support_self_update import patch_http
from .test_self_update_staged import NEW, NEXT, OLD, Pc

NOW = 1_800_000_000.0
INTERVAL = 2 * 3600.0


@pytest.fixture
def pc(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Pc:
    monkeypatch.setattr(module, "urgent_commit", lambda: None)
    return Pc(tmp_path / "UniOver")


def check(pc: Pc, latest: str, at: float, **kwargs: Any) -> UpdateResult:
    """One automatic check of the version in use, `at` seconds after the first swap."""
    pc.source = pointer.current_app(pc.base)
    return pc.prepare(latest, wall=lambda: NOW + at, **kwargs)


def swap(pc: Pc, sha: str, at: float = 0.0, **kwargs: Any) -> None:
    assert check(pc, sha, at, **kwargs).outcome == "prepared"
    assert apply_prepared(pc.source, wall=lambda: NOW + at).updated
    # The supervisor removes the mark once the new version proved itself.
    module.trial_marker(pc.source).unlink()
    pc.source = pointer.current_app(pc.base)
    assert pc.installed() == sha


def broken(_source: Path) -> None:
    raise SelfUpdateError("o auto-diagnóstico da versão nova falhou")


def test_the_first_check_after_the_installation_does_not_wait(pc: Pc) -> None:
    swap(pc, NEW)
    assert pc.downloads == [NEW]


def test_a_second_version_within_the_interval_is_not_downloaded(pc: Pc) -> None:
    swap(pc, NEW)
    for at in (0.0, 600.0, INTERVAL - 1):
        result = check(pc, NEXT, at)
        assert (result.updated, result.latest) == (False, NEXT)
        assert "espera" in result.message
    assert pc.downloads == [NEW]
    assert pointer.read_prepared(pc.base) is None


def test_after_the_interval_the_next_version_enters(pc: Pc) -> None:
    swap(pc, NEW)
    swap(pc, NEXT, INTERVAL)
    assert pc.downloads == [NEW, NEXT]


def test_the_interval_counts_from_the_swap_and_not_from_the_preparation(pc: Pc) -> None:
    check(pc, NEW, 0)
    assert apply_prepared(pc.source, wall=lambda: NOW + 3600).updated
    check(pc, NEXT, INTERVAL)
    assert pc.downloads == [NEW]
    check(pc, NEXT, INTERVAL + 3600)
    assert pc.downloads == [NEW, NEXT]


def test_a_swap_made_by_the_supervisor_counts_too(pc: Pc) -> None:
    # The handover writes the pointer itself, without `apply_prepared`.
    check(pc, NEW, 0)
    slot = pointer.read_prepared(pc.base)
    assert slot is not None
    pointer.switch_to(pc.base, slot)
    pointer.clear_prepared(pc.base)
    check(pc, NEXT, 600)
    assert pc.downloads == [NEW]


def test_the_status_says_which_version_waits_and_until_when(pc: Pc) -> None:
    swap(pc, NEW)
    path = pc.base / "runtime" / "update-status.json"
    record_result(path, check(pc, NEXT, 600), datetime.fromtimestamp(NOW, UTC))
    due = datetime.fromtimestamp(NOW + INTERVAL, UTC)
    state = json.loads(path.read_text(encoding="utf-8"))
    assert (state["outcome"], state["latestSha"]) == ("waiting", NEXT)
    assert state["waitingUntil"] == format_time(due)
    status = FileUpdateStatus(path, pc.source).read()
    assert (status.outcome, status.installed_sha, status.latest_sha) == ("waiting", NEW, NEXT)
    assert status.waiting_until == format_time(due)
    assert status.reason is not None
    assert f"{due.astimezone():%d/%m %H:%M}" in status.reason


def test_the_due_time_leaves_the_status_with_the_wait(pc: Pc) -> None:
    swap(pc, NEW)
    path = pc.base / "runtime" / "update-status.json"
    record_result(path, check(pc, NEXT, 600), datetime.fromtimestamp(NOW, UTC))
    record_updating(path, datetime.fromtimestamp(NOW, UTC))
    record_result(path, check(pc, NEW, 1200), datetime.fromtimestamp(NOW, UTC))
    state = json.loads(path.read_text(encoding="utf-8"))
    assert state["outcome"] == "up_to_date"
    assert "waitingUntil" not in state


def waiting_lines(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [line for line in caplog.messages if "intervalo entre trocas" in line]


def test_the_wait_is_logged_once_with_the_reason_and_the_due_time(
    pc: Pc, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO, logger=module.__name__)
    swap(pc, NEW)
    # Every check is a new process, and the channel may move to another commit during the wait.
    for latest, at in ((NEXT, 600.0), (NEXT, 1200.0), (OLD, 1800.0)):
        check(pc, latest, at)
    due = datetime.fromtimestamp(NOW + INTERVAL).astimezone().isoformat(timespec="minutes")
    (line,) = waiting_lines(caplog)
    assert NEXT[:12] in line
    assert due in line


def test_the_wait_after_another_swap_is_logged_again(
    pc: Pc, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO, logger=module.__name__)
    swap(pc, NEW)
    check(pc, NEXT, 600)
    swap(pc, NEXT, INTERVAL)
    check(pc, OLD, INTERVAL + 600)
    assert len(waiting_lines(caplog)) == 2


def test_a_wait_that_cannot_be_noted_is_logged_and_does_not_fail_the_check(
    pc: Pc, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO, logger=module.__name__)
    swap(pc, NEW)

    def full(path: Path, text: str, **kwargs: Any) -> None:
        raise OSError("disk full")

    monkeypatch.setattr(pointer, "replace_text", full)
    assert check(pc, NEXT, 600).outcome == "waiting"
    assert len(waiting_lines(caplog)) == 1


def test_a_person_who_asks_does_not_wait(pc: Pc) -> None:
    swap(pc, NEW)
    swap(pc, NEXT, 60, ignore_deferral=True)
    assert pc.downloads == [NEW, NEXT]


def test_after_a_failed_update_the_next_check_does_not_wait(pc: Pc) -> None:
    swap(pc, NEW)
    failed = check(pc, NEXT, 60, ignore_deferral=True, run_check=broken)
    assert failed.outcome == "failed"
    swap(pc, NEXT, 120)


def test_a_failed_lookup_does_not_release_the_wait(pc: Pc) -> None:
    def offline() -> str:
        raise SelfUpdateError("sem rede")

    swap(pc, NEW)
    assert check(pc, NEXT, 60, fetch_latest=offline).outcome == "failed"
    check(pc, NEXT, 120)
    assert pc.downloads == [NEW]


def test_after_a_return_to_the_previous_version_the_next_check_does_not_wait(pc: Pc) -> None:
    swap(pc, NEW)
    pointer.write(pc.base, pointer.Pointer(pointer.legacy_slot(pc.base), None))
    assert pc.installed() == OLD
    swap(pc, NEXT, 60)


def test_the_commit_marked_as_urgent_does_not_wait(pc: Pc, monkeypatch: pytest.MonkeyPatch) -> None:
    swap(pc, NEW)
    monkeypatch.setattr(module, "urgent_commit", lambda: OLD)
    check(pc, NEXT, 60)
    assert pc.downloads == [NEW]
    monkeypatch.setattr(module, "urgent_commit", lambda: NEXT)
    swap(pc, NEXT, 60)


def test_interval_zero_turns_the_wait_off(pc: Pc, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("UNIOVER_UPDATE_MIN_INTERVAL_SECONDS", "0")
    swap(pc, NEW)
    swap(pc, NEXT, 1)


def test_a_refused_configuration_keeps_the_default_interval(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("UNIOVER_UPDATE_MIN_INTERVAL_SECONDS", "-1")
    swap(pc, NEW)
    check(pc, NEXT, INTERVAL - 1)
    assert pc.downloads == [NEW]


def test_a_clock_that_went_back_does_not_wait(pc: Pc) -> None:
    swap(pc, NEW)
    swap(pc, NEXT, -1)


@pytest.mark.parametrize("text", ["", "x", f"{NEW}|", f"{NEW}|nan", "\udcff"])
def test_an_unreadable_record_does_not_wait(pc: Pc, text: str) -> None:
    swap(pc, NEW)
    record = pc.base / "runtime" / module.LAST_ATTEMPT_FILE
    record.write_bytes(text.encode("utf-8", "surrogateescape"))
    swap(pc, NEXT, 60)


def test_a_record_that_cannot_be_written_does_not_stop_the_update(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = pointer.replace_text

    def full(path: Path, text: str, **kwargs: Any) -> None:
        if path.name == module.LAST_ATTEMPT_FILE:
            raise OSError("disk full")
        real(path, text, **kwargs)

    monkeypatch.setattr(pointer, "replace_text", full)
    swap(pc, NEW)


@pytest.mark.parametrize(
    ("document", "expected"),
    [
        ({"production_ref": "main", "update_now": NEW}, NEW),
        ({"production_ref": "main"}, None),
        ({"production_ref": "main", "update_now": None}, None),
        ({"production_ref": "main", "update_now": "main"}, None),
        ({"production_ref": "main", "update_now": 7}, None),
        ([], None),
    ],
)
def test_the_urgent_commit_is_an_optional_key_of_the_published_channel(
    monkeypatch: pytest.MonkeyPatch, document: object, expected: str | None
) -> None:
    requests = patch_http(monkeypatch, lambda _: httpx.Response(200, json=document))
    assert module.urgent_commit() == expected
    assert [str(request.url) for request in requests] == [module.PRODUCTION_REF_URL]
    assert module.active_production_ref() == ("main" if document else module.PRODUCTION_REF)


def test_without_an_answer_there_is_no_urgent_commit(monkeypatch: pytest.MonkeyPatch) -> None:
    patch_http(monkeypatch, lambda _: httpx.Response(503))
    assert module.urgent_commit() is None


def test_the_drill_never_asks_the_internet_for_an_urgent_commit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    requests = patch_http(monkeypatch, lambda _: httpx.Response(200, json={"update_now": NEW}))
    monkeypatch.setenv(DRILL_ENV, "1")
    monkeypatch.setenv(module.DRILL_SOURCE_ENV, "http://127.0.0.1:50123")
    assert module.urgent_commit() is None
    assert requests == []


def test_the_installed_channel_file_has_no_urgent_commit() -> None:
    path = Path(__file__).parents[1] / "tools" / "update-channel.json"
    document = json.loads(path.read_text(encoding="utf-8"))
    assert document == {"production_ref": module.PRODUCTION_REF, "update_now": None}
