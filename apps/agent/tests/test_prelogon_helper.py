"""What a connection to the helper on the sign-in screen reaches (ADR 0046, tests 1 and 7)."""

import hmac
import threading
import time
import weakref
from collections.abc import Callable
from types import SimpleNamespace
from typing import Any

import pytest

from tests.support_prelogon_helper import (
    KEYS,
    SCREEN,
    TYPING,
    Bench,
)
from tests.support_prelogon_helper import bench as bench  # noqa: PLC0414 - fixture
from uniover_agent.composition import secure_desktop
from uniover_agent.core.pc import secure_desktop as core
from uniover_agent.core.pc.prelogon import (
    MonitorRow,
    SignInScreen,
)
from uniover_agent.core.pc.secure_desktop import (
    RateLimiter,
    UnlockRequiredError,
    unlock_message,
)
from uniover_agent.core.pc.unlock_gate import (
    PROOF_DOMAIN,
    encode_proof,
)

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
