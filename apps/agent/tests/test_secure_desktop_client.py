"""Ponte do desktop seguro, lado do agente: o envio com recuo, o cliente do pipe e a tela."""

from collections.abc import Callable, Sequence
from typing import Any

import pytest

from uniover_agent.adapters import secure_desktop_client as bridge
from uniover_agent.adapters import secure_desktop_windows as win
from uniover_agent.adapters.pc_inputs import RawInput
from uniover_agent.adapters.pc_screen_probes import STATE_LOCKED, STATE_OK, secure_state
from uniover_agent.adapters.pc_windows import PartialSendError
from uniover_agent.composition.secure_desktop import _serve
from uniover_agent.core.pc.secure_desktop import (
    SECRET_BYTES,
    AuditCounters,
    BrokerSession,
    CaptureRequest,
    InputEvent,
    RateLimiter,
    Ready,
    peer_refusal,
)
from uniover_agent.ports.pc import CAUSE_ELEVATED_WINDOW, CAUSE_SESSION_LOCKED

SECRET = b"\x07" * SECRET_BYTES
SID = "S-1-5-21-111-222-333-1001"


class FakeDesktop:
    def __init__(self, name: str = "Winlogon") -> None:
        self.name = name
        self.sent: list[InputEvent] = []

    def current(self) -> str:
        return self.name

    def send(self, events: Sequence[InputEvent], *, ready: Ready = None) -> int:
        self.sent.extend(events)
        return len(events)

    def grab(self, request: CaptureRequest, *, ready: Ready = None) -> tuple[int, int, bytes]:
        width, height = request.right - request.left, request.bottom - request.top
        return width, height, b"\x80" * (width * height * 3)


class LoopChannel:
    """Um canal que entrega cada pedido a uma `BrokerSession` real (o ajudante em memória)."""

    def __init__(self, session: BrokerSession) -> None:
        self.session = session
        self.pending = bytearray()
        self.closed = False

    def write(self, data: bytes) -> None:
        from uniover_agent.core.pc.secure_desktop import encode_message, read_message  # noqa: PLC0415

        view = memoryview(data)
        offset = [0]

        def read_exact(size: int) -> bytes:
            chunk = bytes(view[offset[0] : offset[0] + size])
            offset[0] += size
            return chunk

        header, _body = read_message(read_exact)
        reply, body, _keep = self.session.handle(header)
        self.pending += encode_message(reply, body)

    def read_exact(self, size: int) -> bytes:
        if len(self.pending) < size:
            raise EOFError
        chunk = bytes(self.pending[:size])
        del self.pending[:size]
        return chunk

    def close(self) -> None:
        self.closed = True


def _session(desktop: FakeDesktop, secret: bytes = SECRET) -> BrokerSession:
    clock = lambda: 0.0  # noqa: E731

    def limit() -> RateLimiter:
        return RateLimiter(1e6, 1e6, clock)

    return BrokerSession(secret, desktop, AuditCounters(), limit(), limit(), limit())


def _client(desktop: FakeDesktop, *, client_secret: bytes = SECRET) -> bridge.BrokerClient:
    session = _session(desktop)
    return bridge.BrokerClient(lambda: (LoopChannel(session), client_secret))


# --- cliente ----------------------------------------------------------------------------------


def test_client_sends_through_helper() -> None:
    desktop = FakeDesktop()
    client = _client(desktop)
    events = [InputEvent("keyboard", 0, vk=0x0D), InputEvent("keyboard", 2, vk=0x0D)]
    assert client.send(events) == 2
    assert desktop.sent == events
    assert client.desktop() == "winlogon"


