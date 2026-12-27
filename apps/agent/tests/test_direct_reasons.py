import pytest

from uniover_agent.core.pc import direct, direct_reasons


@pytest.mark.parametrize(
    ("unavailable", "timed_out", "reason"),
    [
        (False, True, "accept_timeout"),
        (True, True, "accept_timeout"),
        (True, False, "peer_unavailable"),
        (False, False, "peer_failed"),
    ],
)
def test_peer_failure_reason(unavailable: bool, timed_out: bool, reason: str) -> None:
    assert direct_reasons.peer_failure_reason(unavailable, timed_out) == reason


def test_direct_keeps_the_reason_names() -> None:
    names = [name for name in vars(direct_reasons) if name.startswith(("REASON_", "REFUSED_"))]
    assert names
    for name in names:
        assert getattr(direct, name) == getattr(direct_reasons, name)


def test_known_reasons_cover_every_close_reason() -> None:
    reasons = {v for k, v in vars(direct_reasons).items() if k.startswith("REASON_")}
    assert reasons == direct_reasons.KNOWN_REASONS
