"""Ponte do desktop seguro: quadros, pedidos, o ajudante, a troca de desktop e o supervisor."""

import io
import json
import threading
from collections.abc import Callable, Sequence
from dataclasses import replace

import pytest

from uniover_agent.core.pc.secure_desktop import (
    ERROR_AUTH,
    ERROR_FAILED,
    ERROR_NO_DESKTOP,
    ERROR_OTHER_DESKTOP,
    ERROR_PROTOCOL,
    ERROR_RATE,
    ERROR_USER_DESKTOP,
    ERROR_VERSION,
    HEADER,
    INTEGRITY_MEDIUM,
    MAX_AUDIT_DESKTOPS,
    MAX_BODY_BYTES,
    MAX_CAPTURE_SIDE,
    MAX_EVENTS,
    NO_SESSION,
    PROTOCOL_VERSION,
    REFUSED_BUSY,
    SECRET_BYTES,
    AuditCounters,
    BrokerLimits,
    BrokerSession,
    CaptureRequest,
    DesktopTracker,
    Hello,
    HelperSupervisor,
    InputEvent,
    InputRequest,
    Launch,
    OtherDesktopError,
    PeerFacts,
    ProtocolError,
    RateLimiter,
    Ready,
    Stop,
    SupervisorTimings,
    UserDesktopError,
    Wait,
    admit_peer,
    capture_message,
    encode_message,
    hello_message,
    input_message,
    parse_request,
    peer_refusal,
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

    def send(self, events: Sequence[InputEvent], *, ready: Ready = None) -> int:
        if self.fail:
            raise OSError("recusado")
        self.sent.extend(events)
        return len(events)

    def grab(self, request: CaptureRequest, *, ready: Ready = None) -> tuple[int, int, bytes]:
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
        states=RateLimiter(100, 100, tick),
    )


# --- quadros ----------------------------------------------------------------------------------


def test_frame_round_trip_with_body() -> None:
    data = encode_message({"op": "state"}, b"abc")
    header, body = read_message(_reader(data), max_body=MAX_BODY_BYTES)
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


def test_frame_decodes_raw_utf8_and_ascii_escaped() -> None:
    raw = '{"op":"state","name":"á"}'.encode()
    header, _ = read_message(_reader(HEADER.pack(len(raw), 0) + raw))
    assert header["name"] == "á"
    escaped = b'{"op":"state","name":"\\u00e1"}'
    header, _ = read_message(_reader(HEADER.pack(len(escaped), 0) + escaped))
    assert header["name"] == "á"


def test_frame_rejects_bad_utf8_and_deep_nesting() -> None:
    bad = b'{"op":"\xff"}'
    with pytest.raises(ProtocolError):
        read_message(_reader(HEADER.pack(len(bad), 0) + bad))
    deep = b"[" * 20_000 + b"]" * 20_000
    with pytest.raises(ProtocolError):
        read_message(_reader(HEADER.pack(len(deep), 0) + deep), max_json=len(deep))


def test_hello_rejects_whitespace_secret_of_right_length() -> None:
    with pytest.raises(ProtocolError):
        parse_request({"op": "hello", "v": PROTOCOL_VERSION, "secret": " " * (SECRET_BYTES * 2)})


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


def test_hello_and_capture_messages_round_trip() -> None:
    assert parse_request(hello_message(SECRET)) == Hello(PROTOCOL_VERSION, SECRET)
    assert parse_request(capture_message((-10, 0, 90, 50))) == CaptureRequest(-10, 0, 90, 50)


# --- limites e auditoria ----------------------------------------------------------------------


def test_rate_limiter_refills_up_to_burst() -> None:
    clock = Clock()
    limiter = RateLimiter(rate=2.0, burst=3.0, monotonic=clock)
    assert limiter.take(3.0)
    assert not limiter.take()
    clock.now = 0.5
    assert limiter.take()
    assert not limiter.take()
    clock.now = 100.0
    assert limiter.take(3.0)
    assert not limiter.take()


def test_audit_counters_summary_and_reset() -> None:
    audit = AuditCounters()
    assert not audit.busy()
    audit.connections = 1
    audit.input_events = 2
    audit.reject("rate")
    audit.reject("rate")
    audit.desktops.add("Winlogon")
    assert audit.busy()
    assert audit.summary() == (
        "conexões=1 recusadas=0 lotes=0 eventos=2 capturas=0 rejeitados=[rate=2] desktops=Winlogon"
    )
    audit.reset()
    assert not audit.busy()
    assert audit.summary().endswith("rejeitados=[] desktops=-")


