"""How much, and for how long, the agent reads from whoever answers at the address of the TV."""

import asyncio
import base64
import contextlib
import hashlib
import json
import socket
import struct
import threading
import time
from collections.abc import Callable, Iterator
from typing import Any

import pytest
import websocket

from uniover_agent.adapters import tv_samsung_channel, tv_samsung_messages, tv_samsung_ws
from uniover_agent.adapters.tv_samsung import SamsungTvDriver
from uniover_agent.adapters.tv_samsung_channel import SamsungAwaitingPermission
from uniover_agent.adapters.tv_samsung_inputs import _InputsWs
from uniover_agent.ports import TvUnreachable

from .support_tv_samsung import FakeSamsungClient, factory, power_on

LIMIT = 4 * 1024 * 1024
# The most the library asks of the socket at a time.
LIBRARY_READ = 16 * 1024
# Far past the limit.
FLOOD_BYTES = 64 * 1024 * 1024
STEP = 64 * 1024
TIMEOUT = 0.3
# How long a slow answer lasts when nobody hangs up, and by when the agent has to have hung up:
# giving up on a connection includes the 3 s the library waits for a goodbye.
DRIP_SECONDS = 12.0
GIVE_UP_SECONDS = 6.0

Talk = Callable[[socket.socket], None]
Read = Callable[[_InputsWs], object]


def frame(payload: bytes, *, first: int = 0x81) -> bytes:
    return bytes([first, 127]) + struct.pack("!Q", len(payload)) + payload


def event(name: str, **more: Any) -> bytes:
    return frame(json.dumps({"event": name, **more}).encode())


CONNECTED = event("ms.channel.connect", data={})


class CountedSocket:
    """The agent's side of the connection, below its limits, with a count of what it takes."""

    def __init__(self, sock: socket.socket) -> None:
        self._sock = sock
        self.taken = 0

    def __getattr__(self, name: str) -> Any:
        return getattr(self._sock, name)

    def recv(self, size: int) -> bytes:
        data = self._sock.recv(size)
        self.taken += len(data)
        return data


