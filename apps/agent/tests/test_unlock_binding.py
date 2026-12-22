"""Unlock gate: authorization bound to the presenting connection, and revoked by the desktop
watch even when no request arrives."""

import threading

from tests.test_unlock_gate import PROOF, Clock, FakeDesktop, _capture, _gate, _input, _session
from tests.test_unlock_watch import FakeNotices
from uniover_agent.core.pc.secure_desktop import ERROR_UNLOCK_REQUIRED, SECURE_DESKTOPS
from uniover_agent.core.pc.unlock_gate import DesktopWatch, UnlockGate

OTHER_PROOF = b"outra-prova-valida"


def _two_proof_gate(clock: Clock) -> UnlockGate:
    gate = UnlockGate(lambda proof: 60.0 if proof in {PROOF, OTHER_PROOF} else None, clock)
    gate.arm()
    return gate


# --- bound to the connection ---------------------------------------------------------------------


def test_each_connection_has_its_own_identity() -> None:
    clock = Clock()
    gate = _gate(clock)
    assert _session(clock, gate).connection is not _session(clock, gate).connection


def test_authorization_acts_only_on_the_presenting_connection() -> None:
    clock = Clock()
    gate = _gate(clock)
    presenter, other = _session(clock, gate), _session(clock, gate)
    assert gate.authorize(PROOF, presenter.connection)
    assert _input(other)[0] == {"ok": False, "error": ERROR_UNLOCK_REQUIRED}
    assert _input(presenter)[0]["ok"]


def test_gate_is_open_only_for_the_holder() -> None:
    gate = _gate(Clock())
    holder = object()
    assert gate.authorize(PROOF, holder)
    assert gate.open(holder)
    assert not gate.open(object())


def test_two_connections_with_their_own_proofs_act_at_the_same_time() -> None:
    clock = Clock()
    gate = _two_proof_gate(clock)
    typing, watching, third = (_session(clock, gate) for _ in range(3))
    assert gate.authorize(PROOF, typing.connection)
    assert gate.authorize(OTHER_PROOF, watching.connection)
    assert _input(typing)[0]["ok"]
    assert _capture(watching)[0]["ok"]
    assert _input(typing)[0]["ok"]
    assert _input(third)[0] == {"ok": False, "error": ERROR_UNLOCK_REQUIRED}


def test_each_authorization_expires_on_its_own() -> None:
    clock = Clock()
    gate = UnlockGate({b"a": 30.0, b"b": 500.0}.get, clock)
    gate.arm()
    first, second = object(), object()
    assert gate.authorize(b"a", first)
    clock.now = 10.0
    assert gate.authorize(b"b", second)
    assert gate.open(first)
    clock.now = 30.0
    assert not gate.open(first)
    assert gate.open(second)
    clock.now = 10.0 + gate.max_seconds
    assert not gate.open(second)


def test_revoke_and_disarm_close_every_connection() -> None:
    for close in (UnlockGate.revoke, UnlockGate.disarm):
        gate = _two_proof_gate(Clock())
        first, second = object(), object()
        assert gate.authorize(PROOF, first)
        assert gate.authorize(OTHER_PROOF, second)
        assert gate.open(first)
        assert gate.open(second)
        close(gate)
        assert not gate.open(first)
        assert not gate.open(second)


def test_a_session_notice_closes_every_connection() -> None:
    gate = _two_proof_gate(Clock())
    first, second = object(), object()
    assert gate.authorize(PROOF, first)
    assert gate.authorize(OTHER_PROOF, second)
    assert gate.open(first)
    assert gate.open(second)
    _watch(gate, FakeDesktop()).changed(0x8)  # WTS_SESSION_UNLOCK
    assert not gate.open(first)
    assert not gate.open(second)


def test_a_closed_connection_loses_only_its_own_authorization() -> None:
    clock = Clock()
    gate = _two_proof_gate(clock)
    closed, kept = _session(clock, gate), _session(clock, gate)
    assert gate.authorize(PROOF, closed.connection)
    assert gate.authorize(OTHER_PROOF, kept.connection)
    closed.close()
    closed.close()  # closing twice is harmless
    assert _input(closed)[0] == {"ok": False, "error": ERROR_UNLOCK_REQUIRED}
    assert _input(kept)[0]["ok"]


