"""Estado da auto-atualização: limpeza do que vai para a API."""

from datetime import timedelta
from typing import Any

from uniover_agent.core import update_body
from uniover_agent.core.update_report import (
    REASON_LIMIT,
    STALE_REASON,
    UPDATING_STALE_AFTER,
    build_status,
    format_time,
)
from uniover_agent.ports.remote_care import UpdateStatus

from .support_update_status import LATEST, NEW, NOW, OLD, STAMP, factory


def clean(raw: dict[str, Any], **kwargs: Any) -> UpdateStatus:
    return build_status(
        raw,
        installed_sha=kwargs.pop("installed_sha", OLD),
        installed_at=kwargs.pop("installed_at", STAMP),
        now=NOW,
        **kwargs,
    )


def test_a_full_state_goes_through_and_fits_the_contract() -> None:
    status = clean(
        {
            "outcome": "failed",
            "latestSha": LATEST,
            "checkedAt": "2026-10-24T13:00:00Z",
            "nextCheckAt": "2026-10-24T19:00:00+00:00",
            "reason": "não consegui baixar o pacote (ConnectError)",
            "blockedSha": NEW,
            "rolledBack": True,
        },
        previous_sha=NEW,
    )
    assert status == UpdateStatus(
        outcome="failed",
        installed_sha=OLD,
        installed_at=STAMP,
        latest_sha=LATEST,
        checked_at="2026-10-24T13:00:00.000Z",
        next_check_at="2026-10-24T19:00:00.000Z",
        reason="não consegui baixar o pacote (ConnectError)",
        blocked_sha=NEW,
        previous_sha=NEW,
        rolled_back=True,
    )
    hello = factory().hello("0.1.0", ["transport.keepalive.v1"], update=update_body(status))
    assert hello["body"]["update"]["rolledBack"] is True


def test_garbage_is_dropped_field_by_field_never_sent() -> None:
    status = clean(
        {
            "outcome": "exploded",
            "latestSha": "xyz",
            "checkedAt": "ontem",
            "nextCheckAt": 17,
            "reason": ["lista"],
            "blockedSha": "A" * 39,
            "rolledBack": "sim",
        },
        installed_sha="curto",
        installed_at="sem fuso 2026-10-24T14:00:00",
    )
    assert status == UpdateStatus()
    assert update_body(status) == {"outcome": "not_checked"}


def test_uppercase_hashes_are_normalised() -> None:
    assert clean({"outcome": "updated", "latestSha": LATEST.upper()}).latest_sha == LATEST


def test_the_reason_is_one_short_line_without_secrets() -> None:
    raw = {
        "outcome": "failed",
        "reason": "falhou\n  com Authorization: Bearer abc.def.ghi\ttoken=segredo123 " + "x" * 500,
    }
    reason = clean(raw).reason
    assert reason is not None
    assert len(reason) <= REASON_LIMIT
    assert "\n" not in reason and "\t" not in reason
    assert "segredo123" not in reason and "abc.def.ghi" not in reason


def test_an_update_that_never_finished_becomes_a_failure() -> None:
    old = format_time(NOW - UPDATING_STALE_AFTER - timedelta(minutes=1))
    status = clean({"outcome": "updating", "checkedAt": old})
    assert (status.outcome, status.reason) == ("failed", STALE_REASON)
    assert clean({"outcome": "updating"}).outcome == "failed"
    fresh = format_time(NOW - timedelta(minutes=2))
    assert clean({"outcome": "updating", "checkedAt": fresh}).outcome == "updating"
