"""Unlock gate: authorization bound to the presenting connection, and revoked by the desktop
watch even when no request arrives."""

import threading

from tests.test_unlock_gate import PROOF, Clock, FakeDesktop, _gate, _input, _session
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


def test_a_newer_authorization_moves_to_its_connection() -> None:
    clock = Clock()
    gate = _two_proof_gate(clock)
    first, second = _session(clock, gate), _session(clock, gate)
    assert gate.authorize(PROOF, first.connection)
    assert gate.authorize(OTHER_PROOF, second.connection)
    assert _input(first)[0]["error"] == ERROR_UNLOCK_REQUIRED
    assert _input(second)[0]["ok"]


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
