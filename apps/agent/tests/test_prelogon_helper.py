"""The helper on the sign-in screen (ADR 0046, required tests 1, 3, 5, 7 and 8).

The broker, the gate, the desktop threads and the service loop are the real ones; only the Win32
calls are stand-ins."""

import base64
import contextlib
import ctypes
import hmac
import json
import logging
import os
import sys
import threading
import time
import weakref
from collections.abc import Callable, Sequence
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from tests.support_helper_threads import HelperThreads
from tests.test_prelogon_rules import AUTOMATIC, DISABLED, FakeGuard, network_service
from uniover_agent.adapters import secure_desktop_windows as win
from uniover_agent.adapters.prelogon_channel import SETTINGS_FILE, _read_trusted
from uniover_agent.adapters.secure_desktop_worker import DesktopWorker
from uniover_agent.composition import secure_desktop
from uniover_agent.composition.system import EXIT_FAILURE
from uniover_agent.core.pc import secure_desktop as core
from uniover_agent.core.pc.prelogon import (
    PRELOGON_SID,
    MonitorRow,
    SessionReading,
    SessionState,
    SignInScreen,
    service_sid,
)
from uniover_agent.core.pc.secure_desktop import (
    INTEGRITY_HIGH,
    LOCAL_SERVICE_SID,
    AuditCounters,
    BrokerSession,
    CaptureRequest,
    DesktopTracker,
    InputEvent,
    PeerFacts,
    RateLimiter,
    SupervisorTimings,
    UnlockRequiredError,
    admit_peer,
    capture_message,
    encode_message,
    hello_message,
    input_message,
    read_message,
    service_refusal,
    unlock_message,
)
from uniover_agent.core.pc.unlock_gate import (
    PRELOGON_DOMAIN,
    PROOF_DOMAIN,
    Challenges,
    SignedProofs,
    UnlockGate,
    encode_proof,
    key_id,
    proof_message,
)

KEY = Ed25519PrivateKey.generate()
PINNED = base64.b64encode(KEY.public_key().public_bytes_raw()).decode()
SECRET = b"s" * 32
DEVICE, SESSION = "pc-sala", 1
USER_SID = "S-1-5-21-1-2-3-1001"
SIGN_IN_SCREEN = SessionReading(SessionState.CONNECTED, False)
SOMEONE = SessionReading(SessionState.ACTIVE, True)
KEYS = [InputEvent("keyboard", vk=0x41), InputEvent("keyboard", flags=2, vk=0x41)]
NETWORK_COMPONENT = PeerFacts(7, 0, LOCAL_SERVICE_SID, INTEGRITY_HIGH, service=True)
windows_only = pytest.mark.skipif(sys.platform != "win32", reason="Win32 only")


class Desktops:
    """The desktop API of one thread: what the input desktop is now."""

    def __init__(self, name: list[str]) -> None:
        self._name = name

    def open_input(self) -> int | None:
        return 1

    def name(self, _handle: int) -> str | None:
        return self._name[0]

    def set_thread(self, _handle: int) -> bool:
        return True

    def close(self, _handle: int) -> None: ...


class Bench:
    """One connection of the network component to the helper, over the real desktop threads."""

    def __init__(self) -> None:
        self.desktop = ["Winlogon"]
        self.alone = True
        self.typed: list[InputEvent] = []
        self.grabs = 0
        self.held: threading.Event | None = None
        self.meanwhile: Callable[[], object] = lambda: None  # while keys or a copy are prepared
        self.started = threading.Event()
        self.worker = DesktopWorker(
            DesktopTracker(Desktops(self.desktop)), self._send, self._grab, recheck=True
        )
        self.challenges = Challenges(time.monotonic)
        verify = SignedProofs(
            (KEY.public_key(),), DEVICE, SESSION, self.challenges, domain=PRELOGON_DOMAIN
        )
        self.gate = UnlockGate(verify, time.monotonic, challenges=self.challenges)
        self.gate.arm()
        self.audit = AuditCounters()
        events, captures, states = (RateLimiter(1000, 1000, time.monotonic) for _ in range(3))
        self.broker = BrokerSession(
            SECRET,
            self.worker,
            self.audit,
            events,
            captures,
            states,
            gate=self.gate,
            sign_in=SignInScreen(lambda: self.alone, lambda: [(1, 0, 0, 2, 1, True)]),
        )

    def _send(
        self,
        events: Sequence[InputEvent],
        hold: Callable[[], contextlib.AbstractContextManager[None]] = contextlib.nullcontext,
    ) -> int:
        self.meanwhile()
        with hold():
            self.typed += events
        return len(events)

    def _grab(self, _request: CaptureRequest) -> tuple[int, int, bytes]:
        self.grabs += 1
        self.started.set()
        if self.held is not None:
            assert self.held.wait(5)
        self.meanwhile()
        return 2, 1, bytes(6)

    def ask(self, message: dict[str, Any]) -> tuple[dict[str, Any], bool]:
        reply, _body, keep = self.broker.handle(message)
        return reply, keep

    def greet(self) -> None:
        assert self.ask(hello_message(SECRET))[0]["ok"]

    def prove(self, *, domain: bytes = PRELOGON_DOMAIN) -> dict[str, Any]:
        nonce = bytes.fromhex(self.ask({"op": "challenge"})[0]["nonce"])
        signature = KEY.sign(proof_message(DEVICE, SESSION, nonce, 60, domain=domain))
        return self.ask(unlock_message(encode_proof(nonce, 60, signature)))[0]


@pytest.fixture
def bench() -> Any:
    made = Bench()
    yield made
    made.worker.close()


SCREEN = capture_message((0, 0, 2, 1))
TYPING = input_message(KEYS)


