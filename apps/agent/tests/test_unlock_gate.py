"""Trava de confirmação do desktop seguro: as regras da trava e o broker que a consulta."""

import threading
from collections.abc import Sequence
from typing import Any

import pytest

from uniover_agent.core.pc.secure_desktop import (
    ERROR_UNLOCK_REQUIRED,
    ERROR_USER_DESKTOP,
    PROTOCOL_VERSION,
    SECRET_BYTES,
    AuditCounters,
    BrokerSession,
    CaptureRequest,
    InputEvent,
    RateLimiter,
    Ready,
    UnlockRequiredError,
    UserDesktopError,
    capture_message,
    input_message,
)
from uniover_agent.core.pc.unlock_gate import UnlockGate

SECRET = bytes(range(SECRET_BYTES))
PROOF = b"prova-valida"
HOLDER = object()  # a conexao que apresenta a prova


class Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


class FakeDesktop:
    def __init__(self, name: str | None = "Winlogon") -> None:
        self.name = name
        self.unlocked_while_sending = False
        self.sent: list[InputEvent] = []
        self.grabs: list[CaptureRequest] = []

    def current(self) -> str | None:
        return self.name

    def send(self, events: Sequence[InputEvent], *, ready: Ready = None) -> int:
        if self.unlocked_while_sending:
            raise UserDesktopError
        if ready is not None and not ready():
            raise UnlockRequiredError
        self.sent.extend(events)
        return len(events)

    def grab(self, request: CaptureRequest, *, ready: Ready = None) -> tuple[int, int, bytes]:
        if ready is not None and not ready():
            raise UnlockRequiredError
        self.grabs.append(request)
        width, height = request.right - request.left, request.bottom - request.top
        return width, height, b"\x01" * (width * height * 3)


def _gate(clock: Clock, expiry: float = 60.0) -> UnlockGate:
    gate = UnlockGate(lambda proof: expiry if proof == PROOF else None, clock)
    gate.arm()
    return gate


def _session(
    clock: Clock, gate: UnlockGate | None, desktop: FakeDesktop | None = None
) -> BrokerSession:
    session = BrokerSession(
        secret=SECRET,
        desktop=desktop or FakeDesktop(),
        audit=AuditCounters(),
        events=RateLimiter(100, 100, clock),
        captures=RateLimiter(100, 100, clock),
        states=RateLimiter(100, 100, clock),
        gate=gate,
    )
    reply, _body, keep = session.handle(
        {"op": "hello", "v": PROTOCOL_VERSION, "secret": SECRET.hex()}
    )
    assert reply["ok"] and keep
    return session


def _input(session: BrokerSession) -> tuple[dict[str, Any], bytes, bool]:
    return session.handle(input_message([InputEvent("keyboard", 0, 0, 0, 0, 65, 0)]))


def _capture(session: BrokerSession) -> tuple[dict[str, Any], bytes, bool]:
    return session.handle(capture_message((0, 0, 2, 2)))


# --- a trava -------------------------------------------------------------------------------------


def test_gate_starts_closed() -> None:
    assert not _gate(Clock()).open(HOLDER)


def test_valid_proof_opens_until_expiry() -> None:
    clock = Clock()
    gate = _gate(clock, expiry=10.0)
    assert gate.authorize(PROOF, HOLDER)
    assert gate.open(HOLDER)
    clock.now = 9.5
    assert gate.open(HOLDER)
    clock.now = 10.0
    assert not gate.open(HOLDER)


def test_invalid_proof_keeps_gate_closed() -> None:
    gate = _gate(Clock())
    assert not gate.authorize(b"outra-prova", HOLDER)
    assert not gate.open(HOLDER)


def test_expired_proof_is_refused() -> None:
    clock = Clock()
    clock.now = 30.0
    gate = _gate(clock, expiry=10.0)
    assert not gate.authorize(PROOF, HOLDER)
    assert not gate.open(HOLDER)


