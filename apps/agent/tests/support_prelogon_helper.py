"""Shared setup of the tests of the helper on the sign-in screen.

The broker, the gate, the desktop threads and the service loop are the real ones; only the Win32
calls are stand-ins."""

import base64
import contextlib
import json
import sys
import threading
import time
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from tests.test_prelogon_rules import FakeGuard
from uniover_agent.adapters.secure_desktop_worker import DesktopWorker
from uniover_agent.composition import secure_desktop
from uniover_agent.core.pc.prelogon import (
    MonitorRow,
    SessionReading,
    SessionState,
    SignInScreen,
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
    capture_message,
    hello_message,
    input_message,
    read_message,
    unlock_message,
)
from uniover_agent.core.pc.unlock_gate import (
    PRELOGON_DOMAIN,
    Challenges,
    SignedProofs,
    UnlockGate,
    encode_proof,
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


def _sign_in(bench: Bench) -> None:
    bench.alone = False


def _revoke(bench: Bench) -> None:
    bench.gate.revoke()


def _hang_up(bench: Bench) -> None:
    bench.broker.connected = lambda: False


ENDINGS = pytest.mark.parametrize("ending", [_sign_in, _revoke, _hang_up])


class HaltError(Exception):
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
            raise HaltError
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


def write_lock(folder: Path, **changes: Any) -> None:
    document = {"device": DEVICE, "keys": [PINNED], "prelogon": True} | changes
    (folder / secure_desktop.UNLOCK_FILE).write_text(json.dumps(document), encoding="utf-8")
