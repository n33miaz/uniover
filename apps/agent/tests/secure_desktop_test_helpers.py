"""Shared setup for the secure desktop client test modules."""

from collections.abc import Callable, Sequence

from uniover_agent.adapters import secure_desktop_client as bridge
from uniover_agent.adapters.pc_inputs import RawInput
from uniover_agent.adapters.pc_windows import PartialSendError
from uniover_agent.core.pc.secure_desktop import (
    SECRET_BYTES,
    AuditCounters,
    BrokerSession,
    CaptureRequest,
    InputEvent,
    RateLimiter,
    Ready,
)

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


RAWS = [RawInput("keyboard", 0, vk=0x41), RawInput("keyboard", 2, vk=0x41)]


def _refuse(sent: int, cause: str) -> Callable[[Sequence[RawInput]], None]:
    def primary(inputs: Sequence[RawInput]) -> None:
        raise PartialSendError(sent, len(inputs), cause)

    return primary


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
