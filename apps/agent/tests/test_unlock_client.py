"""The agent side of the lock screen approval on the helper pipe: codes, proofs and their states."""

import json
from collections.abc import Callable
from functools import partial
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from tests.secure_desktop_test_helpers import RAWS, LoopChannel, _refuse
from tests.test_unlock_broker import SECRET, Clock, FakeDesktop, _gate, _sign
from uniover_agent.adapters import secure_desktop_client as bridge
from uniover_agent.adapters.pc_screen_capture import (
    DesktopLockedError,
    DesktopUnlockRequiredError,
    _capture_secure,
)
from uniover_agent.adapters.pc_screen_worker import FrameRequest
from uniover_agent.adapters.pc_windows import PartialSendError
from uniover_agent.core.pc.secure_desktop import (
    AuditCounters,
    BrokerSession,
    CaptureRequest,
    InputEvent,
    RateLimiter,
    Ready,
    encode_message,
)
from uniover_agent.core.pc.unlock_gate import UnlockGate
from uniover_agent.ports.pc import CAUSE_SESSION_LOCKED, CAUSE_UNLOCK_REQUIRED

KEY = [InputEvent("keyboard", 0, vk=0x41)]
BOX = (0, 0, 4, 2)


class PixelDesktop(FakeDesktop):
    def grab(self, request: CaptureRequest, *, ready: Ready = None) -> tuple[int, int, bytes]:
        return 4, 2, b"\x01" * 24


class Channel(LoopChannel):
    """Closes like the real helper: what comes after a refused frame finds nobody."""

    def write(self, data: bytes) -> None:
        if self.closed:
            raise EOFError
        super().write(data)

    def close(self) -> None:
        super().close()
        self.session.close()


class Helper:
    """One helper with its gate; every connection of the client gets its own session."""

    def __init__(self, *, gated: bool = True, states: RateLimiter | None = None) -> None:
        self.clock = Clock()
        self.gate: UnlockGate | None = _gate(self.clock) if gated else None
        self.desktop = PixelDesktop()
        self.states = states or RateLimiter(100, 100, self.clock)
        self.channels: list[Channel] = []
        self.pauses: list[float] = []

    def open(self) -> tuple[Channel, bytes]:
        limit = RateLimiter(1e6, 1e6, self.clock)
        session = BrokerSession(
            SECRET, self.desktop, AuditCounters(), limit, limit, self.states, gate=self.gate
        )
        self.channels.append(Channel(session))
        return self.channels[-1], SECRET

    def pause(self, seconds: float) -> None:
        self.pauses.append(seconds)
        self.clock.now += seconds

    def client(self) -> bridge.BrokerClient:
        return bridge.BrokerClient(self.open, monotonic=self.clock, pause=self.pause)

    def open_codes(self) -> int:
        assert self.gate is not None and self.gate.challenges is not None
        return len(self.gate.challenges._open)


def _prove(code: str) -> str:
    return _sign(bytes.fromhex(code)).hex()


def test_each_connection_opens_only_with_the_proof_of_its_own_code() -> None:
    helper = Helper()
    agent, screen = helper.client(), helper.client()
    (typing,) = agent.unlock_codes(frames=False)
    state, frames = screen.unlock_codes(frames=True)
    assert len({typing, state, frames}) == 3

    # The proof of the agent process is worthless in the screen process, and is never sent there.
    assert screen.unlock_present([_prove(typing)]) == [False]
    assert agent.unlock_present([_prove(typing)]) == [True]
    assert agent.send(KEY) == 1
    with pytest.raises(bridge.BrokerUnlockRequiredError):
        screen.capture(BOX)
    assert screen.unlock_present([_prove(state), _prove(frames)]) == [True, True]
    assert screen.capture(BOX) is not None


def test_after_a_reconnect_the_old_code_is_dropped_and_input_needs_a_new_approval() -> None:
    helper = Helper()
    client = helper.client()
    (old,) = client.unlock_codes(frames=False)
    client.close()
    helper.clock.now += bridge.RETRY_SECONDS
    assert client.unlock_present([_prove(old)]) == [False]
    assert len(helper.channels) == 1  # a proof never opens a connection
    with pytest.raises(bridge.BrokerUnlockRequiredError):
        client.send(KEY)
    (new,) = client.unlock_codes(frames=False)
    assert new != old
    assert client.unlock_present([_prove(old), _prove(new)]) == [False, True]


def test_no_code_is_asked_for_by_normal_use() -> None:
    helper = Helper()
    client = helper.client()
    client.desktop()
    for act in (lambda: client.send(KEY), lambda: client.capture(BOX)):
        with pytest.raises(bridge.BrokerUnlockRequiredError):
            act()
    assert helper.open_codes() == 0