# --- what a connection reaches (1, 7) ---------------------------------------------------------


def test_without_a_proof_only_the_state_answers_and_without_details(bench: Bench) -> None:
    bench.greet()
    assert bench.ask({"op": "state"})[0] == {"ok": True}
    for message in (SCREEN, TYPING):
        assert bench.ask(message)[0] == {"ok": False, "error": "unlock_required"}
    assert (bench.grabs, bench.typed) == (0, [])


def test_without_a_proof_another_desktop_is_not_named(bench: Bench) -> None:
    bench.greet()
    for name, error in (("Default", "user_desktop"), ("Private", "other_desktop")):
        bench.desktop[0] = name
        assert bench.ask({"op": "state"})[0] == {"ok": False, "error": error}


def test_the_state_read_while_the_access_ends_carries_no_details(bench: Bench) -> None:
    bench.greet()
    bench.prove()

    def monitors() -> list[MonitorRow]:
        bench.gate.revoke()
        return [(1, 0, 0, 2, 1, True)]

    bench.broker.sign_in = SignInScreen(lambda: True, monitors)
    assert bench.ask({"op": "state"})[0] == {"ok": True}


def test_with_the_proof_screen_and_typing_work(bench: Bench) -> None:
    bench.greet()
    assert bench.prove() == {"ok": True}
    assert bench.ask({"op": "state"})[0] == {
        "ok": True,
        "desktop": "winlogon",
        "monitors": [[1, 0, 0, 2, 1, True]],
        "authorized": True,
    }
    assert bench.ask(SCREEN)[0]["ok"]
    assert bench.ask(TYPING)[0] == {"ok": True, "sent": 2}
    assert (bench.grabs, bench.typed) == (1, KEYS)


def test_the_code_of_the_proof_is_compared_in_constant_time(
    bench: Bench, monkeypatch: pytest.MonkeyPatch
) -> None:
    compared: list[bytes] = []

    def compare(given: bytes, expected: bytes) -> bool:
        compared.append(given)
        return hmac.compare_digest(given, expected)

    monkeypatch.setattr(core, "hmac", SimpleNamespace(compare_digest=compare))
    bench.greet()
    early = unlock_message(encode_proof(bytes(32), 60, bytes(64)))
    assert bench.ask(early)[0] == {"ok": False, "error": "unlock_required"}  # no code yet
    assert bench.prove() == {"ok": True}
    assert len(compared) == 2  # the secret of the pipe and the code


def test_nothing_of_a_request_stays_in_memory_while_the_connection_is_idle(
    bench: Bench, monkeypatch: pytest.MonkeyPatch
) -> None:
    class Header(dict[str, Any]):
        """A header that can be followed after its use."""

    bench.greet()
    bench.prove()
    kept: list[bool] = []
    served: list[weakref.ref[Header]] = []

    def read(*_: Any, **__: Any) -> tuple[Header, bytes]:
        if served:
            kept.append(served[0]() is not None)
            raise EOFError
        header = Header(TYPING)
        served.append(weakref.ref(header))
        return header, b""

    monkeypatch.setattr(secure_desktop, "read_message", read)
    channel = SimpleNamespace(
        read_exact=None, write=lambda _data: None, close=lambda: None, cancel=lambda: None
    )
    slots = threading.BoundedSemaphore(1)
    assert slots.acquire()
    secure_desktop._serve(channel, bench.broker, threading.Lock(), slots)
    assert (bench.typed, kept) == (KEYS, [False])


def test_a_desktop_thread_forgets_the_work_it_finished(bench: Bench) -> None:
    class Work:
        def __call__(self) -> int:
            return 1

    work = Work()
    followed = weakref.ref(work)
    assert bench.worker._input.call(work) == 1
    del work
    limit = time.monotonic() + 1
    while followed() is not None and time.monotonic() < limit:
        time.sleep(0.01)
    assert followed() is None


def test_the_proof_of_the_lock_screen_opens_nothing_here(bench: Bench) -> None:
    bench.greet()
    assert bench.prove(domain=PROOF_DOMAIN) == {"ok": False, "error": "unlock_required"}
    assert bench.ask(TYPING)[0]["error"] == "unlock_required"
    assert bench.typed == []


@pytest.mark.parametrize("operation", ["files", "run", "clipboard", "launch", "", None])
def test_any_other_operation_closes_the_connection(bench: Bench, operation: str | None) -> None:
    bench.greet()
    bench.prove()
    assert bench.ask({"op": operation}) == ({"ok": False, "error": "protocol"}, False)


@pytest.mark.parametrize("name", ["Default", "Screen-saver", "Other"])
def test_no_other_desktop_is_seen_or_typed_on(bench: Bench, name: str) -> None:
    bench.greet()
    bench.prove()
    bench.desktop[0] = name
    for message in (SCREEN, TYPING):
        assert bench.ask(message)[0]["ok"] is False
    assert (bench.grabs, bench.typed) == (0, [])


# --- someone signs in (5) ---------------------------------------------------------------------


def test_after_a_sign_in_every_request_is_refused_and_the_connection_closes(bench: Bench) -> None:
    bench.greet()
    bench.prove()
    bench.alone = False
    for message in (TYPING, SCREEN, {"op": "state"}, {"op": "challenge"}):
        assert bench.ask(message) == ({"ok": False, "error": "signed_in"}, False)
    bench.alone = True  # signing out again does not bring the approval back
    assert bench.ask(TYPING)[0]["error"] == "unlock_required"
    assert (bench.grabs, bench.typed) == (0, [])