@pytest.mark.parametrize(
    "field_name, value",
    [
        ("connections", 1),
        ("refused", 1),
        ("input_batches", 1),
        ("input_events", 1),
        ("captures", 1),
        ("rejected", {"rate": 1}),
        ("desktops", {"Winlogon"}),
    ],
)
def test_audit_busy_covers_every_field(field_name: str, value: object) -> None:
    audit = AuditCounters()
    assert not audit.busy()
    setattr(audit, field_name, value)
    assert audit.busy()


def test_read_message_rejects_body_by_default() -> None:
    data = HEADER.pack(2, 1) + b"{}" + b"x"
    with pytest.raises(ProtocolError):
        read_message(_reader(data))
    _, body = read_message(_reader(data), max_body=MAX_BODY_BYTES)
    assert body == b"x"


def test_rate_limiter_ignores_backward_clock_step() -> None:
    clock = Clock()
    clock.now = 10.0
    limiter = RateLimiter(rate=1.0, burst=2.0, monotonic=clock)
    assert limiter.take(1.0)
    clock.now = 5.0
    assert limiter.take(1.0)
    assert not limiter.take(1.0)


@pytest.mark.parametrize("amount", [0.0, -1.0, float("nan"), float("inf")])
def test_rate_limiter_rejects_invalid_amount(amount: float) -> None:
    limiter = RateLimiter(rate=1.0, burst=3.0, monotonic=Clock())
    assert not limiter.take(amount)
    assert limiter.take(3.0)


def test_audit_summary_sanitizes_desktop_names() -> None:
    audit = AuditCounters()
    audit.desktops.add("Winlogon\r\nforged=1,x y")
    line = audit.summary()
    assert "\n" not in line
    assert "\r" not in line
    assert "forged=1" not in line
    assert "Winlogon??forged?1?x?y" in line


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


def test_tracker_unnamed_desktop_is_closed_and_inaccessible() -> None:
    api = FakeDesktopApi()
    api.names = UnnamedDict()
    assert DesktopTracker(api).follow() is None
    assert api.open == set()
    assert api.thread is None


def test_supervisor_restarts_helper_that_exited() -> None:
    supervisor = HelperSupervisor()
    supervisor.launched(Launch(1, SID), 0.0)
    assert supervisor.decide(1, SID, False, 1.0) == Stop("ajudante saiu")


# --- o ajudante: caminhos de falha ------------------------------------------------------------


class UnnamedDict(dict[int, str]):
    """`GetUserObjectInformation` falha: o identificador abre, mas o nome não vem."""

    def __setitem__(self, key: int, value: str) -> None:
        pass


class RacingDesktop(FakeDesktop):
    """O desktop de entrada muda entre a checagem e a ação (por padrão, volta ao do usuário)."""

    def __init__(self, name: str, error: type[Exception] = UserDesktopError) -> None:
        super().__init__(name)
        self.error = error

    def send(self, events: Sequence[InputEvent], *, ready: Ready = None) -> int:
        raise self.error

    def grab(self, request: CaptureRequest, *, ready: Ready = None) -> tuple[int, int, bytes]:
        raise self.error


class BrokenGrab(FakeDesktop):
    def __init__(self, pixels: bytes | None) -> None:
        super().__init__("Winlogon")
        self.pixels = pixels

    def grab(self, request: CaptureRequest, *, ready: Ready = None) -> tuple[int, int, bytes]:
        if self.pixels is None:
            raise OSError("BitBlt")
        return 2, 2, self.pixels


def _ready(desktop: FakeDesktop, clock: Clock | None = None) -> BrokerSession:
    session = _session(desktop, clock)
    assert session.handle(hello_message(SECRET))[0]["ok"] is True
    return session


def test_inaccessible_input_desktop_keeps_connection() -> None:
    session = _ready(FakeDesktop(None))
    reply, body, keep = session.handle({"op": "state"})
    assert (reply, body, keep) == ({"ok": False, "error": ERROR_NO_DESKTOP}, b"", True)
    assert session.audit.rejected == {ERROR_NO_DESKTOP: 1}


