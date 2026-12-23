"""The helper loop with a fake Win32 side: privilege drop first, pipe name never left free."""

from __future__ import annotations

import base64
import json
import logging
import re
import sys
import threading
import time
import types
from collections.abc import Sequence
from pathlib import Path
from typing import Any, cast

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from uniover_agent import adapters
from uniover_agent.composition import secure_desktop
from uniover_agent.composition.system import EXIT_FAILURE
from uniover_agent.core.pc.secure_desktop import (
    AuditCounters,
    BrokerSession,
    DesktopPort,
    ProtocolError,
    RateLimiter,
)
from uniover_agent.core.pc.unlock_gate import UnlockGate, encode_proof, proof_message


class _HaltError(Exception):
    pass


class _FakeWin(types.ModuleType):
    HELPER_LOG = "helper.log"
    PIPE_INSTANCES = 4

    def __init__(self, *, create_limit: int) -> None:
        super().__init__("fake_secure_desktop_windows")
        self.calls: list[Any] = []
        self._creates = 0
        self._accepts = 0
        self._limit = create_limit

    def own_session(self) -> int:
        return 1

    keep_failing = False

    def drop_privileges(self, keep: Sequence[str] = ()) -> None:
        self.calls.append(("drop", tuple(keep)))
        if self.keep_failing:
            raise OSError(0, "1 privilege still in the token")

    def write_secret(self, session: int, user_sid: str) -> bytes:
        self.calls.append("secret")
        return b"s" * 32

    def Win32DesktopApi(self) -> object:  # noqa: N802 - mirrors the adapter class name
        return object()

    def DesktopWorker(self, *args: object, **kwargs: object) -> object:  # noqa: N802 - mirrors the adapter class name
        self.calls.append(("worker", args, kwargs))
        return object()

    def send_events(self, _events: object) -> int:
        return 0

    def grab_rgb(self, _request: object) -> tuple[int, int, bytes]:
        return 0, 0, b""

    def create_pipe(self, session: int, user_sid: str, *, first: bool) -> int:
        if self._creates >= self._limit:
            raise _HaltError
        handle = 100 + self._creates
        self._creates += 1
        self.calls.append(("create", handle, first))
        return handle

    def accept(self, handle: int) -> None:
        self._accepts += 1
        self.calls.append(("accept", handle))
        if self._accepts == 1:
            raise OSError("broken instance")
        raise _HaltError

    def PipeChannel(self, handle: int) -> Any:  # noqa: N802 - mirrors the adapter class name
        calls = self.calls
        return types.SimpleNamespace(close=lambda: calls.append(("close", handle)))


@pytest.fixture
def fake_win(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> _FakeWin:
    fake = _FakeWin(create_limit=5)
    fake.data_dir = lambda: tmp_path  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "uniover_agent.adapters.secure_desktop_windows", fake)
    monkeypatch.setattr(adapters, "secure_desktop_windows", fake, raising=False)
    monkeypatch.setattr(secure_desktop, "_logging", lambda _name: None)
    monkeypatch.setattr(secure_desktop, "ctypes", types.SimpleNamespace())
    return fake


def test_helper_drops_its_privileges_before_secret_and_pipe(fake_win: _FakeWin) -> None:
    with pytest.raises(_HaltError):
        secure_desktop.run_helper(1, "S-1-5-21-1-2-3-1001")
    assert fake_win.calls[0] == ("drop", ())  # the adapter default: only the traverse privilege
    assert fake_win.calls[1] == "secret"
    assert fake_win.calls[3] == ("create", 100, True)


def test_helper_gives_the_capture_its_own_desktop_thread(fake_win: _FakeWin) -> None:
    # One thread for both made every input wait behind a whole frame grab on the lock screen.
    with pytest.raises(_HaltError):
        secure_desktop.run_helper(1, "S-1-5-21-1-2-3-1001")
    _name, args, kwargs = next(call for call in fake_win.calls if call[0] == "worker")
    capture = kwargs.get("capture_tracker")
    assert capture is not None
    assert capture is not args[0]


def test_helper_replaces_a_broken_instance_before_closing_it(fake_win: _FakeWin) -> None:
    with pytest.raises(_HaltError):
        secure_desktop.run_helper(1, "S-1-5-21-1-2-3-1001")
    replaced = fake_win.calls.index(("create", 101, False))
    closed = fake_win.calls.index(("close", 100))
    assert replaced < closed
    assert ("create", 101, True) not in fake_win.calls