def test_a_request_already_queued_when_someone_signs_in_is_not_served(bench: Bench) -> None:
    bench.greet()
    bench.prove()
    bench.held = threading.Event()
    replies: list[dict[str, Any]] = []
    grab = threading.Thread(target=lambda: replies.append(bench.ask(SCREEN)[0]))
    grab.start()
    assert bench.started.wait(5)
    # The desktop thread is busy with the capture: this one waits in its queue.
    current = bench.worker.current
    bench.worker.current = lambda: "Winlogon"  # type: ignore[method-assign]
    typing = threading.Thread(target=lambda: replies.append(bench.ask(TYPING)[0]))
    typing.start()
    deadline = time.monotonic() + 5
    while bench.worker._input._jobs.empty() and time.monotonic() < deadline:
        time.sleep(0.001)
    assert not bench.worker._input._jobs.empty()
    bench.alone = False
    bench.held.set()
    grab.join(5)
    typing.join(5)
    bench.worker.current = current  # type: ignore[method-assign]
    assert bench.typed == []
    assert len(replies) == 2
    assert all(reply["ok"] is False for reply in replies)  # nor the image taken meanwhile


def _sign_in(bench: Bench) -> None:
    bench.alone = False


def _revoke(bench: Bench) -> None:
    bench.gate.revoke()


def _hang_up(bench: Bench) -> None:
    bench.broker.connected = lambda: False


ENDINGS = pytest.mark.parametrize("ending", [_sign_in, _revoke, _hang_up])


@ENDINGS
def test_keys_being_prepared_when_the_access_ends_are_not_typed(
    bench: Bench, ending: Callable[[Bench], None]
) -> None:
    bench.greet()
    bench.prove()
    bench.meanwhile = lambda: ending(bench)
    assert bench.ask(TYPING)[0] == {"ok": False, "error": "unlock_required"}
    assert bench.typed == []


@pytest.mark.parametrize(("sid", "again"), [(PRELOGON_SID, True), (USER_SID, False)])
def test_only_the_sign_in_helper_checks_again_before_the_keys_leave(
    helper: Callable[..., FakeWin], tmp_path: Path, sid: str, *, again: bool
) -> None:
    made: list[bool] = []

    def worker(*parts: Any, recheck: bool, **options: Any) -> DesktopWorker:
        made.append(recheck)
        return DesktopWorker(*parts, recheck=recheck, **options)

    fake = helper()
    fake.DesktopWorker = worker  # type: ignore[assignment]
    _lock(tmp_path)
    with contextlib.suppress(_HaltError):
        secure_desktop.run_helper(SESSION, sid)
    assert made == [again]


@windows_only
def test_the_native_batch_is_dropped_when_someone_signs_in_while_it_is_built(
    bench: Bench, monkeypatch: pytest.MonkeyPatch
) -> None:
    from uniover_agent.adapters import pc_windows  # noqa: PLC0415

    sent: list[int] = []
    convert = pc_windows.to_native

    def slow(raw: Any) -> Any:
        bench.meanwhile()
        return convert(raw)

    def send_input(count: int, *_: Any) -> int:
        sent.append(count)
        return count

    monkeypatch.setattr(pc_windows, "to_native", slow)
    monkeypatch.setattr(pc_windows, "_user32", SimpleNamespace(SendInput=send_input))
    monkeypatch.setattr(bench.worker, "_send", win.send_events)
    bench.greet()
    bench.prove()
    assert bench.ask(TYPING)[0] == {"ok": True, "sent": 2}
    bench.meanwhile = lambda: _sign_in(bench)
    assert bench.ask(TYPING)[0]["ok"] is False
    assert sent == [2]


@windows_only
@pytest.mark.parametrize("ending", ["revoke", "close"])
def test_an_ending_waits_for_the_batch_that_is_leaving(
    bench: Bench, monkeypatch: pytest.MonkeyPatch, ending: str
) -> None:
    from uniover_agent.adapters import pc_windows  # noqa: PLC0415

    ended = threading.Event()
    over_while_sending: list[bool] = []

    def end() -> None:
        bench.gate.revoke() if ending == "revoke" else bench.broker.close()
        ended.set()

    def send_input(count: int, *_: Any) -> int:
        threading.Thread(target=end, daemon=True).start()
        over_while_sending.append(ended.wait(0.2))
        return count

    monkeypatch.setattr(pc_windows, "_user32", SimpleNamespace(SendInput=send_input))
    monkeypatch.setattr(bench.worker, "_send", win.send_events)
    bench.greet()
    bench.prove()
    assert bench.ask(TYPING)[0]["ok"] is True
    assert ended.wait(5)
    assert bench.ask(TYPING)[0] == {"ok": False, "error": "unlock_required"}
    assert over_while_sending == [False]


@windows_only
@pytest.mark.parametrize("release_taken", [True, False])
def test_a_batch_taken_in_part_leaves_no_key_down(
    bench: Bench, monkeypatch: pytest.MonkeyPatch, release_taken: bool
) -> None:
    from uniover_agent.adapters import pc_windows  # noqa: PLC0415

    calls: list[list[tuple[int, int]]] = []
    revoked = threading.Event()
    revoked_before_the_release: list[bool] = []

    def revoke() -> None:
        bench.gate.revoke()
        revoked.set()

    def send_input(count: int, array: Any, _size: int) -> int:
        calls.append([(raw.union.ki.wVk, raw.union.ki.dwFlags) for raw in array])
        if len(calls) == 1:
            threading.Thread(target=revoke, daemon=True).start()
            return 1  # the key went down and its release was not taken
        revoked_before_the_release.append(revoked.wait(0.1))
        return count if release_taken else 0

    monkeypatch.setattr(pc_windows, "_user32", SimpleNamespace(SendInput=send_input))
    monkeypatch.setattr(pc_windows, "diagnose_refusal", lambda _error: ("unknown", ""))
    monkeypatch.setattr(bench.worker, "_send", win.send_events)
    bench.greet()
    bench.prove()
    assert bench.ask(TYPING)[0] == {"ok": True, "sent": 1}
    assert calls[0] == [(0x41, 0), (0x41, 2)]
    assert calls[1:] == [[(0x41, 2)]] * (1 if release_taken else pc_windows.LET_GO_TRIES)
    assert not any(revoked_before_the_release)
    assert revoked.wait(5)