def test_desktop_switch_during_action_is_user_desktop() -> None:
    session = _ready(RacingDesktop("Winlogon"))
    key = [InputEvent("keyboard", 0, vk=0x41)]
    assert session.handle(input_message(key))[0] == {"ok": False, "error": ERROR_USER_DESKTOP}
    assert session.handle(capture_message((0, 0, 2, 2)))[0]["error"] == ERROR_USER_DESKTOP
    assert session.audit.input_batches == session.audit.captures == 0
    assert session.audit.rejected == {ERROR_USER_DESKTOP: 2}


def test_desktop_switch_during_action_to_another_desktop_is_refused() -> None:
    session = _ready(RacingDesktop("Winlogon", OtherDesktopError))
    key = [InputEvent("keyboard", 0, vk=0x41)]
    refused = ({"ok": False, "error": ERROR_OTHER_DESKTOP}, b"", True)
    assert session.handle(input_message(key)) == refused
    assert session.handle(capture_message((0, 0, 2, 2))) == refused
    assert session.audit.input_batches == session.audit.input_events == 0
    assert session.audit.captures == 0
    assert session.audit.rejected == {ERROR_OTHER_DESKTOP: 2}


@pytest.mark.parametrize("pixels", [None, b"\x00" * 11])
def test_capture_failure_or_wrong_size_sends_no_body(pixels: bytes | None) -> None:
    session = _ready(BrokenGrab(pixels))
    reply, body, keep = session.handle(capture_message((0, 0, 2, 2)))
    assert (reply, body, keep) == ({"ok": False, "error": ERROR_FAILED}, b"", True)
    assert session.audit.captures == 0


def test_input_rate_limit_counts_events_not_batches() -> None:
    clock = Clock()
    desktop = FakeDesktop("Winlogon")
    session = _ready(desktop, clock)
    batch = [InputEvent("keyboard", 0, vk=0x41)] * 60
    assert session.handle(input_message(batch))[0]["ok"] is True
    assert session.handle(input_message(batch))[0] == {"ok": False, "error": ERROR_RATE}
    assert len(desktop.sent) == 60
    clock.now = 1.0
    assert session.handle(input_message(batch))[0]["ok"] is True


def test_garbage_before_hello_closes_without_auth() -> None:
    session = _session(FakeDesktop())
    reply, _body, keep = session.handle({"op": "nope"})
    assert (reply, keep) == ({"ok": False, "error": ERROR_PROTOCOL}, False)
    assert session.authenticated is False


# --- quem pode usar o pipe --------------------------------------------------------------------


def _peer(**changes: object) -> str | None:
    values: dict[str, object] = {
        "client_session": 1,
        "client_sid": SID,
        "client_integrity": INTEGRITY_MEDIUM,
        "session": 1,
        "user_sid": SID,
    }
    values.update(changes)
    return peer_refusal(**values)  # type: ignore[arg-type]


def test_peer_same_user_session_and_medium_integrity_is_accepted() -> None:
    assert _peer() is None
    assert _peer(client_integrity=INTEGRITY_MEDIUM + 0x1000) is None


@pytest.mark.parametrize(
    ("changes", "reason"),
    [
        ({"client_session": 2}, "outra sessão"),
        ({"client_sid": None}, "outro usuário"),
        ({"client_sid": "S-1-5-21-9"}, "outro usuário"),
        ({"client_integrity": None}, "integridade baixa"),
        ({"client_integrity": INTEGRITY_MEDIUM - 1}, "integridade baixa"),
    ],
)
def test_peer_refusals(changes: dict[str, object], reason: str) -> None:
    assert _peer(**changes) == reason


@pytest.mark.parametrize(
    ("changes", "reason"),
    [
        ({"session": NO_SESSION, "client_session": NO_SESSION}, "outra sessão"),
        ({"user_sid": "", "client_sid": ""}, "outro usuário"),
    ],
)
def test_peer_refusal_rejects_sentinel_expectations(
    changes: dict[str, object], reason: str
) -> None:
    assert _peer(**changes) == reason


# --- o ajudante: só nos desktops seguros esperados --------------------------------------------