def test_the_cap_refuses_one_more_connection_without_spending_its_proof() -> None:
    clock = Clock()
    checked: list[bytes] = []

    def verify(proof: bytes) -> float:
        checked.append(proof)
        return clock.now + 60.0

    gate = UnlockGate(verify, clock, max_holders=2)
    gate.arm()
    first, second, third = object(), object(), object()
    assert gate.authorize(b"a", first)
    assert gate.authorize(b"b", second)
    assert not gate.authorize(b"c", third)
    assert checked == [b"a", b"b"]
    assert not gate.open(third)
    assert gate.open(first)
    assert gate.open(second)
    assert gate.authorize(b"d", first)  # renewing takes no extra place
    gate.release(second)
    assert gate.authorize(b"c", third)


def test_an_expired_authorization_frees_its_place() -> None:
    clock = Clock()
    gate = UnlockGate(lambda _proof: clock.now + 60.0, clock, max_holders=1)
    gate.arm()
    first, second = object(), object()
    assert gate.authorize(b"a", first)
    assert not gate.authorize(b"b", second)
    clock.now = 60.0
    assert gate.authorize(b"b", second)
    assert not gate.open(first)


def test_the_cap_holds_when_a_place_is_taken_during_verify() -> None:
    clock = Clock()
    first, second = object(), object()

    def verify(proof: bytes) -> float:
        if proof == b"slow":
            assert gate.authorize(b"fast", first)
        return 60.0

    gate = UnlockGate(verify, clock, max_holders=1)
    gate.arm()
    assert not gate.authorize(b"slow", second)
    assert gate.open(first)
    assert not gate.open(second)


def test_refused_proof_keeps_the_current_holder() -> None:
    clock = Clock()
    gate = _gate(clock)
    holder, intruder = object(), object()
    assert gate.authorize(PROOF, holder)
    assert not gate.authorize(b"forjada", intruder)
    assert not gate.authorize(PROOF, intruder)  # replay from another connection
    assert gate.open(holder)
    assert not gate.open(intruder)


def test_revoke_releases_the_holder() -> None:
    gate = _gate(Clock())
    holder = object()
    gate.authorize(PROOF, holder)
    gate.revoke()
    assert not gate.open(holder)


def test_a_broken_clock_refuses_a_proof_and_keeps_the_other_connections() -> None:
    clock = Clock()
    gate = _two_proof_gate(clock)
    first, second = object(), object()
    assert gate.authorize(PROOF, first)
    clock.now = float("nan")
    assert not gate.authorize(OTHER_PROOF, second)
    clock.now = 1.0
    assert gate.open(first)
    assert not gate.open(second)


# --- the desktop watch ---------------------------------------------------------------------------


def _watch(gate: UnlockGate, desktop: FakeDesktop) -> DesktopWatch:
    return DesktopWatch(gate, desktop.current, SECURE_DESKTOPS, FakeNotices())


def test_unlock_and_relock_without_requests_ends_the_authorization() -> None:
    clock = Clock()
    gate = _gate(clock)
    desktop = FakeDesktop()
    session = _session(clock, gate, desktop)
    watch = _watch(gate, desktop)
    assert gate.authorize(PROOF, session.connection)
    desktop.name = "Default"
    watch.poll()  # unlocked: no request arrives
    clock.now = 5.0
    desktop.name = "Winlogon"
    watch.poll()
    assert _input(session)[0] == {"ok": False, "error": ERROR_UNLOCK_REQUIRED}


def test_watch_keeps_the_authorization_on_a_secure_desktop() -> None:
    gate = _gate(Clock())
    holder = object()
    gate.authorize(PROOF, holder)
    watch = _watch(gate, FakeDesktop("WINLOGON"))
    watch.poll()
    assert gate.open(holder)


def test_watch_revokes_on_any_desktop_outside_the_secure_list() -> None:
    for name in ("Default", "outro", "", None):
        gate = _gate(Clock())
        holder = object()
        gate.authorize(PROOF, holder)
        _watch(gate, FakeDesktop(name)).poll()
        assert not gate.open(holder), name


def test_watch_revokes_when_the_desktop_cannot_be_read() -> None:
    def broken() -> str | None:
        raise OSError("desktop inacessível")

    gate = _gate(Clock())
    holder = object()
    gate.authorize(PROOF, holder)
    DesktopWatch(gate, broken, SECURE_DESKTOPS, FakeNotices()).poll()
    assert not gate.open(holder)


def test_watch_runs_until_stopped_without_requests() -> None:
    gate = _gate(Clock())
    holder = object()
    gate.authorize(PROOF, holder)
    stop = threading.Event()
    seen: list[str] = []

    def current() -> str:
        seen.append("x")
        if len(seen) == 3:
            stop.set()
            return "Default"
        return "Winlogon"

    DesktopWatch(gate, current, SECURE_DESKTOPS, FakeNotices(), seconds=0.0).run(stop)
    assert len(seen) == 3
    assert not gate.open(holder)