@windows_only
def test_without_a_hold_a_batch_taken_in_part_is_only_reported(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from uniover_agent.adapters import pc_windows  # noqa: PLC0415

    calls: list[int] = []

    def send_input(count: int, *_: Any) -> int:
        calls.append(count)
        return 1

    monkeypatch.setattr(pc_windows, "_user32", SimpleNamespace(SendInput=send_input))
    monkeypatch.setattr(pc_windows, "diagnose_refusal", lambda _error: ("unknown", ""))
    assert win.send_events(KEYS) == 1  # the lock screen: who asked releases, as before
    assert calls == [2]


@ENDINGS
def test_an_image_being_copied_when_the_access_ends_does_not_leave(
    bench: Bench, ending: Callable[[Bench], None]
) -> None:
    bench.greet()
    bench.prove()
    bench.meanwhile = lambda: ending(bench)
    reply, body, _keep = bench.broker.handle(SCREEN)
    assert bench.grabs == 1
    assert (reply["ok"], body) == (False, b"")


def test_an_image_ready_to_leave_is_dropped_when_the_access_is_revoked(
    bench: Bench, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    bench.greet()
    bench.prove()
    channel = FakeWin(tmp_path)
    channel.requests = [encode_message(SCREEN)]

    def encode(reply: dict[str, Any], body: bytes = b"") -> bytes:
        if body:
            bench.gate.revoke()
        return encode_message(reply, body)

    monkeypatch.setattr(secure_desktop, "encode_message", encode)
    slots = threading.BoundedSemaphore(1)
    assert slots.acquire()
    secure_desktop._serve(channel, bench.broker, threading.Lock(), slots)
    assert bench.grabs == 1
    assert channel.replies == [{"ok": False, "error": "unlock_required"}]


@windows_only
@ENDINGS
def test_an_image_stops_between_two_writes_when_the_access_ends(
    bench: Bench,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    ending: Callable[[Bench], None],
) -> None:
    written: list[int] = []

    def write_file(_handle: int, chunk: bytes, size: int, done: Any, _overlapped: None) -> bool:
        written.append(len(chunk))
        done._obj.value = size
        ending(bench)
        return True

    closed: list[int] = []
    kernel = SimpleNamespace(WriteFile=write_file, CloseHandle=closed.append)
    monkeypatch.setattr(win, "_kernel32", kernel)
    side = 1024
    pixels = bytes(side * side * 3)
    monkeypatch.setattr(bench.worker, "_grab", lambda _request: (side, side, pixels))
    bench.greet()
    bench.prove()
    requests = FakeWin(tmp_path)
    requests.requests = [encode_message(capture_message((0, 0, side, side)))]
    channel = win.PipeChannel(7)
    monkeypatch.setattr(channel, "read_exact", requests.read_exact)
    slots = threading.BoundedSemaphore(1)
    assert slots.acquire()
    secure_desktop._serve(channel, bench.broker, threading.Lock(), slots)
    assert written == [1 << 20]
    assert closed == [7]


def test_the_state_tells_a_connection_whether_it_is_still_authorized(bench: Bench) -> None:
    bench.greet()
    assert "authorized" not in bench.ask({"op": "state"})[0]
    bench.prove()
    bench.broker.states = RateLimiter(0, 0, time.monotonic)
    for _ in range(50):  # asked before each fragment: not held by the limit of the others
        assert bench.ask({"op": "state"})[0]["authorized"] is True
    bench.desktop[0] = "Screen-saver"
    assert "authorized" not in bench.ask({"op": "state"})[0]
    bench.desktop[0] = "Winlogon"
    bench.gate.revoke()
    assert bench.ask({"op": "state"})[0] == {"ok": False, "error": "rate"}


def test_a_sign_in_during_the_state_is_told_as_a_sign_in(bench: Bench) -> None:
    bench.greet()
    bench.prove()
    readings = iter([True])  # alone when the request arrives, and no longer right after
    bench.broker.sign_in = SignInScreen(lambda: next(readings, False), list)
    assert bench.ask({"op": "state"}) == ({"ok": False, "error": "signed_in"}, False)
    assert not bench.gate.open(bench.broker.connection)


def test_confirmations_and_typing_do_not_spend_each_other_s_limit(bench: Bench) -> None:
    bench.greet()
    bench.prove()
    bench.broker.events = RateLimiter(0, len(KEYS), time.monotonic)  # exactly one batch
    bench.broker.confirms = RateLimiter(0, 5, time.monotonic)
    for _ in range(4):
        assert bench.ask({"op": "state"})[0]["authorized"] is True
    assert bench.ask(TYPING)[0]["ok"] is True
    assert bench.ask({"op": "state"})[0]["authorized"] is True
    for message in ({"op": "state"}, TYPING):  # each one still has its own
        assert bench.ask(message)[0] == {"ok": False, "error": "rate"}


@windows_only
def test_the_channel_knows_when_the_other_side_hung_up() -> None:
    import msvcrt  # noqa: PLC0415

    reader, writer = os.pipe()
    try:
        channel = win.PipeChannel(msvcrt.get_osfhandle(reader))
        assert channel.connected()
        os.close(writer)
        assert not channel.connected()
    finally:
        os.close(reader)


@windows_only
def test_the_other_side_is_never_looked_up_on_a_busy_or_closed_handle(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    looked: list[int] = []
    closed: list[int] = []
    reading, release = threading.Event(), threading.Event()

    def read_file(*_: Any) -> bool:
        reading.set()
        release.wait(5)
        return False

    def peek(handle: int, *_: Any) -> bool:
        looked.append(handle)
        return True

    kernel = SimpleNamespace(ReadFile=read_file, PeekNamedPipe=peek, CloseHandle=closed.append)
    monkeypatch.setattr(win, "_kernel32", kernel)
    channel = win.PipeChannel(7)
    assert channel.connected()

    def read() -> None:
        with contextlib.suppress(EOFError):
            channel.read_exact(1)

    reader = threading.Thread(target=read, daemon=True)
    reader.start()
    assert reading.wait(5)
    assert not channel.connected()
    release.set()
    reader.join(5)
    assert channel.connected()
    channel.close()
    channel.close()
    assert not channel.connected()
    assert (looked, closed) == ([7, 7], [7])


@pytest.mark.parametrize("message", [SCREEN, TYPING])
def test_work_left_from_a_request_that_ran_out_of_time_does_nothing(
    bench: Bench, monkeypatch: pytest.MonkeyPatch, message: dict[str, Any]
) -> None:
    late: list[Callable[[], Any]] = []

    def out_of_time(work: Callable[[], Any]) -> Any:
        late.append(work)
        raise TimeoutError

    looked: list[bool] = []

    def look() -> bool:
        looked.append(True)
        return True

    bench.greet()
    bench.prove()
    monkeypatch.setattr(bench.worker, "current", lambda: "Winlogon")
    call = bench.worker._input.call
    monkeypatch.setattr(bench.worker._input, "call", out_of_time)
    assert bench.ask(message)[0] == {"ok": False, "error": "failed"}
    bench.broker.connected = look
    with pytest.raises(UnlockRequiredError):
        call(late[0])
    assert (looked, bench.grabs, bench.typed) == ([], 0, [])
    monkeypatch.setattr(bench.worker._input, "call", call)
    assert bench.ask(message)[0]["ok"] is True  # the connection itself goes on


def test_the_helper_leaves_when_someone_signs_in_or_the_reading_fails() -> None:
    for answer in ([SOMEONE], None, OSError(5, "denied")):
        readings: list[Any] = [[SIGN_IN_SCREEN], answer]

        def read(answers: list[Any] = readings) -> list[SessionReading] | None:
            value = answers.pop(0) if len(answers) > 1 else answers[0]
            if isinstance(value, Exception):
                raise value
            return value  # type: ignore[no-any-return]

        gate = UnlockGate(lambda _proof: 1.0, lambda: 0.0)
        gate.arm()
        connection = object()
        assert gate.authorize(b"proof", connection)
        left = threading.Event()
        alone = secure_desktop._alone(SimpleNamespace(read_sessions=read))
        screen = SignInScreen(alone, list)
        secure_desktop._watch_sign_in(screen, gate, left.set, pause=0.001)
        assert left.wait(5)
        assert not gate.open(connection)


# --- who may talk to the helper (8) -----------------------------------------------------------


@pytest.mark.parametrize(
    ("facts", "reason"),
    [
        (NETWORK_COMPONENT, None),
        # The presence service runs as LocalService too, without this service's own identity.
        (PeerFacts(7, 0, LOCAL_SERVICE_SID, INTEGRITY_HIGH), "outro serviço"),
        (PeerFacts(7, 1, LOCAL_SERVICE_SID, INTEGRITY_HIGH, service=True), "outra sessão"),
        (PeerFacts(7, 0, USER_SID, INTEGRITY_HIGH, service=True), "outra conta"),
        (PeerFacts(7, 0, win.SYSTEM_SID, INTEGRITY_HIGH, service=True), "outra conta"),
        (PeerFacts(7, 0, None, None), "outra conta"),
        (PeerFacts(7, 0, LOCAL_SERVICE_SID, 0x2000, service=True), "integridade baixa"),
    ],
)
def test_only_the_network_component_is_admitted(facts: PeerFacts, reason: str | None) -> None:
    class Channel:
        closed = False

        def close(self) -> None:
            self.closed = True

        def read_exact(self, _size: int) -> bytes:
            raise AssertionError("refused before its request is read")

    channel, audit = Channel(), AuditCounters()
    answer = admit_peer(
        channel,
        facts,
        session=SESSION,
        user_sid=PRELOGON_SID,
        slots=threading.BoundedSemaphore(1),
        audit=audit,
        shared=threading.Lock(),
        refusal=service_refusal,
    )
    assert answer == reason
    assert channel.closed is (reason is not None)
    assert (audit.connections, audit.refused) == ((1, 0) if reason is None else (0, 1))


def test_the_service_identity_is_the_one_windows_derives_from_the_name() -> None:
    known = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"
    assert service_sid("TrustedInstaller") == service_sid("trustedinstaller") == known
    assert service_sid("UniOverPresence") != PRELOGON_SID


def test_the_pipe_belongs_to_the_service_identity_and_has_its_own_name() -> None:
    sddl = win.pipe_sddl(PRELOGON_SID)
    assert f";;;{PRELOGON_SID})" in sddl
    assert sddl.count("(A;") == 2  # SYSTEM and the network component
    assert LOCAL_SERVICE_SID not in sddl.replace(PRELOGON_SID, "")
    assert win.prelogon_pipe_name(3) != win.pipe_name(3)


@windows_only
def test_a_process_without_the_service_identity_is_read_as_such() -> None:
    token = win.HANDLE()
    own = win._kernel32.GetCurrentProcess()
    assert win._advapi32.OpenProcessToken(own, win._TOKEN_QUERY, ctypes.byref(token))
    try:
        assert win.token_has_group(token, "S-1-1-0")  # Everyone
        assert not win.token_has_group(token, PRELOGON_SID)
    finally:
        win._kernel32.CloseHandle(token)
    with win._security_attributes(win.pipe_sddl(PRELOGON_SID)) as attributes:
        assert attributes.lpSecurityDescriptor


@windows_only
def test_the_monitors_are_read_with_the_main_one_marked() -> None:
    rows = win.monitor_rows()
    assert [row[0] for row in rows] == list(range(1, len(rows) + 1))
    assert [row[1:3] for row in rows if row[5]] == [(0, 0)]
    assert all(width > 0 and height > 0 for _, _, _, width, height, _ in rows)


@windows_only
def test_the_time_since_boot_moves_forward() -> None:
    first = win.uptime_seconds()
    assert 0 < first <= win.uptime_seconds()


# --- the helper process -----------------------------------------------------------------------


class _HaltError(Exception):
    pass


class FakeWin:
    """What `run_helper` uses of the Windows adapter, with one client that sends `requests`."""

    HELPER_LOG = "helper.log"
    PIPE_INSTANCES = 4

    def __init__(self, folder: Path, facts: PeerFacts = NETWORK_COMPONENT) -> None:
        self.folder = folder
        self.facts = facts
        self.sessions: list[SessionReading] | None = [SIGN_IN_SCREEN]
        self.calls: list[Any] = []
        self.requests: list[bytes] = []
        self.replies: list[dict[str, Any]] = []
        self.reads = 0
        self.served = threading.Event()

    def data_dir(self) -> Path:
        return self.folder

    def own_session(self) -> int:
        return SESSION

    def drop_privileges(self) -> None:
        self.calls.append("drop")

    def read_sessions(self) -> list[SessionReading] | None:
        return self.sessions

    def uptime_seconds(self) -> float:
        return 12.5

    def monitor_rows(self) -> list[MonitorRow]:
        return [(1, 0, 0, 2, 1, True)]

    def write_secret(self, _session: int, sid: str) -> bytes:
        self.calls.append(("secret", sid))
        return SECRET

    def Win32DesktopApi(self) -> Desktops:  # noqa: N802 - mirrors the adapter class name
        return Desktops(["Winlogon"])

    DesktopWorker = staticmethod(DesktopWorker)

    def send_events(
        self, events: Sequence[InputEvent], _hold: Callable[[], Any] | None = None
    ) -> int:
        self.calls.append("typed")
        return len(events)

    def grab_rgb(self, _request: CaptureRequest) -> tuple[int, int, bytes]:
        self.calls.append("grabbed")
        return 2, 1, bytes(6)

    def create_pipe(self, _session: int, sid: str, *, first: bool) -> int:
        self.calls.append(("pipe", sid, first))
        return 1

    def accept(self, _handle: int) -> None:
        if self.served.is_set() or not self.requests:
            raise _HaltError
        self.served.set()

    def client_facts(self, _handle: int, _service: str | None = None) -> PeerFacts:
        return self.facts

    def PipeChannel(self, _handle: int) -> Any:  # noqa: N802 - mirrors the adapter class name
        return self

    def read_exact(self, size: int) -> bytes:
        self.reads += 1
        if not self.requests:
            raise EOFError
        data, self.requests[0] = self.requests[0][:size], self.requests[0][size:]
        if not self.requests[0]:
            self.requests.pop(0)
        return data

    def write(self, data: bytes, _allowed: Callable[[], bool] | None = None) -> None:
        view = [data]

        def read(size: int) -> bytes:
            piece, view[0] = view[0][:size], view[0][size:]
            return piece

        self.replies.append(read_message(read, max_body=100)[0])

    def connected(self) -> bool:
        return True

    def cancel(self) -> None: ...

    def close(self) -> None:
        self.calls.append("close")


@pytest.fixture
def helper(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Any:
    def make(**changes: Any) -> FakeWin:
        from uniover_agent import adapters  # noqa: PLC0415

        fake = FakeWin(tmp_path, **changes)
        name = "uniover_agent.adapters.secure_desktop_windows"
        monkeypatch.setitem(sys.modules, name, fake)
        monkeypatch.setattr(adapters, "secure_desktop_windows", fake, raising=False)
        monkeypatch.setattr(secure_desktop, "_logging", lambda _name: None)
        monkeypatch.setattr(secure_desktop, "_default_file_guard", FakeGuard)
        monkeypatch.setattr(secure_desktop, "_watch_unlock", lambda _w, gate, _n: gate.arm())
        monkeypatch.setattr(secure_desktop, "_leave_now", lambda: fake.calls.append("leave"))
        return fake

    return make


def _lock(folder: Path, **changes: Any) -> None:
    document = {"device": DEVICE, "keys": [PINNED], "prelogon": True} | changes
    (folder / secure_desktop.UNLOCK_FILE).write_text(json.dumps(document), encoding="utf-8")


@pytest.mark.parametrize("lock", ["missing", "off", "broken", "writable"])
def test_without_a_valid_lock_that_turns_the_mode_on_the_helper_does_not_start(
    helper: Callable[..., FakeWin], tmp_path: Path, monkeypatch: pytest.MonkeyPatch, lock: str
) -> None:
    fake = helper()
    changes: dict[str, dict[str, Any]] = {"off": {"prelogon": False}, "broken": {"keys": []}}
    if lock != "missing":
        _lock(tmp_path, **changes.get(lock, {}))
    if lock == "writable":
        refusing = FakeGuard("another account can write it")
        monkeypatch.setattr(secure_desktop, "_default_file_guard", lambda: refusing)
    assert secure_desktop.run_helper(SESSION, PRELOGON_SID) == EXIT_FAILURE
    assert [call for call in fake.calls if call != "drop"] == []


def test_the_mode_and_the_keys_come_from_the_same_reading_of_the_lock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    other = Ed25519PrivateKey.generate().public_key().public_bytes_raw()
    _lock(tmp_path)
    read = secure_desktop._read_pinned

    def replaced_after_it(*parts: Any) -> bytes:
        content = read(*parts)
        _lock(tmp_path, keys=[base64.b64encode(other).decode()], prelogon=False)
        return content

    monkeypatch.setattr(secure_desktop, "_read_pinned", replaced_after_it)
    gate = secure_desktop._prelogon_gate(tmp_path, SESSION, guard=FakeGuard())
    assert gate is not None
    assert gate.key_ids == (key_id(KEY.public_key()),)
    assert secure_desktop._prelogon_gate(tmp_path, SESSION, guard=FakeGuard()) is None


@windows_only
@pytest.mark.parametrize("name", [secure_desktop.UNLOCK_FILE, SETTINGS_FILE])
def test_the_file_being_checked_cannot_be_swapped_while_it_is_open(
    tmp_path: Path, name: str
) -> None:
    folder = tmp_path / "data"
    folder.mkdir()
    path, other = folder / name, tmp_path / "other"
    path.write_bytes(b"checked")
    other.write_bytes(b"swapped")
    refused: list[str] = []

    class Swapping:
        """Tries the swap at the check made with the file open, the second one."""

        checks = 0

        def refusal(self, _path: Path) -> str | None:
            self.checks += 1
            if self.checks == 2:
                for swap in (
                    lambda: os.replace(other, path),
                    lambda: path.rename(folder / "moved"),
                    lambda: folder.rename(tmp_path / "moved"),
                ):
                    try:
                        swap()
                    except PermissionError as exc:
                        refused.append(type(exc).__name__)
            return None

    guard = Swapping()
    content = (
        secure_desktop._read_pinned(path, guard, lambda *_: None)
        if name == secure_desktop.UNLOCK_FILE
        else _read_trusted(path, guard)
    )
    assert (content, len(refused), guard.checks) == (b"checked", 3, 2)


@pytest.mark.parametrize("sessions", [[SOMEONE], None, [SIGN_IN_SCREEN, SOMEONE]])
def test_with_someone_signed_in_or_in_doubt_the_helper_does_not_start(
    helper: Callable[..., FakeWin], tmp_path: Path, sessions: list[SessionReading] | None
) -> None:
    fake = helper()
    fake.sessions = sessions
    _lock(tmp_path)
    assert secure_desktop.run_helper(SESSION, PRELOGON_SID) == EXIT_FAILURE
    assert [call for call in fake.calls if call != "drop"] == []


@pytest.mark.parametrize("sign_in_screen", [True, False])
def test_each_helper_takes_only_the_proof_of_its_own_screen(
    tmp_path: Path, sign_in_screen: bool
) -> None:
    _lock(tmp_path)
    build = secure_desktop._prelogon_gate if sign_in_screen else secure_desktop._pinned_gate
    gate = build(tmp_path, SESSION, guard=FakeGuard())
    assert gate is not None
    gate.arm()
    accepted = {}
    for domain in (PROOF_DOMAIN, PRELOGON_DOMAIN):
        nonce = gate.challenge()
        assert nonce is not None
        signature = KEY.sign(proof_message(DEVICE, SESSION, nonce, 60, domain=domain))
        accepted[domain] = gate.authorize(encode_proof(nonce, 60, signature), object())
    assert accepted == {PROOF_DOMAIN: not sign_in_screen, PRELOGON_DOMAIN: sign_in_screen}


def test_the_helper_serves_the_network_component_and_logs_when_it_was_ready(
    helper: Callable[..., FakeWin], tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    fake = helper()
    _lock(tmp_path)
    fake.requests = [
        encode_message(message) for message in (hello_message(SECRET), {"op": "state"}, TYPING)
    ]
    with (
        caplog.at_level(logging.INFO, logger="uniover_agent"),
        contextlib.suppress(_HaltError),
    ):
        secure_desktop.run_helper(SESSION, PRELOGON_SID)
    deadline = time.monotonic() + 5
    while "close" not in fake.calls and time.monotonic() < deadline:
        time.sleep(0.005)
    assert fake.calls[0] == "drop"
    assert ("secret", PRELOGON_SID) in fake.calls
    assert ("pipe", PRELOGON_SID, True) in fake.calls
    greeting, state, typing = fake.replies
    assert greeting["ok"] and greeting["keyIds"]
    assert state == {"ok": True}
    assert typing == {"ok": False, "error": "unlock_required"}
    assert "typed" not in fake.calls
    assert any("12.5 s" in record.getMessage() for record in caplog.records)


def test_another_process_is_refused_without_reading(
    helper: Callable[..., FakeWin], tmp_path: Path
) -> None:
    fake = helper(facts=PeerFacts(9, 0, LOCAL_SERVICE_SID, INTEGRITY_HIGH))
    _lock(tmp_path)
    fake.requests = [encode_message(hello_message(SECRET))]
    with pytest.raises(_HaltError):
        secure_desktop.run_helper(SESSION, PRELOGON_SID)
    assert (fake.reads, fake.replies) == (0, [])
    assert "close" in fake.calls


# --- the service ------------------------------------------------------------------------------


class Helper:
    def __init__(self, log: list[Any], command: str) -> None:
        self.pid = 5
        self.log = log
        self.command = command
        self.running = True

    def alive(self) -> bool:
        return self.running

    def stop(self) -> None:
        self.log.append(("stop", self.command))


def _supervise(
    monkeypatch: pytest.MonkeyPatch,
    folder: Path,
    turns: Sequence[tuple[list[SessionReading] | None, str | None]],
    *,
    dies_on_sign_in: bool = False,
    starts: Sequence[int | OSError] = (AUTOMATIC,),
) -> list[Any]:
    """The service loop, one turn per entry: the sessions and the user of the console. `starts`:
    the start type of the network service in each turn; the last one stays."""
    registry = network_service(monkeypatch, starts[0])
    modes = list(starts)
    log: list[Any] = []
    stop = threading.Event()
    left = list(turns)
    now: list[Any] = [None]
    helpers: list[Helper] = []

    def console() -> int:
        if left:
            now[0] = left.pop(0)
            registry.start = modes.pop(0) if len(modes) > 1 else modes[0]
        if not left:
            stop.set()
        if dies_on_sign_in and now[0][1] is not None:
            for each in helpers:
                each.running = PRELOGON_SID not in each.command
        return SESSION

    def launch(_session: int, command: str) -> Helper:
        log.append(("launch", command))
        helpers.append(Helper(log, command))
        return helpers[-1]

    fakes: dict[str, Any] = {
        "data_dir": lambda: folder,
        "helper_python": lambda: "pythonw.exe",
        "active_console_session": console,
        "session_user_sid": lambda _session: now[0][1],
        "read_sessions": lambda: now[0][0],
        "launch_helper": launch,
        "uptime_seconds": lambda: 9.0,
    }
    for name, fake in fakes.items():
        monkeypatch.setattr(win, name, fake, raising=False)
    monkeypatch.setattr(secure_desktop, "_default_file_guard", FakeGuard)
    secure_desktop.supervise(stop, SupervisorTimings(poll_seconds=0.001))
    return [(kind, PRELOGON_SID in command) for kind, command in log]


def test_the_service_starts_the_helper_only_while_nobody_is_signed_in(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _lock(tmp_path)
    nobody, someone = ([SIGN_IN_SCREEN], None), ([SOMEONE], USER_SID)
    assert _supervise(monkeypatch, tmp_path, [nobody, nobody]) == [
        ("launch", True),
        ("stop", True),
    ]
    # Another session has someone, or the reading failed: closed, and the one running ends.
    for doubt in (([SIGN_IN_SCREEN, SOMEONE], None), (None, None)):
        assert _supervise(monkeypatch, tmp_path, [doubt]) == []
        assert _supervise(monkeypatch, tmp_path, [nobody, doubt, doubt]) == [
            ("launch", True),
            ("stop", True),
        ]
    # Signed in: the lock screen helper of that user takes the place at once, even when the other
    # one had already left by itself.
    for dies in (False, True):
        turns = [nobody, someone, someone]
        assert _supervise(monkeypatch, tmp_path, turns, dies_on_sign_in=dies) == [
            ("launch", True),
            ("stop", True),
            ("launch", False),
            ("stop", False),
        ]


def test_with_the_mode_off_no_helper_starts_at_the_sign_in_screen(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _lock(tmp_path, prelogon=False)
    assert _supervise(monkeypatch, tmp_path, [([SIGN_IN_SCREEN], None)] * 3) == []


def test_a_reinstall_that_turned_the_access_off_leaves_no_helper_at_the_sign_in_screen(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _lock(tmp_path)  # the reinstall keeps the file, with the field on
    nobody = [([SIGN_IN_SCREEN], None)] * 3
    for closed in (DISABLED, FileNotFoundError(), PermissionError(5, "denied")):
        assert _supervise(monkeypatch, tmp_path, nobody, starts=[closed]) == []
        # The one that is running ends before the loop does.
        assert _supervise(monkeypatch, tmp_path, nobody, starts=[AUTOMATIC, closed, AUTOMATIC]) == [
            ("launch", True),
            ("stop", True),
            ("launch", True),
            ("stop", True),
        ]
    assert _supervise(monkeypatch, tmp_path, nobody, starts=[AUTOMATIC]) == [
        ("launch", True),
        ("stop", True),
    ]


def test_ending_the_helper_of_a_test_leaves_no_thread_of_it(
    helper: Callable[..., FakeWin], tmp_path: Path, helper_threads: HelperThreads
) -> None:
    fake = helper()
    _lock(tmp_path)
    before = set(threading.enumerate())
    with pytest.raises(_HaltError):
        secure_desktop.run_helper(SESSION, PRELOGON_SID)
    started = set(threading.enumerate()) - before
    assert {"helper-audit", "sign-in-watch", "desktop-input"} <= {thread.name for thread in started}
    assert helper_threads.end() == []
    assert not [thread.name for thread in started if thread.is_alive()]
    assert "leave" not in fake.calls


def test_ending_the_sign_in_watch_neither_closes_the_lock_nor_leaves() -> None:
    gate = UnlockGate(lambda _proof: 1.0, lambda: 0.0)
    gate.arm()
    connection = object()
    assert gate.authorize(b"proof", connection)
    left = threading.Event()
    before = set(threading.enumerate())
    screen = SignInScreen(lambda: True, list)
    stop = secure_desktop._watch_sign_in(screen, gate, left.set, pause=60)
    (watch,) = set(threading.enumerate()) - before
    assert stop is not None
    stop.set()
    watch.join(5)
    assert not watch.is_alive()
    assert gate.open(connection)
    assert not left.is_set()