class Tv:
    """A server that accepts the WebSocket (or not) and then says only what the test tells it."""

    def __init__(self) -> None:
        self.handshake: Talk | None = None
        self.after_handshake: Talk = lambda _connection: None
        self.hung_up = threading.Event()
        self._listener = socket.create_server(("127.0.0.1", 0))
        self.port: int = self._listener.getsockname()[1]
        threading.Thread(target=self._serve, daemon=True).start()

    def _serve(self) -> None:
        with contextlib.suppress(OSError):
            connection, _ = self._listener.accept()
            with connection:
                connection.settimeout(10)
                self._attend(connection)
        self.hung_up.set()

    def _attend(self, connection: socket.socket) -> None:
        request = b""
        while b"\r\n\r\n" not in request:
            request += connection.recv(4096)
        if self.handshake is not None:
            self.handshake(connection)
        else:
            self._accept(connection, request)
            self.after_handshake(connection)
        while connection.recv(4096):
            pass

    @staticmethod
    def _accept(connection: socket.socket, request: bytes) -> None:
        key = request.split(b"Sec-WebSocket-Key: ")[1].split(b"\r\n")[0]
        digest = hashlib.sha1(key + b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest()  # noqa: S324
        connection.sendall(
            b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            b"Sec-WebSocket-Accept: " + base64.b64encode(digest) + b"\r\n\r\n"
        )

    @staticmethod
    def flood(connection: socket.socket, start: bytes, step: bytes = bytes(STEP)) -> None:
        connection.sendall(start)
        for _ in range(FLOOD_BYTES // STEP):
            connection.sendall(step)

    @staticmethod
    def drip(connection: socket.socket) -> None:
        """One message that keeps arriving: never silent, never whole."""
        ends = time.monotonic() + DRIP_SECONDS
        connection.sendall(b"\x81\x7e\xff\xff")
        while time.monotonic() < ends:
            connection.sendall(b" ")
            time.sleep(0.01)

    def client(self) -> _InputsWs:
        # Any port but 8002 is a channel without TLS.
        return _InputsWs(
            "127.0.0.1",
            token="t",
            port=self.port,
            timeout=TIMEOUT,
            key_press_delay=0,
            name="UniOver",
        )

    def close(self) -> None:
        self._listener.close()


@pytest.fixture
def tv(monkeypatch: pytest.MonkeyPatch) -> Iterator[Tv]:
    monkeypatch.setattr(tv_samsung_messages, "SAMSUNG_NOTICES_SECONDS", TIMEOUT, raising=False)
    monkeypatch.setattr(tv_samsung_ws, "SAMSUNG_NOTICES_SECONDS", TIMEOUT, raising=False)
    monkeypatch.setattr(tv_samsung_ws, "SAMSUNG_TEXT_ANSWER_SECONDS", TIMEOUT)
    local = Tv()
    yield local
    local.close()


@pytest.fixture
def agent_side(monkeypatch: pytest.MonkeyPatch) -> list[CountedSocket]:
    """The sockets the library opens for the agent, each with its count."""
    opened: list[CountedSocket] = []
    connect = websocket._http.connect

    def counted(*args: Any) -> tuple[CountedSocket, Any]:
        sock, address = connect(*args)
        opened.append(CountedSocket(sock))
        return opened[-1], address

    monkeypatch.setattr("websocket._core.connect", counted)
    return opened


def assert_stopped_at_the_limit(agent_side: list[CountedSocket]) -> None:
    [connection] = agent_side
    # What came before the message (the handshake, the first event) fits in one read.
    assert LIMIT <= connection.taken <= LIMIT + LIBRARY_READ


def listen(client: _InputsWs) -> None:
    """The wait for an answer to a text, without the look that comes before it."""
    client._listen(TIMEOUT)


READERS = [
    pytest.param(lambda client: client.app_list(), id="answer"),
    pytest.param(lambda client: client.send_text("oi"), id="notices"),
    pytest.param(listen, id="listen"),
    pytest.param(lambda client: client.request("get.extsources", {}), id="inputs"),
]


def fragments(tv: Tv, connection: socket.socket) -> None:
    tv.flood(connection, frame(b"", first=0x01), frame(bytes(STEP), first=0x00))


def one_frame(tv: Tv, connection: socket.socket) -> None:
    tv.flood(connection, b"\x81\x7f" + struct.pack("!Q", FLOOD_BYTES))


@pytest.mark.parametrize("flood", [one_frame, fragments])
@pytest.mark.parametrize("read", READERS)
def test_a_message_too_large_is_cut_and_the_channel_closed(
    tv: Tv,
    agent_side: list[CountedSocket],
    read: Read,
    flood: Callable[[Tv, socket.socket], None],
) -> None:
    def talk(connection: socket.socket) -> None:
        connection.sendall(CONNECTED)
        flood(tv, connection)

    tv.after_handshake = talk
    client = tv.client()
    client.timeout = 5
    client.open()
    connection = client.connection
    assert connection is not None
    with pytest.raises(websocket.WebSocketConnectionClosedException):
        # The look before a text may end before the message does: the next one goes on with it.
        for _ in range(20):
            read(client)
    assert connection.sock is None
    assert tv.hung_up.wait(5)
    assert_stopped_at_the_limit(agent_side)


@pytest.mark.parametrize("flood", [one_frame, fragments])
def test_a_message_too_large_ends_the_opening(
    tv: Tv, agent_side: list[CountedSocket], flood: Callable[[Tv, socket.socket], None]
) -> None:
    tv.after_handshake = lambda connection: flood(tv, connection)
    client = tv.client()
    client.timeout = 5
    with pytest.raises(websocket.WebSocketConnectionClosedException):
        client.open()
    assert tv.hung_up.wait(5)
    assert_stopped_at_the_limit(agent_side)


def test_a_refused_handshake_with_a_large_page_is_cut(
    tv: Tv, agent_side: list[CountedSocket]
) -> None:
    head = f"HTTP/1.1 500 Error\r\nContent-Length: {FLOOD_BYTES}\r\n\r\n".encode()
    tv.handshake = lambda connection: tv.flood(connection, head)
    client = tv.client()
    client.timeout = 5
    with pytest.raises(websocket.WebSocketConnectionClosedException):
        client.open()
    assert tv.hung_up.wait(5)
    assert_stopped_at_the_limit(agent_side)


@pytest.mark.parametrize("read", READERS)
def test_a_message_that_never_ends_does_not_hold_the_reader(tv: Tv, read: Read) -> None:
    def talk(connection: socket.socket) -> None:
        connection.sendall(CONNECTED)
        tv.drip(connection)

    tv.after_handshake = talk
    client = tv.client()
    client.open()
    started = time.monotonic()
    with contextlib.suppress(websocket.WebSocketTimeoutException):
        read(client)
    assert time.monotonic() - started < GIVE_UP_SECONDS


def test_a_first_message_that_never_ends_does_not_hold_the_opening(tv: Tv) -> None:
    tv.after_handshake = tv.drip
    started = time.monotonic()
    with pytest.raises(SamsungAwaitingPermission):
        tv.client().open()
    assert time.monotonic() - started < GIVE_UP_SECONDS


def test_a_handshake_that_never_ends_does_not_hold_the_opening(tv: Tv) -> None:
    tv.handshake = tv.drip
    started = time.monotonic()
    with pytest.raises(websocket.WebSocketTimeoutException):
        tv.client().open()
    assert time.monotonic() - started < GIVE_UP_SECONDS


def test_the_wait_for_the_permission_ends_on_time(tv: Tv) -> None:
    waiting = threading.Event()

    def talk(connection: socket.socket) -> None:
        assert waiting.wait(5)
        tv.drip(connection)

    tv.after_handshake = talk
    client = tv.client()
    client.keep_pending = True
    with pytest.raises(SamsungAwaitingPermission):
        client.open()
    waiting.set()
    started = time.monotonic()
    with pytest.raises(SamsungAwaitingPermission):
        client.resume(TIMEOUT)
    assert time.monotonic() - started < GIVE_UP_SECONDS


def test_giving_up_wakes_the_wait_for_the_permission(
    tv: Tv, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tv_samsung_channel, "SAMSUNG_PERMISSION_SLICE_SECONDS", 30.0)
    client = tv.client()
    client.keep_pending = True
    with pytest.raises(SamsungAwaitingPermission):
        client.open()
    connection = client._pending
    assert connection is not None

    def wait() -> None:
        with contextlib.suppress(Exception):
            client.resume(30)

    waiting = threading.Thread(target=wait, daemon=True)
    waiting.start()
    while not connection.readlock.locked():
        assert waiting.is_alive()
    client.close()
    waiting.join(5)
    assert not waiting.is_alive()
    assert tv.hung_up.wait(5)


def test_closing_wakes_whoever_reads_the_channel(tv: Tv) -> None:
    tv.after_handshake = lambda connection: connection.sendall(CONNECTED)
    client = tv.client()
    client.timeout = 15
    client.open()
    connection = client.connection
    assert connection is not None

    def read() -> None:
        with contextlib.suppress(Exception):
            client.app_list()

    reading = threading.Thread(target=read, daemon=True)
    reading.start()
    while not connection.readlock.locked():
        assert reading.is_alive()
    started = time.monotonic()
    client.close()
    reading.join(5)
    assert not reading.is_alive()
    assert time.monotonic() - started < GIVE_UP_SECONDS
    assert connection.sock is None


async def test_a_lost_channel_is_closed() -> None:
    class Broken(FakeSamsungClient):
        closed = threading.Event()

        def send_key(self, *_args: Any, **_kwargs: Any) -> None:
            raise ConnectionError

        def close(self) -> None:
            super().close()
            self.closed.set()

    client = Broken()
    driver = SamsungTvDriver(
        "192.168.0.11", "token", "UniOver", factory=factory(client), fetch_power=power_on
    )
    await driver.connect()
    with pytest.raises(TvUnreachable):
        await driver.send_key("UP")
    assert await asyncio.to_thread(client.closed.wait, 5)
    await driver.disconnect()
    assert client.closes == 1


def test_a_large_icon_still_arrives(tv: Tv) -> None:
    image = "a" * (LIMIT * 3 // 4)

    def talk(connection: socket.socket) -> None:
        connection.sendall(CONNECTED)
        for _ in range(2):  # the limit is of each message, not of the channel
            connection.sendall(event("ed.apps.icon", data={"imageBase64": image}))

    tv.after_handshake = talk
    client = tv.client()
    client.timeout = 5
    client.open()
    assert client.app_icon("/i.png") == image
    assert client.app_icon("/i.png") == image


def test_a_notice_cut_in_two_is_read_by_the_next_look(tv: Tv) -> None:
    looked = threading.Event()
    notice = event("ms.remote.imeStart")

    def talk(connection: socket.socket) -> None:
        connection.sendall(CONNECTED + notice[:20])
        assert looked.wait(5)
        connection.sendall(notice[20:])

    tv.after_handshake = talk
    client = tv.client()
    client.open()
    assert client.connection is not None
    client._take_notices(client.connection)
    assert client._ime_open is None
    looked.set()
    client._listen(TIMEOUT)
    assert client._ime_open is True