def test_abandoned_approvals_never_fill_the_helper_nor_repeat_a_code() -> None:
    helper = Helper()
    client = helper.client()
    seen: set[str] = set()
    for _ in range(12):
        codes = client.unlock_codes(frames=True)
        assert len(codes) == 2 and not seen & set(codes)
        seen |= set(codes)
        assert helper.open_codes() == 2
    assert client.unlock_present([_prove(code) for code in codes]) == [True, True]


def test_a_used_or_refused_code_is_not_offered_again() -> None:
    helper = Helper()
    client = helper.client()
    (used,) = client.unlock_codes(frames=False)
    assert client.unlock_present([_prove(used)]) == [True]
    (refused,) = client.unlock_codes(frames=False)
    assert refused != used
    forged = _sign(bytes.fromhex(refused), key=Ed25519PrivateKey.generate()).hex()
    assert client.unlock_present([forged]) == [False]
    assert client.unlock_codes(frames=False) != [refused]


def test_seeing_the_user_desktop_drops_the_code_the_helper_revoked() -> None:
    helper = Helper()
    client = helper.client()
    (old,) = client.unlock_codes(frames=False)
    helper.desktop.name = "Default"
    assert client.send(KEY) is None
    helper.desktop.name = "Winlogon"
    assert client.unlock_codes(frames=False) != [old]


def test_challenge_and_unlock_back_off_when_the_shared_limit_is_reached() -> None:
    clock = Clock()
    helper = Helper(states=RateLimiter(10, 0, clock))
    helper.clock = clock
    helper.states.burst = 1.0
    helper.gate = _gate(clock)
    client = helper.client()
    (code,) = client.unlock_codes(frames=False)
    assert client.unlock_present([_prove(code)]) == [True]
    assert helper.pauses == [bridge.UNLOCK_BACKOFF_SECONDS[0]] * 2


def test_a_limit_that_never_clears_gives_up_without_looping() -> None:
    helper = Helper(states=RateLimiter(0, 0, Clock()))
    client = helper.client()
    assert client.unlock_codes(frames=False) == []
    assert helper.pauses == list(bridge.UNLOCK_BACKOFF_SECONDS)


def test_a_rate_limited_state_query_waits_before_asking_again() -> None:
    helper = Helper(states=RateLimiter(0, 0, Clock()))
    client = helper.client()
    for _ in range(4):
        assert client.desktop() == bridge.UNSETTLED_DESKTOP
        helper.clock.now += 0.1
    assert helper.channels[0].session.audit.rejected == {"rate": 1}


class OldChannel:
    """The helper before the gate: `challenge` and `unlock` are not in its protocol."""

    def __init__(self, *, answers: bool) -> None:
        self.answers = answers
        self.asked: list[str] = []
        self.pending = bytearray()
        self.closed = False

    def write(self, data: bytes) -> None:
        if self.closed:
            raise EOFError
        message = json.loads(data[8:])
        self.asked.append(message["op"])
        if message["op"] in {"challenge", "unlock"}:
            self.closed = True
            if self.answers:
                self.pending += encode_message({"ok": False, "error": "protocol"})
        else:
            self.pending += encode_message({"ok": True, "v": 1, "sent": 1})

    def read_exact(self, size: int) -> bytes:
        if len(self.pending) < size:
            raise EOFError
        chunk = bytes(self.pending[:size])
        del self.pending[:size]
        return chunk

    def close(self) -> None:
        self.closed = True


@pytest.mark.parametrize("answers", [True, False])
def test_an_older_helper_gives_no_codes_and_input_keeps_working(answers: bool) -> None:
    opened: list[OldChannel] = []

    def opener() -> tuple[Any, bytes]:
        opened.append(OldChannel(answers=answers))
        return opened[-1], SECRET

    client = bridge.BrokerClient(opener, monotonic=lambda: 0.0, pause=lambda _seconds: None)
    assert client.send(KEY) == 1
    assert client.unlock_codes(frames=False) == []
    challenges = sum(channel.asked.count("challenge") for channel in opened)
    assert challenges <= 2  # one more try at most: the first may just have been a dead pipe
    assert client.send(KEY) == 1  # at once, without the wait of a failed connection
    assert not bridge.helper_supports_unlock(opener)


def test_the_refusal_of_the_gate_is_not_a_locked_pc_without_helper() -> None:
    helper = Helper()
    client = helper.client()
    locked = _refuse(0, CAUSE_SESSION_LOCKED)
    with pytest.raises(PartialSendError) as gated:
        bridge.brokered_sender(locked, lambda: client)(RAWS)
    assert gated.value.cause == CAUSE_UNLOCK_REQUIRED
    with pytest.raises(PartialSendError) as alone:
        bridge.brokered_sender(locked, lambda: None)(RAWS)
    assert alone.value.cause == CAUSE_SESSION_LOCKED