def test_revoke_closes_early() -> None:
    gate = _gate(Clock())
    gate.authorize(PROOF, HOLDER)
    gate.revoke()
    assert not gate.open(HOLDER)


def test_a_revocation_waits_for_what_is_running_under_the_gate() -> None:
    gate = _gate(Clock())
    assert gate.authorize(PROOF, HOLDER)
    revoked = threading.Event()

    def revoke() -> None:
        gate.revoke()
        revoked.set()

    with gate.held(HOLDER) as allowed:
        assert allowed
        threading.Thread(target=revoke, daemon=True).start()
        assert not revoked.wait(0.1)
    assert revoked.wait(5)
    with gate.held(HOLDER) as allowed:
        assert not allowed


# --- o broker ------------------------------------------------------------------------------------


def test_closed_gate_refuses_input_and_capture() -> None:
    clock = Clock()
    desktop = FakeDesktop()
    session = _session(clock, _gate(clock), desktop)
    reply, _body, keep = _input(session)
    assert reply == {"ok": False, "error": ERROR_UNLOCK_REQUIRED}
    assert keep
    reply, _body, keep = _capture(session)
    assert reply == {"ok": False, "error": ERROR_UNLOCK_REQUIRED}
    assert keep
    assert desktop.sent == []
    assert desktop.grabs == []
    assert session.audit.rejected[ERROR_UNLOCK_REQUIRED] == 2


def test_closed_gate_still_answers_state() -> None:
    clock = Clock()
    session = _session(clock, _gate(clock))
    reply, _body, keep = session.handle({"op": "state"})
    assert reply == {"ok": True, "desktop": "winlogon"}
    assert keep


def test_open_gate_lets_input_and_capture_through() -> None:
    clock = Clock()
    gate = _gate(clock)
    desktop = FakeDesktop()
    session = _session(clock, gate, desktop)
    assert gate.authorize(PROOF, session.connection)
    reply, _body, _keep = _input(session)
    assert reply == {"ok": True, "sent": 1}
    assert len(desktop.sent) == 1
    reply, body, _keep = _capture(session)
    assert reply == {"ok": True, "w": 2, "h": 2}
    assert len(body) == 12


def test_gate_closes_again_after_expiry() -> None:
    clock = Clock()
    gate = _gate(clock, expiry=10.0)
    session = _session(clock, gate)
    gate.authorize(PROOF, session.connection)
    clock.now = 10.0
    reply, _body, _keep = _input(session)
    assert reply["error"] == ERROR_UNLOCK_REQUIRED


def test_user_desktop_refusal_comes_before_the_gate() -> None:
    clock = Clock()
    session = _session(clock, _gate(clock), FakeDesktop("Default"))
    reply, _body, _keep = _input(session)
    assert reply["error"] == ERROR_USER_DESKTOP


def test_without_gate_the_bridge_behaves_as_before() -> None:
    clock = Clock()
    desktop = FakeDesktop()
    session = _session(clock, None, desktop)
    reply, _body, _keep = _input(session)
    assert reply == {"ok": True, "sent": 1}
    assert len(desktop.sent) == 1


def test_gate_caps_the_window_from_verify() -> None:
    clock = Clock()
    gate = UnlockGate(lambda _proof: 1e9, clock, max_seconds=30.0)
    gate.arm()
    assert gate.authorize(PROOF, HOLDER)
    clock.now = 29.0
    assert gate.open(HOLDER)
    clock.now = 30.0
    assert not gate.open(HOLDER)


def test_broken_gate_fails_closed() -> None:
    clock = Clock()
    gate = _gate(clock)
    desktop = FakeDesktop()
    session = _session(clock, gate, desktop)
    gate.authorize(PROOF, session.connection)

    def broken() -> float:
        raise RuntimeError

    gate.monotonic = broken
    reply, _body, keep = _input(session)
    assert reply == {"ok": False, "error": ERROR_UNLOCK_REQUIRED}
    assert keep
    assert desktop.sent == []


