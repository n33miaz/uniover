"""Secure desktop core: allowed desktops, secret hiding and state limits."""

import pytest

from uniover_agent.core.pc.secure_desktop import (
    ERROR_FAILED,
    ERROR_NO_DESKTOP,
    ERROR_OTHER_DESKTOP,
    ERROR_RATE,
    ERROR_USER_DESKTOP,
    MAX_AUDIT_DESKTOPS,
    PROTOCOL_VERSION,
    BrokerLimits,
    InputEvent,
    RateLimiter,
    capture_message,
    hello_message,
    input_message,
    parse_request,
)

from .support_secure_desktop import SECRET, Clock, FakeDesktop, _ready, _session

# --- o ajudante: só nos desktops seguros esperados --------------------------------------------


@pytest.mark.parametrize(
    ("name", "error"),
    [
        ("", ERROR_NO_DESKTOP),
        ("Default", ERROR_USER_DESKTOP),
        ("Disconnect", ERROR_OTHER_DESKTOP),
        ("UserDesk2", ERROR_OTHER_DESKTOP),
        (" ", ERROR_OTHER_DESKTOP),
    ],
)
def test_helper_acts_only_on_allowed_secure_desktops(name: str, error: str) -> None:
    desktop = FakeDesktop(name)
    session = _ready(desktop)
    key = [InputEvent("keyboard", 0, vk=0x41)]
    assert session.handle(input_message(key)) == ({"ok": False, "error": error}, b"", True)
    assert session.handle(capture_message((0, 0, 2, 2))) == (
        {"ok": False, "error": error},
        b"",
        True,
    )
    assert desktop.sent == []
    assert desktop.grabs == []
    assert session.audit.input_batches == session.audit.captures == 0


def test_allowed_secure_desktops_are_a_parameter() -> None:
    session = _ready(FakeDesktop("WINLOGON"))
    assert session.handle(capture_message((0, 0, 2, 2)))[0]["ok"] is True
    session = _ready(FakeDesktop("Screen-saver"))
    assert session.handle(capture_message((0, 0, 2, 2)))[0]["error"] == ERROR_OTHER_DESKTOP
    session = _ready(FakeDesktop("Screen-saver"))
    session.secure_desktops = frozenset({"screen-saver"})
    assert session.handle(capture_message((0, 0, 2, 2)))[0]["ok"] is True


def test_user_desktop_refused_even_if_in_allowlist() -> None:
    """USER_DESKTOP ('default') is always refused, even if caller puts it in secure_desktops."""
    desktop = FakeDesktop("Default")
    session = _ready(desktop)
    session.secure_desktops = frozenset({"default", "winlogon"})
    key = [InputEvent("keyboard", 0, vk=0x41)]
    assert session.handle(input_message(key)) == (
        {"ok": False, "error": ERROR_USER_DESKTOP},
        b"",
        True,
    )
    assert session.handle(capture_message((0, 0, 2, 2))) == (
        {"ok": False, "error": ERROR_USER_DESKTOP},
        b"",
        True,
    )
    assert desktop.sent == []
    assert desktop.grabs == []
    assert session.audit.input_batches == session.audit.captures == 0
    assert session.audit.rejected == {ERROR_USER_DESKTOP: 2}


class StalledDesktop(FakeDesktop):
    def current(self) -> str | None:
        raise TimeoutError("desktop thread stalled at 0xDEAD")


@pytest.mark.parametrize(
    "message",
    [
        {"op": "state"},
        input_message([InputEvent("keyboard", 0, vk=0x41)]),
        capture_message((0, 0, 2, 2)),
    ],
)
def test_desktop_query_failure_is_refused_not_raised(message: dict[str, object]) -> None:
    desktop = StalledDesktop()
    session = _ready(desktop)
    assert session.handle(message) == ({"ok": False, "error": ERROR_FAILED}, b"", True)
    assert session.audit.rejected == {ERROR_FAILED: 1}
    assert desktop.sent == []
    assert desktop.grabs == []


def test_audit_keeps_a_bounded_number_of_desktop_names() -> None:
    desktop = FakeDesktop()
    session = _ready(desktop)
    for index in range(MAX_AUDIT_DESKTOPS * 2):
        desktop.name = f"desk{index}"
        session.handle({"op": "state"})
    assert len(session.audit.desktops) == MAX_AUDIT_DESKTOPS


def test_session_repr_hides_the_secret() -> None:
    text = repr(_session(FakeDesktop()))
    assert repr(SECRET) not in text
    assert SECRET.hex() not in text


def test_hello_repr_hides_the_secret() -> None:
    text = repr(parse_request(hello_message(SECRET)))
    assert repr(SECRET) not in text
    assert SECRET.hex() not in text
    assert str(PROTOCOL_VERSION) in text


class CountingDesktop(FakeDesktop):
    def __init__(self) -> None:
        super().__init__()
        self.queries = 0

    def current(self) -> str | None:
        self.queries += 1
        return super().current()


def test_state_requests_are_rate_limited_before_the_desktop_is_queried() -> None:
    clock = Clock()
    desktop = CountingDesktop()
    session = _ready(desktop)
    session.states = RateLimiter(2, 2, clock)
    assert session.handle({"op": "state"})[0]["ok"] is True
    assert session.handle({"op": "state"})[0]["ok"] is True
    queried = desktop.queries
    assert session.handle({"op": "state"}) == ({"ok": False, "error": ERROR_RATE}, b"", True)
    assert desktop.queries == queried
    assert session.audit.rejected == {ERROR_RATE: 1}
    clock.now += 0.5
    assert session.handle({"op": "state"})[0]["ok"] is True


def test_state_limit_has_a_default() -> None:
    limits = BrokerLimits()
    assert limits.states_per_second > 0
    assert limits.states_burst >= 1