@pytest.mark.parametrize(
    ("name", "error"),
    [
        ("", ERROR_NO_DESKTOP),
        ("Default", ERROR_USER_DESKTOP),
        ("Disconnect", ERROR_OTHER_DESKTOP),
        ("UserDesk2", ERROR_OTHER_DESKTOP),
        (" ", ERROR_OTHER_DESKTOP),
    ],
)
def test_helper_acts_only_on_allowed_secure_desktops(name: str, error: str) -> None:
    desktop = FakeDesktop(name)
    session = _ready(desktop)
    key = [InputEvent("keyboard", 0, vk=0x41)]
    assert session.handle(input_message(key)) == ({"ok": False, "error": error}, b"", True)
    assert session.handle(capture_message((0, 0, 2, 2))) == (
        {"ok": False, "error": error},
        b"",
        True,
    )
    assert desktop.sent == []
    assert desktop.grabs == []
    assert session.audit.input_batches == session.audit.captures == 0


def test_allowed_secure_desktops_are_a_parameter() -> None:
    session = _ready(FakeDesktop("WINLOGON"))
    assert session.handle(capture_message((0, 0, 2, 2)))[0]["ok"] is True
    session = _ready(FakeDesktop("Screen-saver"))
    assert session.handle(capture_message((0, 0, 2, 2)))[0]["error"] == ERROR_OTHER_DESKTOP
    session = _ready(FakeDesktop("Screen-saver"))
    session.secure_desktops = frozenset({"screen-saver"})
    assert session.handle(capture_message((0, 0, 2, 2)))[0]["ok"] is True


def test_user_desktop_refused_even_if_in_allowlist() -> None:
    """USER_DESKTOP ('default') is always refused, even if caller puts it in secure_desktops."""
    desktop = FakeDesktop("Default")
    session = _ready(desktop)
    session.secure_desktops = frozenset({"default", "winlogon"})
    key = [InputEvent("keyboard", 0, vk=0x41)]
    assert session.handle(input_message(key)) == (
        {"ok": False, "error": ERROR_USER_DESKTOP},
        b"",
        True,
    )
    assert session.handle(capture_message((0, 0, 2, 2))) == (
        {"ok": False, "error": ERROR_USER_DESKTOP},
        b"",
        True,
    )
    assert desktop.sent == []
    assert desktop.grabs == []
    assert session.audit.input_batches == session.audit.captures == 0
    assert session.audit.rejected == {ERROR_USER_DESKTOP: 2}


class StalledDesktop(FakeDesktop):
    def current(self) -> str | None:
        raise TimeoutError("desktop thread stalled at 0xDEAD")


@pytest.mark.parametrize(
    "message",
    [
        {"op": "state"},
        input_message([InputEvent("keyboard", 0, vk=0x41)]),
        capture_message((0, 0, 2, 2)),
    ],
)
def test_desktop_query_failure_is_refused_not_raised(message: dict[str, object]) -> None:
    desktop = StalledDesktop()
    session = _ready(desktop)
    assert session.handle(message) == ({"ok": False, "error": ERROR_FAILED}, b"", True)
    assert session.audit.rejected == {ERROR_FAILED: 1}
    assert desktop.sent == []
    assert desktop.grabs == []


def test_audit_keeps_a_bounded_number_of_desktop_names() -> None:
    desktop = FakeDesktop()
    session = _ready(desktop)
    for index in range(MAX_AUDIT_DESKTOPS * 2):
        desktop.name = f"desk{index}"
        session.handle({"op": "state"})
    assert len(session.audit.desktops) == MAX_AUDIT_DESKTOPS


def test_session_repr_hides_the_secret() -> None:
    text = repr(_session(FakeDesktop()))
    assert repr(SECRET) not in text
    assert SECRET.hex() not in text


def test_hello_repr_hides_the_secret() -> None:
    text = repr(parse_request(hello_message(SECRET)))
    assert repr(SECRET) not in text
    assert SECRET.hex() not in text
    assert str(PROTOCOL_VERSION) in text


class CountingDesktop(FakeDesktop):
    def __init__(self) -> None:
        super().__init__()
        self.queries = 0

    def current(self) -> str | None:
        self.queries += 1
        return super().current()