def test_back_on_user_desktop_ends_the_authorization() -> None:
    clock = Clock()
    gate = _gate(clock)
    desktop = FakeDesktop()
    session = _session(clock, gate, desktop)
    gate.authorize(PROOF, session.connection)
    desktop.name = "Default"
    reply, _body, _keep = session.handle({"op": "state"})
    assert reply == {"ok": True, "desktop": "default"}
    desktop.name = "Winlogon"
    reply, _body, _keep = _input(session)
    assert reply["error"] == ERROR_UNLOCK_REQUIRED
    assert desktop.sent == []


def test_verify_error_keeps_gate_closed() -> None:
    def broken(_proof: bytes) -> float | None:
        raise ValueError

    gate = UnlockGate(broken, Clock())

    gate.arm()
    assert not gate.authorize(PROOF, HOLDER)
    assert not gate.open(HOLDER)


def test_broken_clock_on_authorize_does_not_open_past_the_cap() -> None:
    clock = Clock()
    gate = UnlockGate(lambda _proof: 1e9, clock, max_seconds=30.0)
    gate.arm()
    clock.now = float("nan")
    assert not gate.authorize(PROOF, HOLDER)
    clock.now = 1000.0
    assert not gate.open(HOLDER)


@pytest.mark.parametrize("now", ["-inf", "inf", "nan"])
def test_a_non_finite_clock_closes_an_open_gate(now: str) -> None:
    clock = Clock()
    gate = _gate(clock)
    assert gate.authorize(PROOF, HOLDER)
    clock.now = float(now)
    assert not gate.open(HOLDER)


def test_non_finite_expiry_is_refused() -> None:
    gate = UnlockGate(lambda _proof: float("inf"), Clock())
    gate.arm()
    assert not gate.authorize(PROOF, HOLDER)
    assert not gate.open(HOLDER)


def test_a_proof_opens_the_gate_once() -> None:
    clock = Clock()
    gate = _gate(clock)
    assert gate.authorize(PROOF, HOLDER)
    gate.revoke()
    assert not gate.authorize(PROOF, HOLDER)
    assert not gate.open(HOLDER)


def test_a_used_proof_is_forgotten_after_its_expiry() -> None:
    clock = Clock()
    expiry = {"at": 10.0}
    gate = UnlockGate(lambda _proof: expiry["at"], clock)
    gate.arm()
    assert gate.authorize(PROOF, HOLDER)
    clock.now = 10.0
    expiry["at"] = 20.0
    assert gate.authorize(PROOF, HOLDER)
    assert gate.open(HOLDER)


def test_too_many_live_proofs_fail_closed() -> None:
    gate = UnlockGate(lambda _proof: 60.0, Clock(), max_proofs=2)
    gate.arm()
    assert gate.authorize(b"a", HOLDER)
    assert gate.authorize(b"b", HOLDER)
    assert not gate.authorize(b"c", HOLDER)
    assert gate.open(HOLDER)  # a recusa nao mexe na autorizacao que ja vale


def test_revoke_while_verifying_wins() -> None:
    clock = Clock()
    gate: UnlockGate

    def verify(_proof: bytes) -> float | None:
        gate.revoke()  # o PC foi desbloqueado enquanto a prova era conferida
        return 60.0

    gate = UnlockGate(verify, clock)

    gate.arm()
    assert not gate.authorize(PROOF, HOLDER)
    assert not gate.open(HOLDER)


def test_user_desktop_seen_while_acting_ends_the_authorization() -> None:
    clock = Clock()
    gate = _gate(clock)
    desktop = FakeDesktop()
    session = _session(clock, gate, desktop)
    assert gate.authorize(PROOF, session.connection)
    desktop.unlocked_while_sending = True  # o desktop mudou entre a consulta e o envio
    reply, _body, _keep = _input(session)
    assert reply["error"] == ERROR_USER_DESKTOP
    assert not gate.open(session.connection)
