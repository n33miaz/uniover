"""Ponte do desktop seguro: quadros, pedidos, o ajudante, a troca de desktop e o supervisor."""

import io
import json
from collections.abc import Callable, Sequence

import pytest

from uniover_agent.core.pc.secure_desktop import (
    ERROR_AUTH,
    ERROR_PROTOCOL,
    ERROR_RATE,
    ERROR_USER_DESKTOP,
    ERROR_VERSION,
    HEADER,
    MAX_EVENTS,
    NO_SESSION,
    PROTOCOL_VERSION,
    SECRET_BYTES,
    AuditCounters,
    BrokerSession,
    CaptureRequest,
    DesktopTracker,
    HelperSupervisor,
    InputEvent,
    InputRequest,
    Launch,
    ProtocolError,
    RateLimiter,
    Stop,
    SupervisorTimings,
    Wait,
    capture_message,
    encode_message,
    hello_message,
    input_message,
    parse_request,
    read_message,
)

SECRET = bytes(range(SECRET_BYTES))


def _reader(data: bytes) -> Callable[[int], bytes]:
    stream = io.BytesIO(data)

    def read_exact(size: int) -> bytes:
        chunk = stream.read(size)
        if len(chunk) != size:
            raise EOFError
        return chunk

    return read_exact


class Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


class FakeDesktop:
    def __init__(self, name: str | None = "Winlogon") -> None:
        self.name = name
        self.sent: list[InputEvent] = []
        self.grabs: list[CaptureRequest] = []
        self.fail = False

    def current(self) -> str | None:
        return self.name

    def send(self, events: Sequence[InputEvent]) -> int:
        if self.fail:
            raise OSError("recusado")
        self.sent.extend(events)
        return len(events)

    def grab(self, request: CaptureRequest) -> tuple[int, int, bytes]:
        self.grabs.append(request)
        width, height = request.right - request.left, request.bottom - request.top
        return width, height, b"\x01" * (width * height * 3)


def _session(desktop: FakeDesktop, clock: Clock | None = None) -> BrokerSession:
    tick = clock or Clock()
    return BrokerSession(
        secret=SECRET,
        desktop=desktop,
        audit=AuditCounters(),
        events=RateLimiter(100, 100, tick),
        captures=RateLimiter(2, 2, tick),
    )


# --- quadros ----------------------------------------------------------------------------------


def test_frame_round_trip_with_body() -> None:
    data = encode_message({"op": "state"}, b"abc")
    header, body = read_message(_reader(data))
    assert header == {"op": "state"}
    assert body == b"abc"


def test_frame_rejects_oversized_json_before_reading_it() -> None:
    data = HEADER.pack(10_000_000, 0)
    with pytest.raises(ProtocolError):
        read_message(_reader(data))


def test_frame_rejects_oversized_body() -> None:
    data = HEADER.pack(2, 10) + b"{}"
    with pytest.raises(ProtocolError):
        read_message(_reader(data), max_body=5)


def test_frame_rejects_non_object_json() -> None:
    raw = json.dumps([1]).encode()
    with pytest.raises(ProtocolError):
        read_message(_reader(HEADER.pack(len(raw), 0) + raw))


def test_frame_truncated_is_eof() -> None:
    data = encode_message({"op": "state"})[:-1]
    with pytest.raises(EOFError):
        read_message(_reader(data))


# --- pedidos ----------------------------------------------------------------------------------


def test_input_message_round_trip() -> None:
    events = [InputEvent("mouse", 0x8001 | 0x4000, 100, 200), InputEvent("keyboard", 0x2, vk=0x0D)]
    request = parse_request(input_message(events))
    assert request == InputRequest(tuple(events))


@pytest.mark.parametrize(
    "event",
    [
        ["mouse", 0x10000, 0, 0, 0, 0, 0],  # flag fora do conjunto
        ["keyboard", 0x10, 0, 0, 0, 0x41, 0],  # flag de teclado desconhecida
        ["keyboard", 0, 5, 0, 0, 0x41, 0],  # teclado com deslocamento
        ["mouse", 0, 0, 0, 0, 0x41, 0],  # mouse com tecla
        ["mouse", 0, True, 0, 0, 0, 0],  # booleano não é número
        ["mouse", 0, 0, 0, 0, 0],  # campos de menos
        ["pen", 0, 0, 0, 0, 0, 0],
    ],
)
def test_input_rejects_malformed_events(event: list[object]) -> None:
    with pytest.raises(ProtocolError):
        parse_request({"op": "input", "events": [event]})


def test_input_rejects_oversized_batch() -> None:
    events = [["keyboard", 0, 0, 0, 0, 0x41, 0]] * (MAX_EVENTS + 1)
    with pytest.raises(ProtocolError):
        parse_request({"op": "input", "events": events})