def test_client_with_wrong_secret_gets_nothing_and_backs_off() -> None:
    desktop = FakeDesktop()
    now = [0.0]
    session = _session(desktop)
    opened = []

    def opener() -> tuple[Any, bytes]:
        opened.append(1)
        return LoopChannel(session), b"\x00" * SECRET_BYTES

    client = bridge.BrokerClient(opener, retry_seconds=5, monotonic=lambda: now[0])
    assert client.send([InputEvent("keyboard", 0, vk=0x41)]) is None
    assert client.send([InputEvent("keyboard", 0, vk=0x41)]) is None
    assert len(opened) == 1
    assert desktop.sent == []
    now[0] = 6.0
    client.send([InputEvent("keyboard", 0, vk=0x41)])
    assert len(opened) == 2


def test_client_without_service_returns_none() -> None:
    def opener() -> tuple[Any, bytes]:
        raise FileNotFoundError

    client = bridge.BrokerClient(opener)
    assert client.send([InputEvent("keyboard", 0, vk=0x41)]) is None
    assert client.capture((0, 0, 4, 4)) is None
    assert client.desktop() is None


def test_client_capture_returns_pixels() -> None:
    client = _client(FakeDesktop())
    shot = client.capture((0, 0, 4, 2))
    assert shot is not None
    assert shot[:2] == (4, 2)
    assert len(shot[2]) == 4 * 2 * 3


