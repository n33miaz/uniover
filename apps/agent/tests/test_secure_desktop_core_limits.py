"""Secure desktop core: rate limiter and audit counters."""

import pytest

from uniover_agent.core.pc.secure_desktop import AuditCounters, RateLimiter

from .support_secure_desktop import Clock

# --- limites e auditoria ----------------------------------------------------------------------


def test_rate_limiter_refills_up_to_burst() -> None:
    clock = Clock()
    limiter = RateLimiter(rate=2.0, burst=3.0, monotonic=clock)
    assert limiter.take(3.0)
    assert not limiter.take()
    clock.now = 0.5
    assert limiter.take()
    assert not limiter.take()
    clock.now = 100.0
    assert limiter.take(3.0)
    assert not limiter.take()


def test_audit_counters_summary_and_reset() -> None:
    audit = AuditCounters()
    assert not audit.busy()
    audit.connections = 1
    audit.input_events = 2
    audit.reject("rate")
    audit.reject("rate")
    audit.desktops.add("Winlogon")
    assert audit.busy()
    assert audit.summary() == (
        "conexões=1 recusadas=0 lotes=0 eventos=2 capturas=0 rejeitados=[rate=2] desktops=Winlogon"
    )
    audit.reset()
    assert not audit.busy()
    assert audit.summary().endswith("rejeitados=[] desktops=-")


@pytest.mark.parametrize(
    "field_name, value",
    [
        ("connections", 1),
        ("refused", 1),
        ("input_batches", 1),
        ("input_events", 1),
        ("captures", 1),
        ("rejected", {"rate": 1}),
        ("desktops", {"Winlogon"}),
    ],
)
def test_audit_busy_covers_every_field(field_name: str, value: object) -> None:
    audit = AuditCounters()
    assert not audit.busy()
    setattr(audit, field_name, value)
    assert audit.busy()


def test_rate_limiter_ignores_backward_clock_step() -> None:
    clock = Clock()
    clock.now = 10.0
    limiter = RateLimiter(rate=1.0, burst=2.0, monotonic=clock)
    assert limiter.take(1.0)
    clock.now = 5.0
    assert limiter.take(1.0)
    assert not limiter.take(1.0)


@pytest.mark.parametrize("amount", [0.0, -1.0, float("nan"), float("inf")])
def test_rate_limiter_rejects_invalid_amount(amount: float) -> None:
    limiter = RateLimiter(rate=1.0, burst=3.0, monotonic=Clock())
    assert not limiter.take(amount)
    assert limiter.take(3.0)


def test_audit_summary_sanitizes_desktop_names() -> None:
    audit = AuditCounters()
    audit.desktops.add("Winlogon\r\nforged=1,x y")
    line = audit.summary()
    assert "\n" not in line
    assert "\r" not in line
    assert "forged=1" not in line
    assert "Winlogon??forged?1?x?y" in line