def test_state_requests_are_rate_limited_before_the_desktop_is_queried() -> None:
    clock = Clock()
    desktop = CountingDesktop()
    session = _ready(desktop)
    session.states = RateLimiter(2, 2, clock)
    assert session.handle({"op": "state"})[0]["ok"] is True
    assert session.handle({"op": "state"})[0]["ok"] is True
    queried = desktop.queries
    assert session.handle({"op": "state"}) == ({"ok": False, "error": ERROR_RATE}, b"", True)
    assert desktop.queries == queried
    assert session.audit.rejected == {ERROR_RATE: 1}
    clock.now += 0.5
    assert session.handle({"op": "state"})[0]["ok"] is True


def test_state_limit_has_a_default() -> None:
    limits = BrokerLimits()
    assert limits.states_per_second > 0
    assert limits.states_burst >= 1


# --- uma conexão do pipe: admitida ou recusada sem ler ------------------------------------------


class FakeChannel:
    def __init__(self, data: bytes = b"") -> None:
        self.stream = io.BytesIO(data)
        self.reads = 0
        self.closed = False

    def read_exact(self, size: int) -> bytes:
        self.reads += 1
        return self.stream.read(size)

    def close(self) -> None:
        self.closed = True


GOOD_PEER = PeerFacts(pid=4242, session=1, user_sid=SID, integrity=INTEGRITY_MEDIUM)


def _admit(
    channel: FakeChannel, facts: PeerFacts, slots: threading.BoundedSemaphore, audit: AuditCounters
) -> str | None:
    return admit_peer(
        channel,
        facts,
        session=1,
        user_sid=SID,
        slots=slots,
        audit=audit,
        shared=threading.Lock(),
    )


@pytest.mark.parametrize(
    ("facts", "reason"),
    [
        (replace(GOOD_PEER, session=2), "outra sessão"),
        (replace(GOOD_PEER, session=NO_SESSION), "outra sessão"),
        (replace(GOOD_PEER, user_sid="S-1-5-21-9"), "outro usuário"),
        (replace(GOOD_PEER, user_sid=None), "outro usuário"),
        (replace(GOOD_PEER, integrity=INTEGRITY_MEDIUM - 1), "integridade baixa"),
        (replace(GOOD_PEER, integrity=None), "integridade baixa"),
    ],
)
def test_refused_peer_is_closed_before_any_frame_is_read(facts: PeerFacts, reason: str) -> None:
    channel = FakeChannel(encode_message(hello_message(SECRET)))
    slots = threading.BoundedSemaphore(1)
    audit = AuditCounters()
    assert _admit(channel, facts, slots, audit) == reason
    assert channel.closed is True
    assert channel.reads == 0
    assert (audit.refused, audit.connections) == (1, 0)
    assert slots.acquire(blocking=False) is True  # a vaga não foi tomada


def test_peer_is_refused_when_every_slot_is_taken() -> None:
    channel = FakeChannel(encode_message(hello_message(SECRET)))
    slots = threading.BoundedSemaphore(1)
    slots.acquire()
    audit = AuditCounters()
    assert _admit(channel, GOOD_PEER, slots, audit) == REFUSED_BUSY
    assert channel.closed is True
    assert channel.reads == 0
    assert audit.refused == 1


def test_accepted_peer_takes_a_slot_and_nothing_is_read_yet() -> None:
    channel = FakeChannel(encode_message(hello_message(SECRET)))
    slots = threading.BoundedSemaphore(1)
    audit = AuditCounters()
    assert _admit(channel, GOOD_PEER, slots, audit) is None
    assert channel.closed is False
    assert channel.reads == 0
    assert (audit.refused, audit.connections) == (0, 1)
    assert slots.acquire(blocking=False) is False


# --- o ajudante: a captura devolvida pelo Windows ---------------------------------------------


class HugeBytes(bytes):
    """Finge um buffer maior que `MAX_BODY_BYTES` sem alocá-lo."""

    def __len__(self) -> int:
        return MAX_CAPTURE_SIDE * 2026 * 3


class OddGrab(FakeDesktop):
    def __init__(self, width: int, height: int, pixels: bytes) -> None:
        super().__init__("Winlogon")
        self.result = (width, height, pixels)

    def grab(self, request: CaptureRequest, *, ready: Ready = None) -> tuple[int, int, bytes]:
        return self.result