def test_flag_off_disables_client(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(bridge.ENV_FLAG, "0")
    assert bridge.shared_client() is None
    assert bridge.enabled({bridge.ENV_FLAG: "off"}) is False
    assert bridge.enabled({}) is True


# --- envio com recuo --------------------------------------------------------------------------

RAWS = [RawInput("keyboard", 0, vk=0x41), RawInput("keyboard", 2, vk=0x41)]


def _refuse(sent: int, cause: str) -> Callable[[Sequence[RawInput]], None]:
    def primary(inputs: Sequence[RawInput]) -> None:
        raise PartialSendError(sent, len(inputs), cause)

    return primary


def test_locked_refusal_goes_to_helper() -> None:
    desktop = FakeDesktop()
    client = _client(desktop)
    send = bridge.brokered_sender(_refuse(0, CAUSE_SESSION_LOCKED), lambda: client)
    send(RAWS)
    assert [event.vk for event in desktop.sent] == [0x41, 0x41]


def test_partial_locked_refusal_forwards_only_the_rest() -> None:
    desktop = FakeDesktop()
    client = _client(desktop)
    send = bridge.brokered_sender(_refuse(1, CAUSE_SESSION_LOCKED), lambda: client)
    send(RAWS)
    assert [event.flags for event in desktop.sent] == [2]


def test_without_helper_the_original_refusal_is_kept() -> None:
    """Regressão do #1037: sem o serviço, a recusa e a causa chegam iguais a antes."""
    send = bridge.brokered_sender(_refuse(0, CAUSE_SESSION_LOCKED), lambda: None)
    with pytest.raises(PartialSendError) as caught:
        send(RAWS)
    assert caught.value.cause == CAUSE_SESSION_LOCKED
    assert caught.value.sent == 0


def test_elevated_window_refusal_never_uses_helper() -> None:
    desktop = FakeDesktop()
    client = _client(desktop)
    send = bridge.brokered_sender(_refuse(0, CAUSE_ELEVATED_WINDOW), lambda: client)
    with pytest.raises(PartialSendError):
        send(RAWS)
    assert desktop.sent == []


def test_helper_on_user_desktop_refuses_so_error_stays() -> None:
    desktop = FakeDesktop("Default")
    client = _client(desktop)
    send = bridge.brokered_sender(_refuse(0, CAUSE_SESSION_LOCKED), lambda: client)
    with pytest.raises(PartialSendError):
        send(RAWS)
    assert desktop.sent == []


def test_elevated_check_only_on_user_desktop() -> None:
    calls = []

    def elevated(x: int, y: int) -> bool:
        calls.append((x, y))
        return True

    names = iter(["Winlogon", None, "Default"])
    check = bridge.user_desktop_only(elevated, lambda: next(names))
    assert check(1, 2) is False
    assert check(1, 2) is False
    assert check(1, 2) is True
    assert calls == [(1, 2)]


# --- tela ---------------------------------------------------------------------------------------


def test_screen_state_ok_on_secure_desktop_with_helper() -> None:
    assert secure_state(lambda: _client(FakeDesktop("Winlogon"))) == STATE_OK
    assert secure_state(lambda: None) == STATE_LOCKED


def test_screen_state_ok_when_the_helper_already_sees_the_user_desktop() -> None:
    # Unlocked between the agent's probe and the helper's answer: the local grab takes over.
    assert secure_state(lambda: _client(FakeDesktop("Default"))) == STATE_OK


class UnreadableDesktop(FakeDesktop):
    """The helper cannot read the input desktop for the first `failures` queries."""

    def __init__(self, failures: int) -> None:
        super().__init__("Winlogon")
        self.failures = failures

    def current(self) -> str | None:  # type: ignore[override]
        if self.failures > 0:
            self.failures -= 1
            return None
        return self.name


def test_screen_state_survives_a_short_desktop_query_failure() -> None:
    client = _client(UnreadableDesktop(2))
    states = [secure_state(lambda: client) for _ in range(3)]
    assert states == [STATE_OK, STATE_OK, STATE_OK]


def test_screen_state_locks_when_the_desktop_stays_unreadable() -> None:
    now = [0.0]
    client = bridge.BrokerClient(
        lambda: (LoopChannel(_session(UnreadableDesktop(100))), SECRET),
        state_cache_seconds=0,
        monotonic=lambda: now[0],
    )
    states = []
    for _ in range(12):
        states.append(secure_state(lambda: client))
        now[0] += 0.25
    assert states[-1] == STATE_LOCKED


def test_client_capture_reports_an_unreadable_desktop_as_busy() -> None:
    client = _client(UnreadableDesktop(1))
    with pytest.raises(bridge.BrokerBusyError):
        client.capture((0, 0, 4, 2))


def test_capture_secure_encodes_helper_frame() -> None:
    from uniover_agent.adapters.pc_screen_capture import (  # noqa: PLC0415
        DesktopLockedError,
        _capture_secure,
    )
    from uniover_agent.adapters.pc_screen_worker import FrameRequest  # noqa: PLC0415

    request = FrameRequest(width=64, fps=5, marker=0, reset=True, area=(0, 0, 8, 4))
    shot = _capture_secure(request, None, lambda: _client(FakeDesktop("Winlogon")))
    assert (shot.width, shot.height) == (8, 4)
    assert shot.jpeg
    with pytest.raises(DesktopLockedError):
        _capture_secure(request, None, lambda: None)


# --- partes puras do Win32 e do ajudante ------------------------------------------------------


def test_pipe_and_secret_acls_name_only_system_and_the_user() -> None:
    sddl = win.pipe_sddl(SID)
    assert sddl.startswith("O:SYG:SYD:P(A;;GA;;;SY)")
    assert f";;;{SID})" in sddl
    assert "(ML;;NWNR;;;ME)" in sddl
    # Sem FILE_APPEND_DATA (criar instância) nem gravar atributos para o usuário.
    assert win.PIPE_CLIENT_RIGHTS & 0x4 == 0
    assert win.PIPE_CLIENT_RIGHTS & 0x100 == 0
    assert win.secret_sddl(SID) == f"O:SYG:SYD:P(A;;FA;;;SY)(A;;FR;;;{SID})"
    with pytest.raises(ValueError, match="SID"):
        win.pipe_sddl("S-1-5-21-1;(A;;GA;;;WD)")


def test_helper_command_is_isolated_and_quoted() -> None:
    command = win.helper_command(r"C:\Program Files\UniOver\desktop\python\pythonw.exe", 3, SID)
    assert command.startswith('"C:\\Program Files\\UniOver\\desktop\\python\\pythonw.exe" -I -m')
    assert command.endswith(f"desktop-helper --session 3 --user-sid {SID}")
    assert win.pipe_name(3) == r"\\.\pipe\UniOverDesktop-3"


@pytest.mark.parametrize(
    ("facts", "reason"),
    [
        ((1, SID, 0x2000), None),
        ((1, SID, 0x3000), None),
        ((2, SID, 0x2000), "outra sessão"),
        ((1, "S-1-5-21-9", 0x2000), "outro usuário"),
        ((1, None, 0x2000), "outro usuário"),
        ((1, SID, 0x1000), "integridade baixa"),
        ((1, SID, None), "integridade baixa"),
    ],
)
def test_peer_refusal(facts: tuple[int, str | None, int | None], reason: str | None) -> None:
    session, sid, integrity = facts
    assert (
        peer_refusal(
            client_session=session,
            client_sid=sid,
            client_integrity=integrity,
            session=1,
            user_sid=SID,
        )
        == reason
    )


def test_serve_closes_on_garbage_and_releases_slot() -> None:
    import threading  # noqa: PLC0415

    class Garbage:
        closed = False

        def read_exact(self, size: int) -> bytes:
            return b"\xff" * size

        def write(self, data: bytes) -> None:
            raise AssertionError

        def close(self) -> None:
            self.closed = True

    slots = threading.BoundedSemaphore(1)
    slots.acquire()
    channel = Garbage()
    session = _session(FakeDesktop())
    _serve(channel, session, threading.Lock(), slots)
    assert channel.closed
    assert slots.acquire(blocking=False)
    assert session.audit.rejected == {"protocol": 1}


class FlakyDesktop(FakeDesktop):
    """Falha as primeiras `failures` capturas, como numa troca de desktop ou num pico de pedidos."""

    def __init__(self, failures: int) -> None:
        super().__init__("Winlogon")
        self.failures = failures

    def grab(self, request: CaptureRequest, *, ready: Ready = None) -> tuple[int, int, bytes]:
        if self.failures > 0:
            self.failures -= 1
            raise OSError("grab failed")
        return super().grab(request)


def test_capture_secure_retries_a_transient_rejection_instead_of_locking() -> None:
    from uniover_agent.adapters.pc_screen_capture import _capture_secure  # noqa: PLC0415
    from uniover_agent.adapters.pc_screen_worker import FrameRequest  # noqa: PLC0415

    request = FrameRequest(width=64, fps=5, marker=0, reset=True, area=(0, 0, 8, 4))
    client = _client(FlakyDesktop(1))
    pauses: list[float] = []
    shot = _capture_secure(request, None, lambda: client, pauses.append)
    assert (shot.width, shot.height) == (8, 4)
    assert len(pauses) == 1


def test_capture_secure_locks_when_rejections_outlast_the_patience() -> None:
    from uniover_agent.adapters.pc_screen_capture import (  # noqa: PLC0415
        DesktopLockedError,
        _capture_secure,
    )
    from uniover_agent.adapters.pc_screen_worker import FrameRequest  # noqa: PLC0415

    request = FrameRequest(width=64, fps=5, marker=0, reset=True, area=(0, 0, 8, 4))
    client = _client(FlakyDesktop(1000))
    now = [0.0]

    def pause(seconds: float) -> None:
        now[0] += seconds

    with pytest.raises(DesktopLockedError):
        _capture_secure(request, None, lambda: client, pause, clock=lambda: now[0], patience=1.0)
    assert 1.0 <= now[0] < 1.1


def test_capture_secure_keeps_the_local_failure_as_the_cause() -> None:
    from uniover_agent.adapters.pc_screen_capture import (  # noqa: PLC0415
        DesktopLockedError,
        _capture_secure,
    )
    from uniover_agent.adapters.pc_screen_worker import FrameRequest  # noqa: PLC0415

    request = FrameRequest(width=64, fps=5, marker=0, reset=True, area=(0, 0, 8, 4))
    client = _client(FakeDesktop("Default"))  # the helper keeps pointing at the user desktop
    now = [0.0]

    def pause(seconds: float) -> None:
        now[0] += seconds

    def local(_request: FrameRequest, _crc: int | None) -> Any:
        raise OSError("screen grab failed")

    with pytest.raises(DesktopLockedError) as raised:
        _capture_secure(
            request, None, lambda: client, pause, local, clock=lambda: now[0], patience=0.2
        )
    assert isinstance(raised.value.__cause__, OSError)
    assert str(raised.value.__cause__) == "screen grab failed"


def test_capture_secure_rides_out_a_lock_screen_transition() -> None:
    # Clock to password box: the helper refused several grabs in a row; 3 x 50 ms closed the screen.
    from uniover_agent.adapters.pc_screen_capture import _capture_secure  # noqa: PLC0415
    from uniover_agent.adapters.pc_screen_worker import FrameRequest  # noqa: PLC0415

    request = FrameRequest(width=64, fps=5, marker=0, reset=True, area=(0, 0, 8, 4))
    client = _client(FlakyDesktop(6))
    now = [0.0]

    def pause(seconds: float) -> None:
        now[0] += seconds

    shot = _capture_secure(request, None, lambda: client, pause, clock=lambda: now[0])
    assert (shot.width, shot.height) == (8, 4)


def test_screen_state_survives_a_rate_limited_state_query() -> None:
    clock = lambda: 0.0  # noqa: E731
    session = BrokerSession(
        SECRET,
        FakeDesktop(),
        AuditCounters(),
        RateLimiter(1e6, 1e6, clock),
        RateLimiter(1e6, 1e6, clock),
        RateLimiter(1.0, 0.0, clock),
    )
    client = bridge.BrokerClient(lambda: (LoopChannel(session), SECRET), state_cache_seconds=0)
    assert secure_state(lambda: client) == STATE_OK


def test_client_capture_reports_rate_limit_as_busy() -> None:
    clock = lambda: 0.0  # noqa: E731
    session = BrokerSession(
        SECRET,
        FakeDesktop(),
        AuditCounters(),
        RateLimiter(1e6, 1e6, clock),
        RateLimiter(1.0, 1.0, clock),
        RateLimiter(1e6, 1e6, clock),
    )
    client = bridge.BrokerClient(lambda: (LoopChannel(session), SECRET))
    assert client.capture((0, 0, 4, 2)) is not None
    with pytest.raises(bridge.BrokerBusyError):
        client.capture((0, 0, 4, 2))


def test_capture_secure_uses_local_grab_when_the_pc_was_just_unlocked() -> None:
    from uniover_agent.adapters.pc_screen_capture import _capture_secure  # noqa: PLC0415
    from uniover_agent.adapters.pc_screen_worker import Capture, FrameRequest  # noqa: PLC0415

    request = FrameRequest(width=64, fps=5, marker=0, reset=True, area=(0, 0, 8, 4))
    local = Capture(1, 8, 4, b"jpeg")
    calls: list[Any] = []

    def grab_local(req: Any, crc: int | None) -> Capture:
        calls.append((req, crc))
        return local

    client = _client(FakeDesktop("Default"))
    shot = _capture_secure(request, None, lambda: client, lambda _s: None, grab_local)
    assert shot is local
    assert calls == [(request, None)]


def test_serve_refuses_a_request_body_before_reading_it() -> None:
    import threading  # noqa: PLC0415

    from uniover_agent.core.pc.secure_desktop import HEADER  # noqa: PLC0415

    class Announcing:
        def __init__(self) -> None:
            self.reads: list[int] = []
            self.chunks = [HEADER.pack(2, 1024), b"{}"]

        def read_exact(self, size: int) -> bytes:
            self.reads.append(size)
            if not self.chunks:
                raise EOFError
            return self.chunks.pop(0)

        def write(self, data: bytes) -> None:
            raise AssertionError

        def close(self) -> None:
            return None

    slots = threading.BoundedSemaphore(1)
    slots.acquire()
    channel = Announcing()
    session = _session(FakeDesktop())
    _serve(channel, session, threading.Lock(), slots)
    assert channel.reads == [HEADER.size]
    assert session.audit.rejected == {"protocol": 1}


@pytest.mark.parametrize("operation", ["send", "grab"])
@pytest.mark.parametrize(
    ("seen", "error"),
    [("Default", "user_desktop"), ("ScreenSaver", "other_desktop"), (None, "failed")],
)
def test_desktop_worker_acts_only_on_a_secure_desktop(
    operation: str, seen: str | None, error: str
) -> None:
    # The broker saw Winlogon; the input desktop may switch before the queued job runs.
    class Tracker:
        def follow(self) -> str | None:
            return seen

        def release(self) -> None:
            return None

    touched: list[str] = []

    def send(_events: Sequence[InputEvent]) -> int:
        touched.append("send")
        return 1

    def grab(_request: CaptureRequest) -> tuple[int, int, bytes]:
        touched.append("grab")
        return 1, 1, b"\0\0\0"

    worker = win.DesktopWorker(
        Tracker(),  # type: ignore[arg-type]
        send,
        grab,
        capture_tracker=Tracker(),  # type: ignore[arg-type]
    )
    session = _session(FakeDesktop())
    session.authenticated = True
    session.desktop.send = worker.send  # type: ignore[method-assign]
    session.desktop.grab = worker.grab  # type: ignore[method-assign]
    header: dict[str, Any] = (
        {"op": "input", "events": [["keyboard", 0, 0, 0, 0, 0x41, 0]]}
        if operation == "send"
        else {"op": "capture", "bbox": [0, 0, 1, 1]}
    )
    try:
        reply, _body, keep = session.handle(header)
    finally:
        worker.close()
    assert touched == []
    assert keep
    assert reply == {"ok": False, "error": error}
    assert session.audit.input_batches == session.audit.captures == 0
    assert session.audit.rejected == {error: 1}


def test_desktop_worker_follows_the_allow_list_it_was_given() -> None:
    class Tracker:
        def follow(self) -> str:
            return "Screen-saver"

        def release(self) -> None:
            return None

    worker = win.DesktopWorker(
        Tracker(),  # type: ignore[arg-type]
        len,
        lambda _request: (1, 1, b"\0\0\0"),
        capture_tracker=Tracker(),  # type: ignore[arg-type]
        secure_desktops=frozenset({"screen-saver"}),
    )
    try:
        assert worker.send([InputEvent("keyboard", 0, vk=65)]) == 1
        assert worker.grab(CaptureRequest(0, 0, 1, 1)) == (1, 1, b"\0\0\0")
    finally:
        worker.close()


# --- a entrada não espera a captura (o travamento na tela de bloqueio) ------------------------


class GateDesktop(FakeDesktop):
    """A grab that holds until the test opens the gate, like a full-screen grab in flight."""

    def __init__(self) -> None:
        super().__init__("Winlogon")
        import threading  # noqa: PLC0415

        self.grabbing = threading.Event()
        self.gate = threading.Event()

    def grab(self, request: CaptureRequest, *, ready: Ready = None) -> tuple[int, int, bytes]:
        self.grabbing.set()
        assert self.gate.wait(5)
        return super().grab(request)


class QueueChannel:
    """One pipe end for `_serve`: requests come from a queue, replies go to another."""

    def __init__(self) -> None:
        import queue  # noqa: PLC0415

        self.inbound: queue.Queue[bytes] = queue.Queue()
        self.outbound: queue.Queue[bytes] = queue.Queue()
        self.buffer = bytearray()

    def read_exact(self, size: int) -> bytes:
        while len(self.buffer) < size:
            chunk = self.inbound.get()
            if not chunk:
                raise EOFError
            self.buffer += chunk
        data = bytes(self.buffer[:size])
        del self.buffer[:size]
        return data

    def write(self, data: bytes) -> None:
        self.outbound.put(data)

    def close(self) -> None:
        return None


def test_helper_answers_input_while_another_connection_captures() -> None:
    import threading  # noqa: PLC0415

    from uniover_agent.core.pc.secure_desktop import encode_message, hello_message  # noqa: PLC0415

    desktop = GateDesktop()
    shared = threading.Lock()
    channels = [QueueChannel(), QueueChannel()]
    for channel in channels:
        slots = threading.BoundedSemaphore(1)
        slots.acquire()
        session = _session(desktop)
        threading.Thread(target=_serve, args=(channel, session, shared, slots), daemon=True).start()
        channel.inbound.put(encode_message(hello_message(SECRET)))
        assert channel.outbound.get(timeout=5)
    capture, keys = channels
    capture.inbound.put(encode_message({"op": "capture", "bbox": [0, 0, 2, 2]}))
    assert desktop.grabbing.wait(5)
    try:
        keys.inbound.put(
            encode_message({"op": "input", "events": [["keyboard", 0, 0, 0, 0, 65, 0]]})
        )
        reply = keys.outbound.get(timeout=2)
    finally:
        desktop.gate.set()
        for channel in channels:
            channel.inbound.put(b"")
    assert b'"ok":true' in reply
    assert desktop.sent == [InputEvent("keyboard", 0, vk=65)]


def test_desktop_worker_sends_while_a_grab_is_in_flight() -> None:
    import threading  # noqa: PLC0415

    class Tracker:
        def follow(self) -> str:
            return "Winlogon"

        def release(self) -> None:
            return None

    grabbing, gate = threading.Event(), threading.Event()

    def grab(_request: CaptureRequest) -> tuple[int, int, bytes]:
        grabbing.set()
        assert gate.wait(5)
        return 1, 1, b"\0\0\0"

    worker = win.DesktopWorker(
        Tracker(),  # type: ignore[arg-type]
        len,
        grab,
        capture_tracker=Tracker(),  # type: ignore[arg-type]
    )
    grabbed: list[object] = []

    def run_grab() -> None:
        try:
            grabbed.append(worker.grab(CaptureRequest(0, 0, 1, 1)))
        except Exception as exc:  # checked below, on the test thread
            grabbed.append(exc)

    grabber = threading.Thread(target=run_grab)
    grabber.start()
    try:
        assert grabbing.wait(5)
        sent: list[int] = []
        sender = threading.Thread(
            target=lambda: sent.append(worker.send([InputEvent("keyboard", 0, vk=65)]))
        )
        sender.start()
        sender.join(2)
        assert sent == [1]
    finally:
        gate.set()
        grabber.join(5)
        worker.close()
    assert not grabber.is_alive()
    assert grabbed == [(1, 1, b"\0\0\0")]


def test_state_tolerates_transient_refusals_for_a_time_window_not_a_count() -> None:
    # Polls come every 0.25 s: a 1 s desktop switch is 4+ refusals and must not read as "no helper".
    now = [0.0]
    session = BrokerSession(
        SECRET,
        FakeDesktop(),
        AuditCounters(),
        RateLimiter(1e6, 1e6, lambda: 0.0),
        RateLimiter(1e6, 1e6, lambda: 0.0),
        RateLimiter(1.0, 0.0, lambda: 0.0),
    )
    client = bridge.BrokerClient(
        lambda: (LoopChannel(session), SECRET),
        state_cache_seconds=0,
        monotonic=lambda: now[0],
    )
    seen = []
    for _ in range(6):
        seen.append(client.desktop())
        now[0] += 0.25
    assert seen == [bridge.UNSETTLED_DESKTOP] * 6
    for _ in range(3):
        last = client.desktop()
        now[0] += 0.25
    assert last is None


def test_a_transient_refusal_starting_a_second_lock_does_not_close_the_screen() -> None:
    # Nobody asks the helper while the PC is unlocked, so no good answer ends the first streak.
    now = [100.0]
    client = bridge.BrokerClient(
        lambda: (LoopChannel(_session(UnreadableDesktop(100))), SECRET),
        monotonic=lambda: now[0],
    )
    assert secure_state(lambda: client) == STATE_OK
    now[0] += 60.0
    second_lock = []
    for _ in range(12):
        second_lock.append(secure_state(lambda: client))
        now[0] += 0.25
    assert second_lock[:8] == [STATE_OK] * 8
    assert second_lock[8:] == [STATE_LOCKED] * 4


def test_state_and_input_do_not_wait_for_a_capture_in_flight() -> None:
    import threading  # noqa: PLC0415

    desktop = GateDesktop()
    client = bridge.BrokerClient(lambda: (LoopChannel(_session(desktop)), SECRET))
    shots: list[object] = []
    answers: list[object] = []

    def ask() -> None:
        answers.append(client.desktop())
        answers.append(client.send([InputEvent("keyboard", 0, vk=65)]))

    grabber = threading.Thread(
        target=lambda: shots.append(client.capture((0, 0, 1, 1))), daemon=True
    )
    asker = threading.Thread(target=ask, daemon=True)
    grabber.start()
    try:
        assert desktop.grabbing.wait(5)
        asker.start()
        asker.join(2)
        during = list(answers)
    finally:
        desktop.gate.set()
        grabber.join(5)
    assert during == ["winlogon", 1]
    assert shots == [(1, 1, b"\x80" * 3)]


def test_a_lost_capture_connection_keeps_the_state_connection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    channels: list[LoopChannel] = []

    def opener() -> tuple[Any, bytes]:
        channels.append(LoopChannel(_session(FakeDesktop())))
        return channels[-1], SECRET

    client = bridge.BrokerClient(opener, state_cache_seconds=0)
    assert client.desktop() == "winlogon"
    assert client.capture((0, 0, 1, 1)) is not None
    assert len(channels) == 2

    def broken(_data: bytes) -> None:
        raise OSError

    monkeypatch.setattr(channels[1], "write", broken)
    assert client.capture((0, 0, 1, 1)) is None
    assert channels[1].closed
    assert client.desktop() == "winlogon"
    assert not channels[0].closed


def test_a_quiet_connection_is_renewed_before_the_helper_closes_it() -> None:
    from uniover_agent.composition.secure_desktop import IDLE_SECONDS  # noqa: PLC0415
    from uniover_agent.core.pc.unlock_gate import (  # noqa: PLC0415
        MAX_PROOF_SECONDS,
        Challenges,
    )

    # A live approval or code never falls with an idle connection, and the client acts first.
    longest = max(MAX_PROOF_SECONDS, Challenges(lambda: 0.0).seconds)
    assert longest < bridge.RENEW_SECONDS < IDLE_SECONDS

    now = [0.0]
    desktop = FakeDesktop()
    opened: list[LoopChannel] = []

    def opener() -> tuple[LoopChannel, bytes]:
        opened.append(LoopChannel(_session(desktop)))
        return opened[-1], SECRET

    client = bridge.BrokerClient(opener, monotonic=lambda: now[0])
    event = InputEvent("keyboard", 0)
    assert client.send([event]) == 1
    now[0] += bridge.RENEW_SECONDS - 1
    assert client.send([event]) == 1
    assert len(opened) == 1
    now[0] += bridge.RENEW_SECONDS
    assert client.send([event]) == 1  # nothing is lost: a new connection, before writing
    assert [channel.closed for channel in opened] == [True, False]
    assert len(desktop.sent) == 3