def test_helper_exits_when_a_privilege_stays(fake_win: _FakeWin) -> None:
    fake_win.keep_failing = True
    assert secure_desktop.run_helper(1, "S-1-5-21-1-2-3-1001") == EXIT_FAILURE
    assert fake_win.calls == [("drop", ())]


def test_admitted_session_checks_the_worker_allow_list(
    fake_win: _FakeWin, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The request check and the desktop thread check must read one list, never two.
    served: list[Any] = []
    done = threading.Event()

    def serve(_channel: object, broker: Any, *_rest: object) -> None:
        served.append(broker)
        done.set()

    monkeypatch.setattr(secure_desktop, "admit_peer", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(secure_desktop, "_serve", serve)
    monkeypatch.setattr(
        fake_win, "client_facts", lambda _handle: types.SimpleNamespace(pid=7), raising=False
    )
    allowed = frozenset({"screen-saver"})
    worker = types.SimpleNamespace(secure_desktops=allowed)
    shared = threading.Lock()
    limiter = RateLimiter(1.0, 1.0, lambda: 0.0)
    secure_desktop._admit(
        fake_win,
        100,
        1,
        "S-1-5-21-1-2-3-1001",
        AuditCounters(),
        shared,
        threading.BoundedSemaphore(1),
        (b"s" * 32, worker, limiter, limiter, limiter),
    )
    assert done.wait(5)
    assert served[0].secure_desktops is allowed


def test_a_connection_that_cannot_be_served_gives_its_slot_back(
    fake_win: _FakeWin, monkeypatch: pytest.MonkeyPatch
) -> None:
    class NoThread:
        def __init__(self, **_: object) -> None: ...

        def start(self) -> None:
            raise RuntimeError("can't start new thread")

    slots = threading.BoundedSemaphore(1)

    def admit(*_: object, **__: object) -> None:
        slots.acquire()

    monkeypatch.setattr(secure_desktop, "admit_peer", admit)
    monkeypatch.setattr(
        fake_win, "client_facts", lambda _handle: types.SimpleNamespace(pid=7), raising=False
    )
    monkeypatch.setattr(threading, "Thread", NoThread)
    worker = types.SimpleNamespace(secure_desktops=frozenset({"winlogon"}))
    limiter = RateLimiter(1.0, 1.0, lambda: 0.0)
    parts = (b"s" * 32, worker, limiter, limiter, limiter)
    sid = "S-1-5-21-1-2-3-1001"
    shared = threading.Lock()
    secure_desktop._admit(fake_win, 100, 1, sid, AuditCounters(), shared, slots, parts)
    assert ("close", 100) in fake_win.calls
    assert slots.acquire(blocking=False)


def test_a_failed_close_still_gives_the_slot_back() -> None:
    def fail() -> None:
        raise OSError("close")

    def ended(_size: int) -> bytes:
        raise EOFError

    unused = RateLimiter(1, 1, lambda: 0.0)
    broker = BrokerSession(
        b"s" * 32, cast(DesktopPort, None), AuditCounters(), unused, unused, unused
    )
    slots = threading.BoundedSemaphore(1)
    slots.acquire()
    channel = types.SimpleNamespace(read_exact=ended, close=fail)
    with pytest.raises(OSError, match="close"):
        secure_desktop._serve(channel, broker, threading.Lock(), slots)
    assert slots.acquire(blocking=False)


def test_helper_logs_why_it_has_no_secret(
    fake_win: _FakeWin, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    def full(*_: object) -> bytes:
        raise OSError(112, "CreateFile(segredo)")

    monkeypatch.setattr(fake_win, "write_secret", full)
    assert secure_desktop.run_helper(1, "S-1-5-21-1-2-3-1001") == EXIT_FAILURE
    assert "segredo da conexão não gravado" in caplog.text


def test_helper_refuses_another_session(fake_win: _FakeWin) -> None:
    assert secure_desktop.run_helper(2, "S-1-5-21-1-2-3-1001") == EXIT_FAILURE
    assert fake_win.calls == []


class _Notices:
    def __init__(self) -> None:
        self.started = threading.Event()

    def start(self, changed: Any) -> bool:
        self.started.set()
        return True

    def alive(self) -> bool:
        return True

    def stop(self) -> None:
        pass


def test_helper_without_a_gate_starts_no_watch(
    fake_win: _FakeWin, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The gate has no way to receive a proof yet: the helper must keep the previous behavior.
    watched: list[Any] = []
    monkeypatch.setattr(secure_desktop, "_watch_unlock", lambda *args: watched.append(args))
    with pytest.raises(_HaltError):
        secure_desktop.run_helper(1, "S-1-5-21-1-2-3-1001")
    assert watched == []


def test_helper_with_a_gate_starts_the_watch_before_the_pipe(
    fake_win: _FakeWin, monkeypatch: pytest.MonkeyPatch
) -> None:
    gate = UnlockGate(lambda _proof: None, lambda: 0.0)

    def watch(worker: object, chosen: UnlockGate, notices: object) -> threading.Event:
        fake_win.calls.append(("watch", chosen))
        return threading.Event()

    monkeypatch.setattr(secure_desktop, "_watch_unlock", watch)
    monkeypatch.setattr(secure_desktop, "_session_notices", _Notices)
    with pytest.raises(_HaltError):
        secure_desktop.run_helper(1, "S-1-5-21-1-2-3-1001", gate=gate)
    names = [call[0] if isinstance(call, tuple) else call for call in fake_win.calls]
    assert names.index("watch") < names.index("create")
    assert ("watch", gate) in fake_win.calls


def test_helper_with_a_pinned_file_watches_and_serves_with_that_gate(
    fake_win: _FakeWin, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Even a broken file arms the gate: it must never fall back to the ungated bridge.
    (tmp_path / secure_desktop.UNLOCK_FILE).write_text("{broken", encoding="utf-8")
    watched: list[UnlockGate] = []

    def watch(worker: object, chosen: UnlockGate, notices: object) -> threading.Event:
        watched.append(chosen)
        fake_win.calls.append(("watch", chosen))
        return threading.Event()

    monkeypatch.setattr(secure_desktop, "_watch_unlock", watch)
    with pytest.raises(_HaltError):
        secure_desktop.run_helper(1, "S-1-5-21-1-2-3-1001")
    assert len(watched) == 1
    assert isinstance(watched[0], UnlockGate)
    assert watched[0].max_holders == fake_win.PIPE_INSTANCES
    names = [call[0] if isinstance(call, tuple) else call for call in fake_win.calls]
    assert names.index("watch") < names.index("create")


# The seven y values that libsodium 1.0.20 lists in `ge25519_has_small_order`
# (src/libsodium/crypto_core/ed25519/ref10/ed25519_ref10.c). It ignores the sign bit, so each one
# stands for two encodings.
SMALL_ORDER_Y = (
    "0000000000000000000000000000000000000000000000000000000000000000",  # 0, order 4
    "0100000000000000000000000000000000000000000000000000000000000000",  # 1, the identity
    "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",  # order 8
    "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",  # order 8
    "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",  # p - 1, order 2
    "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",  # p, same as 0
    "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",  # p + 1, same as 1
)
SMALL_ORDER_KEYS = [
    bytes.fromhex(y)[:31] + bytes([bytes.fromhex(y)[31] | sign])
    for y in SMALL_ORDER_Y
    for sign in (0x00, 0x80)
]
OWNER_KEY = Ed25519PrivateKey.generate()
OWNER_PUBLIC = OWNER_KEY.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)


class _TrustedFile:
    def refusal(self, path: Path) -> str | None:
        return None


def _gate_from_keys(folder: Path, *keys: bytes) -> UnlockGate:
    document = {"device": "pc", "keys": [base64.b64encode(key).decode() for key in keys]}
    (folder / secure_desktop.UNLOCK_FILE).write_text(json.dumps(document), encoding="utf-8")
    gate = secure_desktop._pinned_gate(folder, 1, monotonic=lambda: 0.0, guard=_TrustedFile())
    assert gate is not None
    gate.arm()
    return gate


def _owner_opens(gate: UnlockGate) -> bool:
    nonce = gate.challenge()
    assert nonce is not None
    signature = OWNER_KEY.sign(proof_message("pc", 1, nonce, 60))
    return gate.authorize(encode_proof(nonce, 60, signature), object())


def test_small_order_list_matches_the_curve() -> None:
    p = 2**255 - 19
    d = -121665 * pow(121666, -1, p) % p

    def add(a: tuple[int, int], b: tuple[int, int]) -> tuple[int, int]:
        (x1, y1), (x2, y2) = a, b
        t = d * x1 * x2 * y1 * y2 % p
        x = (x1 * y2 + x2 * y1) * pow(1 + t, -1, p) % p
        return x, (y1 * y2 + x1 * x2) * pow(1 - t, -1, p) % p

    y = int.from_bytes(bytes.fromhex(SMALL_ORDER_Y[2]), "little")
    square = (y * y - 1) * pow(d * y * y + 1, -1, p) % p
    x = pow(square, (p + 3) // 8, p)
    if x * x % p != square:
        x = x * pow(2, (p - 1) // 4, p) % p
    assert x * x % p == square
    points = [(0, 1)]
    while (following := add(points[-1], (x, y))) != (0, 1):
        points.append(following)
    assert len(set(points)) == 8  # the whole small-order subgroup
    # Every 255-bit y that reduces to one of the points, with either sign bit.
    encodings = {
        (value | sign << 255).to_bytes(32, "little")
        for _x, reduced in points
        for value in (reduced, reduced + p)
        if value < 2**255
        for sign in (0, 1)
    }
    assert encodings == set(SMALL_ORDER_KEYS)
    assert len(SMALL_ORDER_KEYS) == 14


@pytest.mark.parametrize("key", SMALL_ORDER_KEYS, ids=bytes.hex)
def test_a_small_order_key_never_accepts_a_proof_made_without_a_private_key(
    tmp_path: Path, key: bytes
) -> None:
    gate = _gate_from_keys(tmp_path, key)
    nonce = gate.challenge()
    assert nonce is not None
    forged = bytes([1]) + bytes(63)  # R is the identity and S is zero
    # The forgery works for about one message in eight or more: try every window.
    opened = [
        seconds
        for seconds in range(1, 121)
        if gate.authorize(encode_proof(nonce, seconds, forged), object())
    ]
    assert opened == []


@pytest.mark.parametrize("key", SMALL_ORDER_KEYS, ids=bytes.hex)
@pytest.mark.parametrize("bad_first", [True, False])
def test_one_small_order_key_among_good_ones_closes_the_gate(
    tmp_path: Path, key: bytes, bad_first: bool
) -> None:
    keys = (key, OWNER_PUBLIC) if bad_first else (OWNER_PUBLIC, key)
    assert not _owner_opens(_gate_from_keys(tmp_path, *keys))


def test_a_normal_pinned_key_still_opens_the_gate(tmp_path: Path) -> None:
    assert _owner_opens(_gate_from_keys(tmp_path, OWNER_PUBLIC))


def test_watch_reads_the_desktop_on_the_input_thread_and_arms_after_notices() -> None:
    read_on: list[int] = []

    def current() -> str:
        read_on.append(threading.get_ident())
        return "Winlogon"

    worker = types.SimpleNamespace(current=current, secure_desktops=frozenset({"winlogon"}))
    gate = UnlockGate(lambda _proof: None, lambda: 0.0)
    notices = _Notices()
    stop = secure_desktop._watch_unlock(worker, gate, lambda: notices)
    try:
        deadline = time.monotonic() + 5
        while not gate.armed and time.monotonic() < deadline:
            time.sleep(0.005)
        assert notices.started.is_set()
        assert gate.armed
        assert read_on and threading.get_ident() not in read_on
    finally:
        stop.set()
    deadline = time.monotonic() + 5
    while gate.armed and time.monotonic() < deadline:
        time.sleep(0.005)
    assert not gate.armed


def test_admitted_session_gets_the_gate(
    fake_win: _FakeWin, monkeypatch: pytest.MonkeyPatch
) -> None:
    served: list[Any] = []
    done = threading.Event()

    def serve(_channel: object, broker: Any, *_rest: object) -> None:
        served.append(broker)
        done.set()

    monkeypatch.setattr(secure_desktop, "admit_peer", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(secure_desktop, "_serve", serve)
    monkeypatch.setattr(
        fake_win, "client_facts", lambda _handle: types.SimpleNamespace(pid=7), raising=False
    )
    gate = UnlockGate(lambda _proof: None, lambda: 0.0)
    worker = types.SimpleNamespace(secure_desktops=frozenset({"winlogon"}))
    limiter = RateLimiter(1.0, 1.0, lambda: 0.0)
    secure_desktop._admit(
        fake_win,
        100,
        1,
        "S-1-5-21-1-2-3-1001",
        AuditCounters(),
        threading.Lock(),
        threading.BoundedSemaphore(1),
        (b"s" * 32, worker, limiter, limiter, limiter),
        gate=gate,
    )
    assert done.wait(5)
    assert served[0].gate is gate


class _DyingNotices(_Notices):
    """Registers, then reports itself dead: the watch must disarm and start a fresh one."""

    def __init__(self, lives: int) -> None:
        super().__init__()
        self.lives = lives
        self.stopped = threading.Event()

    def alive(self) -> bool:
        self.lives -= 1
        return self.lives > 0

    def stop(self) -> None:
        self.stopped.set()


def test_watch_restarts_with_fresh_notices_after_they_die() -> None:
    worker = types.SimpleNamespace(
        current=lambda: "Winlogon", secure_desktops=frozenset({"winlogon"})
    )
    gate = UnlockGate(lambda _proof: None, lambda: 0.0)
    made: list[_DyingNotices] = []

    def fresh() -> _DyingNotices:
        made.append(_DyingNotices(lives=1 if not made else 10_000))
        return made[-1]

    stop = secure_desktop._watch_unlock(worker, gate, fresh, pause=0.01)
    try:
        deadline = time.monotonic() + 5
        while (len(made) < 2 or not gate.armed) and time.monotonic() < deadline:
            time.sleep(0.005)
        assert made[0].stopped.is_set()
        assert len(made) == 2
        assert made[1].started.is_set()
        assert gate.armed
    finally:
        stop.set()
    deadline = time.monotonic() + 5
    while gate.armed and time.monotonic() < deadline:
        time.sleep(0.005)
    assert not gate.armed
    assert len(made) == 2


def test_watch_survives_notices_that_fail_to_build() -> None:
    worker = types.SimpleNamespace(
        current=lambda: "Winlogon", secure_desktops=frozenset({"winlogon"})
    )
    gate = UnlockGate(lambda _proof: None, lambda: 0.0)
    calls: list[int] = []
    notices = _Notices()

    def fresh() -> _Notices:
        calls.append(1)
        if len(calls) == 1:
            raise OSError("no window")
        return notices

    stop = secure_desktop._watch_unlock(worker, gate, fresh, pause=0.01)
    try:
        deadline = time.monotonic() + 5
        while not gate.armed and time.monotonic() < deadline:
            time.sleep(0.005)
        assert gate.armed
        assert len(calls) == 2
    finally:
        stop.set()


@pytest.mark.parametrize("broken", [EOFError, OSError, ProtocolError])
def test_a_closed_pipe_connection_loses_its_authorization_before_its_slot_is_free(
    broken: type[Exception],
) -> None:
    gate = UnlockGate(lambda _proof: 60.0, lambda: 0.0)
    gate.arm()
    unused = RateLimiter(1, 1, lambda: 0.0)
    broker = BrokerSession(
        b"s" * 32, cast(DesktopPort, None), AuditCounters(), unused, unused, unused, gate=gate
    )
    kept = object()
    assert gate.authorize(b"a", broker.connection)
    assert gate.authorize(b"b", kept)
    open_at_release: list[bool] = []

    def read_exact(_size: int) -> bytes:
        raise broken

    channel = types.SimpleNamespace(read_exact=read_exact, close=lambda: None)
    slots = types.SimpleNamespace(
        release=lambda: open_at_release.append(gate.open(broker.connection))
    )
    secure_desktop._serve(channel, broker, threading.Lock(), cast(Any, slots))
    assert open_at_release == [False]
    assert gate.open(kept)


def _ready_text() -> str:
    """What `install-desktop.ps1` looks for in the helper log."""
    script = Path(__file__).resolve().parents[1] / "tools" / "install-desktop.ps1"
    found = re.search(r"(?m)^\$HelperReady = '([^']+)'", script.read_text("ascii"))
    assert found
    return found[1]


def test_the_ready_line_is_written_once_the_first_pipe_exists(
    fake_win: _FakeWin, caplog: pytest.LogCaptureFixture
) -> None:
    ready = _ready_text()
    create = fake_win.create_pipe
    seen: list[bool] = []

    def watched(session: int, user_sid: str, *, first: bool) -> int:
        seen.append(ready in caplog.text)
        return create(session, user_sid, first=first)

    fake_win.create_pipe = watched  # type: ignore[method-assign]
    with caplog.at_level(logging.INFO), pytest.raises(_HaltError):
        secure_desktop.run_helper(1, "S-1-5-21-1-2-3-1001")
    assert seen[:2] == [False, True]


def test_a_refused_first_pipe_never_writes_the_ready_line(
    fake_win: _FakeWin, caplog: pytest.LogCaptureFixture
) -> None:
    def refuse(*_: object, **__: object) -> int:
        raise OSError(5, "access denied")

    fake_win.create_pipe = refuse  # type: ignore[method-assign]
    with caplog.at_level(logging.INFO):
        assert secure_desktop.run_helper(1, "S-1-5-21-1-2-3-1001") == EXIT_FAILURE
    assert _ready_text() not in caplog.text