@pytest.mark.parametrize(
    "bbox",
    [[0, 0, 0, 10], [10, 0, 0, 10], [0, 0, 20000, 10], [0, 0, 1], [0, 0, 16384, 16384]],
)
def test_capture_rejects_bad_bbox(bbox: list[int]) -> None:
    with pytest.raises(ProtocolError):
        parse_request({"op": "capture", "bbox": bbox})


def test_hello_requires_hex_secret_of_right_size() -> None:
    with pytest.raises(ProtocolError):
        parse_request({"op": "hello", "v": 1, "secret": "ab"})
    with pytest.raises(ProtocolError):
        parse_request({"op": "hello", "v": 1, "secret": "zz" * SECRET_BYTES})


def test_unknown_op_is_rejected() -> None:
    with pytest.raises(ProtocolError):
        parse_request({"op": "exec", "cmd": "calc"})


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


# --- troca de desktop -------------------------------------------------------------------------


class FakeDesktopApi:
    def __init__(self) -> None:
        self.input = "Default"
        self.next_handle = 10
        self.thread: int | None = None
        self.open: set[int] = set()
        self.names: dict[int, str] = {}
        self.refuse_set = False

    def open_input(self) -> int | None:
        if self.input == "":
            return None
        self.next_handle += 1
        self.open.add(self.next_handle)
        self.names[self.next_handle] = self.input
        return self.next_handle

    def name(self, handle: int) -> str | None:
        return self.names.get(handle)

    def set_thread(self, handle: int) -> bool:
        if self.refuse_set:
            return False
        self.thread = handle
        return True

    def close(self, handle: int) -> None:
        self.open.discard(handle)


def test_tracker_switches_when_input_desktop_changes_and_closes_old_handles() -> None:
    api = FakeDesktopApi()
    tracker = DesktopTracker(api)
    assert tracker.follow() == "Default"
    first = api.thread
    assert tracker.follow() == "Default"
    assert api.thread == first
    assert api.open == {first}
    api.input = "Winlogon"
    assert tracker.follow() == "Winlogon"
    assert api.thread != first
    assert api.open == {api.thread}
    assert tracker.switches == 2
    tracker.release()
    assert api.open == set()


def test_tracker_inaccessible_or_refused_desktop() -> None:
    api = FakeDesktopApi()
    tracker = DesktopTracker(api)
    api.input = ""
    assert tracker.follow() is None
    api.input = "Winlogon"
    api.refuse_set = True
    assert tracker.follow() is None
    assert api.open == set()


# --- supervisor -------------------------------------------------------------------------------

SID = "S-1-5-21-1-2-3-1001"


def test_supervisor_launches_in_console_session_with_user() -> None:
    supervisor = HelperSupervisor()
    assert supervisor.decide(1, SID, False, 0.0) == Launch(1, SID)
    assert supervisor.decide(NO_SESSION, SID, False, 0.0) == Wait()
    assert supervisor.decide(1, None, False, 0.0) == Wait()


def test_supervisor_restarts_on_session_switch() -> None:
    supervisor = HelperSupervisor()
    supervisor.launched(Launch(1, SID), 0.0)
    assert supervisor.decide(1, SID, True, 1.0) == Wait()
    assert isinstance(supervisor.decide(2, "S-1-5-21-9", True, 2.0), Stop)
    supervisor.stopped(2.0, crashed=False)
    assert supervisor.decide(2, "S-1-5-21-9", False, 2.0) == Launch(2, "S-1-5-21-9")


def test_supervisor_stops_when_user_logs_off() -> None:
    supervisor = HelperSupervisor()
    supervisor.launched(Launch(1, SID), 0.0)
    assert isinstance(supervisor.decide(1, None, True, 1.0), Stop)


def test_supervisor_backs_off_after_quick_crashes_and_resets_after_healthy_run() -> None:
    timings = SupervisorTimings(backoff_first=2, backoff_max=8, healthy_after=60)
    supervisor = HelperSupervisor(timings)
    waits = []
    now = 0.0
    for _ in range(4):
        supervisor.launched(Launch(1, SID), now)
        assert isinstance(supervisor.decide(1, SID, False, now + 1), Stop)
        supervisor.stopped(now + 1, crashed=True)
        waits.append(supervisor.backoff)
        assert supervisor.decide(1, SID, False, now + 1) == Wait()
        now = supervisor.next_try
    assert waits == [2, 4, 8, 8]
    supervisor.launched(Launch(1, SID), now)
    supervisor.stopped(now + 100, crashed=True)
    assert supervisor.backoff == 0
    assert supervisor.decide(1, SID, False, now + 100) == Launch(1, SID)


def test_supervisor_failed_launch_waits() -> None:
    supervisor = HelperSupervisor(SupervisorTimings(backoff_first=5))
    supervisor.launch_failed(0.0)
    assert supervisor.decide(1, SID, False, 1.0) == Wait()
    assert supervisor.decide(1, SID, False, 5.0) == Launch(1, SID)