REQUEST = FrameRequest(width=64, fps=5, marker=0, reset=True, area=BOX)


def test_the_screen_waits_for_the_approval_then_shows_the_lock_screen() -> None:
    helper = Helper()
    client = helper.client()

    def approve(seconds: float) -> None:
        helper.pause(seconds)
        if len(helper.pauses) == 3:
            assert all(client.unlock_present([_prove(c) for c in client.unlock_codes(frames=True)]))

    shot = _capture_secure(REQUEST, None, lambda: client, approve, clock=helper.clock)
    assert (shot.width, shot.height) == (4, 2)


def test_without_approval_the_screen_closes_with_a_state_of_its_own() -> None:
    helper = Helper()
    with pytest.raises(DesktopUnlockRequiredError):
        _capture_secure(REQUEST, None, helper.client, helper.pause, clock=helper.clock)
    assert 0 < helper.clock.now < 9  # inside the 10 s deadline of a frame
    with pytest.raises(DesktopLockedError) as alone:
        _capture_secure(REQUEST, None, lambda: None)
    assert not isinstance(alone.value, DesktopUnlockRequiredError)


# --- capability ---------------------------------------------------------------------------------


@pytest.mark.parametrize("desktop", ["Winlogon", "Default"])
def test_the_probe_recognizes_the_operation_without_taking_a_code(desktop: str) -> None:
    helper = Helper()
    helper.desktop.name = desktop
    assert bridge.helper_supports_unlock(helper.open)
    assert helper.open_codes() == 0
    assert helper.channels[0].closed


def test_the_probe_refuses_a_helper_with_the_gate_off_or_absent() -> None:
    assert not bridge.helper_supports_unlock(Helper(gated=False).open)

    def absent() -> tuple[Any, bytes]:
        raise FileNotFoundError

    assert not bridge.helper_supports_unlock(absent)


@pytest.mark.parametrize("keys", [None, [], "0123456789abcdef", [7], ["0123"], ["Z" * 16]])
def test_a_greeting_without_well_formed_keys_is_not_support(keys: object) -> None:
    class Odd(OldChannel):
        def write(self, data: bytes) -> None:
            self.pending += encode_message({"ok": True, "v": 1, "keyIds": keys})

    assert not bridge.helper_supports_unlock(lambda: (Odd(answers=True), SECRET))


def test_the_keys_are_the_ones_of_the_connection_in_use_and_end_with_it() -> None:
    helper = Helper()
    client = helper.client()
    sessions: list[str] = []
    client.on_session = lambda: sessions.append("changed")
    assert client.key_ids == ()  # reading them never opens a connection
    assert helper.channels == []
    client.unlock_codes(frames=False)
    assert helper.gate is not None
    assert client.key_ids == helper.gate.key_ids != ()
    assert sessions == ["changed"]
    helper.channels[0].close()  # the helper restarted without the gate
    helper.gate = None
    assert client.send(KEY) is None
    assert client.key_ids == ()
    helper.clock.now += bridge.RETRY_SECONDS
    assert client.send(KEY) == 1
    assert client.key_ids == ()
    assert sessions == ["changed"] * 3


def test_support_is_probed_in_the_background_and_tells_only_what_was_not_declared() -> None:
    jobs: list[Callable[[], None]] = []
    answers = [True, True, False]
    changes: list[str] = []
    support = bridge.UnlockSupport(partial(answers.pop, 0), jobs.append)
    support.on_change = lambda: changes.append("changed")
    support.refresh()
    assert jobs == []  # no `hello` asked for it yet: the helper is left alone
    assert not support()
    assert not support()
    assert len(jobs) == 1  # one probe at a time
    jobs.pop()()
    assert changes == ["changed"]
    assert support()
    jobs.pop()()
    assert changes == ["changed"]  # the last `hello` already said it
    support.refresh()  # the helper was replaced by an older one
    jobs.pop()()
    assert changes == ["changed"] * 2
    assert not support()


def test_a_session_that_changes_during_the_probe_is_probed_again() -> None:
    jobs: list[Callable[[], None]] = []
    answers = [True, False]

    def probe() -> bool:
        if len(answers) == 2:
            support.refresh()  # the helper went away right after it answered
        return answers.pop(0)

    support = bridge.UnlockSupport(probe, jobs.append)
    support()
    jobs.pop()()
    assert answers == []
    assert not support()


def test_a_probe_that_fails_withdraws_the_support() -> None:
    jobs: list[Callable[[], None]] = []
    answers = [True]
    support = bridge.UnlockSupport(answers.pop, jobs.append)
    support()
    jobs.pop()()
    assert support()
    jobs.pop()()  # IndexError: no affirmative answer
    assert not support()
