"""Secure desktop core: helper session handshake, input, state and capture."""

from uniover_agent.core.pc.secure_desktop import (
    ERROR_AUTH,
    ERROR_PROTOCOL,
    ERROR_RATE,
    ERROR_USER_DESKTOP,
    ERROR_VERSION,
    PROTOCOL_VERSION,
    SECRET_BYTES,
    InputEvent,
    capture_message,
    hello_message,
    input_message,
)

from .support_secure_desktop import SECRET, Clock, FakeDesktop, _session

# --- o ajudante -------------------------------------------------------------------------------


def test_first_message_must_be_hello() -> None:
    session = _session(FakeDesktop())
    reply, _body, keep = session.handle({"op": "state"})
    assert reply == {"ok": False, "error": ERROR_AUTH}
    assert keep is False


def test_wrong_secret_closes_connection() -> None:
    desktop = FakeDesktop()
    session = _session(desktop)
    reply, _body, keep = session.handle(hello_message(b"\x00" * SECRET_BYTES))
    assert reply["error"] == ERROR_AUTH
    assert keep is False
    assert session.authenticated is False
    assert session.audit.rejected == {ERROR_AUTH: 1}


def test_version_mismatch_reports_server_version() -> None:
    session = _session(FakeDesktop())
    message = hello_message(SECRET) | {"v": PROTOCOL_VERSION + 1}
    reply, _body, keep = session.handle(message)
    assert reply == {"ok": False, "error": ERROR_VERSION, "v": PROTOCOL_VERSION}
    assert keep is False


def test_input_on_secure_desktop_is_sent() -> None:
    desktop = FakeDesktop("Winlogon")
    session = _session(desktop)
    assert session.handle(hello_message(SECRET))[0]["ok"] is True
    events = [InputEvent("keyboard", 0, vk=0x41), InputEvent("keyboard", 2, vk=0x41)]
    reply, _body, keep = session.handle(input_message(events))
    assert reply == {"ok": True, "sent": 2}
    assert keep is True
    assert desktop.sent == events
    assert session.audit.input_events == 2
    assert session.audit.desktops == {"winlogon"}


def test_helper_never_acts_on_user_desktop() -> None:
    """Menor privilégio: no desktop do usuário, o agente dele envia sozinho; o SYSTEM não age."""
    desktop = FakeDesktop("Default")
    session = _session(desktop)
    session.handle(hello_message(SECRET))
    reply, _body, keep = session.handle(input_message([InputEvent("keyboard", 0, vk=0x41)]))
    assert reply == {"ok": False, "error": ERROR_USER_DESKTOP}
    assert keep is True
    assert desktop.sent == []
    reply, _body, _keep = session.handle(capture_message((0, 0, 10, 10)))
    assert reply["error"] == ERROR_USER_DESKTOP
    assert desktop.grabs == []


def test_state_reports_desktop_name() -> None:
    session = _session(FakeDesktop("Winlogon"))
    session.handle(hello_message(SECRET))
    assert session.handle({"op": "state"})[0] == {"ok": True, "desktop": "winlogon"}


def test_capture_returns_raw_rgb_body() -> None:
    session = _session(FakeDesktop("Winlogon"))
    session.handle(hello_message(SECRET))
    reply, body, _keep = session.handle(capture_message((-10, 0, 10, 5)))
    assert reply == {"ok": True, "w": 20, "h": 5}
    assert len(body) == 20 * 5 * 3


def test_capture_rate_limit() -> None:
    clock = Clock()
    session = _session(FakeDesktop("Winlogon"), clock)
    session.handle(hello_message(SECRET))
    replies = [session.handle(capture_message((0, 0, 2, 2)))[0] for _ in range(3)]
    assert [reply["ok"] for reply in replies] == [True, True, False]
    assert replies[2]["error"] == ERROR_RATE
    clock.now = 1.0
    assert session.handle(capture_message((0, 0, 2, 2)))[0]["ok"] is True


def test_second_hello_or_garbage_closes() -> None:
    session = _session(FakeDesktop())
    session.handle(hello_message(SECRET))
    assert session.handle(hello_message(SECRET))[2] is False
    session = _session(FakeDesktop())
    session.handle(hello_message(SECRET))
    reply, _body, keep = session.handle({"op": "input", "events": "x"})
    assert reply["error"] == ERROR_PROTOCOL
    assert keep is False


def test_send_failure_is_reported_not_raised() -> None:
    desktop = FakeDesktop("Winlogon")
    desktop.fail = True
    session = _session(desktop)
    session.handle(hello_message(SECRET))
    reply, _body, keep = session.handle(input_message([InputEvent("keyboard", 0, vk=0x41)]))
    assert reply == {"ok": False, "error": "failed"}
    assert keep is True


def test_audit_summary_has_no_key_codes() -> None:
    session = _session(FakeDesktop("Winlogon"))
    session.handle(hello_message(SECRET))
    session.handle(input_message([InputEvent("keyboard", 0, vk=0x51, scan=0x10)]))
    summary = session.audit.summary()
    assert "eventos=1" in summary
    assert "0x51" not in summary
    assert "81" not in summary