@pytest.mark.parametrize(
    ("width", "height", "pixels"),
    [
        (0, 0, b""),
        (0, 10, b""),
        (10, 0, b""),
        (-2, -2, b"\x00" * 12),
        (MAX_CAPTURE_SIDE + 1, 1, b"\x00" * (3 * (MAX_CAPTURE_SIDE + 1))),
        (1, MAX_CAPTURE_SIDE + 1, b"\x00" * (3 * (MAX_CAPTURE_SIDE + 1))),
        (MAX_CAPTURE_SIDE, 2026, HugeBytes()),
    ],
    ids=["empty", "zero-width", "zero-height", "negative", "wide", "tall", "over-body-limit"],
)
def test_capture_out_of_bounds_sends_no_body(width: int, height: int, pixels: bytes) -> None:
    assert len(pixels) == width * height * 3
    session = _ready(OddGrab(width, height, pixels))
    reply, body, keep = session.handle(capture_message((0, 0, 2, 2)))
    assert (reply, body, keep) == ({"ok": False, "error": ERROR_FAILED}, b"", True)
    assert session.audit.rejected == {ERROR_FAILED: 1}
    assert session.audit.captures == 0


def test_capture_at_the_size_limits_is_sent() -> None:
    session = _ready(OddGrab(MAX_CAPTURE_SIDE, 1, b"\x00" * (3 * MAX_CAPTURE_SIDE)))
    assert session.handle(capture_message((0, 0, 2, 2)))[0] == {
        "ok": True,
        "w": MAX_CAPTURE_SIDE,
        "h": 1,
    }


# --- troca de desktop: falhas do Windows ------------------------------------------------------


class FailingDesktopApi(FakeDesktopApi):
    def __init__(self) -> None:
        super().__init__()
        self.fail: set[str] = set()
        self.fixed_name: str | None = None
        self.closes: list[int] = []

    def name(self, handle: int) -> str | None:
        if "name" in self.fail:
            raise OSError("GetUserObjectInformation")
        return self.fixed_name if self.fixed_name is not None else super().name(handle)

    def set_thread(self, handle: int) -> bool:
        if "set_thread" in self.fail:
            raise OSError("SetThreadDesktop")
        return super().set_thread(handle)

    def close(self, handle: int) -> None:
        self.closes.append(handle)
        if "close" in self.fail:
            raise OSError("CloseDesktop")
        super().close(handle)


def test_tracker_empty_desktop_name_is_closed_and_inaccessible() -> None:
    api = FailingDesktopApi()
    api.fixed_name = ""
    tracker = DesktopTracker(api)
    assert tracker.follow() is None
    assert api.open == set()
    assert api.thread is None
    assert tracker.switches == 0


@pytest.mark.parametrize("call", ["name", "set_thread"])
def test_tracker_closes_new_handle_when_windows_call_raises(call: str) -> None:
    api = FailingDesktopApi()
    tracker = DesktopTracker(api)
    assert tracker.follow() == "Default"
    first = api.thread
    api.input = "Winlogon"
    api.fail = {call}
    with pytest.raises(OSError, match=r"GetUserObjectInformation|SetThreadDesktop"):
        tracker.follow()
    assert api.open == {first}
    assert api.thread == first
    api.fail = set()
    assert tracker.follow() == "Winlogon"
    assert api.open == {api.thread}
    assert tracker.switches == 2


def test_tracker_state_follows_thread_when_closing_old_handle_raises() -> None:
    api = FailingDesktopApi()
    tracker = DesktopTracker(api)
    assert tracker.follow() == "Default"
    first = api.thread
    api.input = "Winlogon"
    api.fail = {"close"}
    with pytest.raises(OSError, match="CloseDesktop"):
        tracker.follow()
    second = api.thread
    assert second != first
    api.fail = set()
    assert tracker.follow() == "Winlogon"
    assert api.thread == second
    assert tracker.switches == 2
    tracker.release()
    assert second not in api.open


def test_tracker_release_never_closes_twice() -> None:
    api = FailingDesktopApi()
    tracker = DesktopTracker(api)
    tracker.follow()
    handle = api.thread
    assert handle is not None
    api.fail = {"close"}
    with pytest.raises(OSError, match="CloseDesktop"):
        tracker.release()
    api.fail = set()
    tracker.release()
    assert api.closes.count(handle) == 1
