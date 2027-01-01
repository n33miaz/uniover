"""What a Samsung TV says on the open remote channel.

The TV mixes the answer to a request with notices nobody asked for (somebody else connected, its
keyboard opened). `SamsungMessages` reads both from the same synchronous socket: it returns the
answer and remembers what the notices said about the keyboard. The steps of opening the channel are
in `tv_samsung_channel`; typing stays in `tv_samsung_ws`.

Every channel of the TV reads through `SamsungSocket` and `receive`: a message has a most of bytes
and must be whole before a deadline.
"""

import contextlib
import json
import socket
import threading
import time
from collections.abc import Collection, Iterator
from typing import Any, cast

import websocket
from samsungtvws import SamsungTVWS
from samsungtvws import helper as samsung_helper
from samsungtvws.event import (
    ED_INSTALLED_APP_EVENT,
    IGNORE_EVENTS_AT_STARTUP,
    MS_CHANNEL_CLIENT_CONNECT_EVENT,
    MS_CHANNEL_CLIENT_DISCONNECT_EVENT,
    MS_ERROR_EVENT,
    parse_installed_app,
)
from samsungtvws.remote import ChannelEmitCommand

# O teclado da própria TV: ela avisa quem está conectado quando ele abre, muda e fecha.
MS_IME_START = "ms.remote.imeStart"
MS_IME_UPDATE = "ms.remote.imeUpdate"
MS_IME_END = "ms.remote.imeEnd"
ED_APP_ICON_EVENT = "ed.apps.icon"
# Avisos que podem chegar no meio de uma resposta esperada e não são ela.
PASSING_EVENTS = frozenset(
    {
        *IGNORE_EVENTS_AT_STARTUP,
        MS_CHANNEL_CLIENT_CONNECT_EVENT,
        MS_CHANNEL_CLIENT_DISCONNECT_EVENT,
        MS_IME_START,
        MS_IME_UPDATE,
        MS_IME_END,
        # An icon that came after its wait ended is not the answer to anything else.
        ED_APP_ICON_EVENT,
    }
)
PASSING_EVENTS_MAX = 20
SAMSUNG_TEXT_SLICE_SECONDS = 0.05
# How long an icon is waited for, and how long after being asked it may still come.
SAMSUNG_ICON_SECONDS = 1.0
SAMSUNG_ICON_LATE_SECONDS = 5.0
SAMSUNG_ICON_REQUEST_MAX = 64
SAMSUNG_ICON_CACHE_MAX_BYTES = 4 * 1024 * 1024
# The wait for an icon stops this often to see if a text or the app list wants the channel.
SAMSUNG_ICON_SLICE_SECONDS = 0.05
# What the TV already said is on its way: reading all of it never takes longer than this.
SAMSUNG_NOTICES_SECONDS = 1.0
# The largest answers are an app icon in base64 and the app list, both well under 1 MiB.
SAMSUNG_MESSAGE_MAX_BYTES = 4 * 1024 * 1024


class _LimitedSocket:
    """The socket of a `SamsungSocket`, which gives no byte past the limits of its owner."""

    def __init__(self, sock: socket.socket, owner: SamsungSocket) -> None:
        self._sock, self._owner = sock, owner

    def __getattr__(self, name: str) -> Any:
        return getattr(self._sock, name)

    def recv(self, size: int) -> bytes:
        remaining = self._owner.deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError
        if self._owner.bytes_left <= 0:
            # The library closes the socket on this error: the rest of the message is never read.
            raise websocket.WebSocketConnectionClosedException("mensagem grande demais")
        step = self._sock.gettimeout()
        self._sock.settimeout(remaining if step is None else min(step, remaining))
        try:
            data = self._sock.recv(min(size, self._owner.bytes_left))
        finally:
            self._sock.settimeout(step)
        self._owner.bytes_left -= len(data)
        return data


class SamsungSocket(websocket.WebSocket):
    """The library's WebSocket with limits, from the handshake to the goodbye.

    Its own timeout starts again at every byte that arrives and it takes a message of any size.
    """

    # When the reading under way ends, however much has arrived; `receive` sets it.
    deadline = 0.0
    # Counted across readings: a message may take more than one to arrive whole.
    bytes_left = SAMSUNG_MESSAGE_MAX_BYTES
    _limited: _LimitedSocket | None = None

    # The library assigns `sock` before the handshake, which therefore has the limits too.
    @property
    def sock(self) -> Any:
        return self._limited

    @sock.setter
    def sock(self, sock: socket.socket | None) -> None:
        self._limited = None if sock is None else _LimitedSocket(sock, self)
        if sock is not None:
            self.deadline = time.monotonic() + (sock.gettimeout() or 0)

    def recv(self) -> str | bytes:
        data = super().recv()
        self.bytes_left = SAMSUNG_MESSAGE_MAX_BYTES
        return data

    def close(
        self,
        status: int = websocket.STATUS_NORMAL,
        reason: str | bytes = b"",
        timeout: float | None = 3,
    ) -> None:
        if self.readlock.locked():
            # Another thread still reads: it is woken up, and there is no goodbye to wait for.
            self.abort()  # type: ignore[no-untyped-call]
        self.deadline = time.monotonic() + (timeout or 0)
        super().close(status, reason, timeout)


def receive(connection: websocket.WebSocket, deadline: float) -> str | bytes:
    """The next message; `WebSocketTimeoutException` if it is not whole by `deadline`."""
    # `open` makes every connection of the TV one of these.
    cast(SamsungSocket, connection).deadline = deadline
    return connection.recv()


def _icon_size(image: str) -> int:
    """The bytes a kept icon holds: only ASCII is ever kept, one byte per character."""
    return len(image)


class SamsungMessages(SamsungTVWS):
    """The library's client plus the reading of answers and keyboard notices."""

    # O teclado da TV nesta conexão: aberto, fechado ou (`None`) a TV ainda não disse.
    _ime_open: bool | None = None
    # A TV disse um erro que nenhum texto contou ainda. Ela não diz de qual pedido ele é.
    _refused = False

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        # Who reads the channel, and who waits to: the icons give way to everybody else.
        self._turn = threading.Lock()
        self._ahead: list[None] = []
        # The app list changes the cache while the icon thread uses it. Never held on the network.
        self._cache = threading.Lock()
        # The icons that arrived (empty when the TV has none), by the path they were asked with.
        self._icons: dict[str, str] = {}
        self._icon_paths: set[str] = set()
        self._icon_requests: dict[str, float] = {}
        self._icon_cache_bytes = 0
        self._icon_catalog: set[str] | None = None
        # The icon whose caller is waiting: never dropped to make room for another.
        self._icon_wanted: str | None = None
        # The request whose answer has not come, and when it was made.
        self._icon_asked: str | None = None
        self._icon_asked_at = 0.0
        # This TV says in the answer which icon it is.
        self._icons_named = False

    def _remember_icon_request(self, icon_path: str) -> None:
        with self._cache:
            self._remember_locked(icon_path)

    def _remember_locked(self, icon_path: str) -> None:
        now = time.monotonic()
        expired = [
            path
            for path, asked_at in self._icon_requests.items()
            if now - asked_at > SAMSUNG_ICON_LATE_SECONDS
        ]
        for path in expired:
            self._forget_request(path)
        self._icon_requests[icon_path] = now
        self._icon_paths.add(icon_path)
        while len(self._icon_paths) > SAMSUNG_ICON_REQUEST_MAX:
            oldest = min(self._icon_requests, key=lambda path: self._icon_requests[path])
            self._forget_request(oldest)

    def _forget_request(self, icon_path: str) -> None:
        self._icon_requests.pop(icon_path, None)
        self._icon_paths.discard(icon_path)

    def icon_catalog(self, icon_paths: Collection[str]) -> None:
        """The icons of the last list: nothing is kept or accepted for any other."""
        catalog = set(icon_paths)
        with self._cache:
            self._icon_catalog = catalog
            for path in list(self._icon_paths):
                if path not in catalog:
                    self._forget_request(path)
            for path in list(self._icons):
                if path not in catalog:
                    self._drop_icon(path)

    @contextlib.contextmanager
    def before_icons(self) -> Iterator[None]:
        """Takes the channel; the wait for an icon under way ends within one slice."""
        self._ahead.append(None)
        with self._turn:
            self._ahead.pop()
            yield

    def app_icon(self, icon_path: str) -> str | None:
        """The icon in base64, empty if the TV has none; `None` if the answer has not come.

        An answer that does not say which icon it is belongs to the last request. So the next one
        is only made once the answer can no longer come, and a late one is kept for its own app.
        """
        if not self._turn.acquire(timeout=SAMSUNG_ICON_SECONDS):
            return None
        self._icon_wanted = icon_path
        try:
            if self._icon_asked is not None and not self._icons_named:
                self._await_icon(self._icon_asked, self._icon_asked_at + SAMSUNG_ICON_LATE_SECONDS)
            # Sent straight on the connection: the library would open a closed channel, and the TV
            # could then show "Allow" with nobody asking.
            connection = self.connection
            if icon_path not in self._icons and connection is not None and not self._ahead:
                with self._cache:
                    if self._icon_catalog is not None and icon_path not in self._icon_catalog:
                        return None
                    self._icon_asked, self._icon_asked_at = icon_path, time.monotonic()
                    self._remember_locked(icon_path)
                params = {
                    "event": ED_APP_ICON_EVENT,
                    "to": "host",
                    "data": {"iconPath": icon_path},
                }
                connection.send(json.dumps({"method": "ms.channel.emit", "params": params}))
                self._await_icon(icon_path, self._icon_asked_at + SAMSUNG_ICON_SECONDS)
            with self._cache:
                image = self._icons.get(icon_path)
                self._drop_icon(icon_path)
            return image
        finally:
            self._icon_wanted = None
            self._turn.release()

    def _await_icon(self, icon_path: str, deadline: float) -> None:
        while icon_path not in self._icons and not self._ahead and self.connection is not None:
            now = time.monotonic()
            if now >= deadline:
                return
            with contextlib.suppress(websocket.WebSocketTimeoutException):
                data = receive(self.connection, min(deadline, now + SAMSUNG_ICON_SLICE_SECONDS))
                self._note_event(samsung_helper.process_api_response(data))

    def _note_icon(self, data: object) -> None:
        with self._cache:
            self._note_icon_locked(data)

    def _note_icon_locked(self, data: object) -> None:
        if not isinstance(data, dict):
            return
        path = data.get("iconPath")
        now = time.monotonic()
        if isinstance(path, str):
            if not self._valid_icon_reply(path, now):
                return
            self._icons_named = True
        else:
            path = self._icon_asked
            if path is None or not self._valid_icon_reply(path, now, asked=True):
                return
        if path == self._icon_asked:
            self._icon_asked = None
        image = data.get("imageBase64")
        self._keep_icon(path, image if isinstance(image, str) else "")

    def _keep_icon(self, path: str, image: str) -> None:
        # Base64 is ASCII.
        if not image.isascii() or _icon_size(image) > SAMSUNG_ICON_CACHE_MAX_BYTES:
            return
        self._drop_icon(path)
        # The oldest ones make room: an app that is never asked again must not fill the cache.
        for kept in list(self._icons):
            if self._icon_cache_bytes + _icon_size(image) <= SAMSUNG_ICON_CACHE_MAX_BYTES:
                break
            if kept != self._icon_wanted:
                self._drop_icon(kept)
                self._forget_request(kept)
        if self._icon_cache_bytes + _icon_size(image) > SAMSUNG_ICON_CACHE_MAX_BYTES:
            return
        self._icons[path] = image
        self._icon_cache_bytes += _icon_size(image)

    def _valid_icon_reply(self, path: str, now: float, asked: bool = False) -> bool:
        if path not in self._icon_paths or path not in self._icon_requests:
            return False
        elapsed = now - (self._icon_asked_at if asked else self._icon_requests[path])
        if elapsed > SAMSUNG_ICON_LATE_SECONDS:
            return False
        return self._icon_catalog is None or path in self._icon_catalog

    def _drop_icon(self, path: str) -> None:
        image = self._icons.pop(path, None)
        if image is not None:
            self._icon_cache_bytes -= _icon_size(image)

    def app_list(self) -> list[dict[str, Any]] | None:
        """Igual à da biblioteca, mas um aviso do teclado da TV na fila não vira "sem lista"."""
        with self.before_icons():
            self._ws_send(ChannelEmitCommand.get_installed_app())
            response = self._answer()
        if response.get("event") != ED_INSTALLED_APP_EVENT:
            return None
        return parse_installed_app(response)

    def _answer(self) -> dict[str, Any]:
        """A próxima mensagem da TV que não é só um aviso de passagem."""
        assert self.connection is not None  # noqa: S101 - quem chama acabou de enviar por ela
        response: dict[str, Any] = {}
        deadline = time.monotonic() + float(self.timeout or 0)
        for _ in range(PASSING_EVENTS_MAX):
            response = samsung_helper.process_api_response(receive(self.connection, deadline))
            self._note_event(response)
            if response.get("event") not in PASSING_EVENTS:
                break
        return response

    def _listen(self, seconds: float) -> None:
        """Lê o que a TV já mandou e espera até `seconds` por notícia do teclado dela."""
        connection = self.connection
        assert connection is not None  # noqa: S101 - conferido por `send_text`
        deadline = time.monotonic() + seconds
        connection.settimeout(SAMSUNG_TEXT_SLICE_SECONDS)
        try:
            for _ in range(PASSING_EVENTS_MAX + int(seconds / SAMSUNG_TEXT_SLICE_SECONDS)):
                try:
                    data = receive(connection, deadline + SAMSUNG_NOTICES_SECONDS)
                except websocket.WebSocketTimeoutException:
                    if time.monotonic() >= deadline:
                        return
                    continue
                self._note_event(samsung_helper.process_api_response(data))
                if seconds and (self._ime_open is not None or self._refused):
                    return
        finally:
            connection.settimeout(self.timeout)

    def _note_event(self, response: dict[str, Any]) -> None:
        # O conteúdo do `imeUpdate` é o que está no campo: nunca é guardado nem registrado.
        event = response.get("event")
        if event in {MS_IME_START, MS_IME_UPDATE}:
            self._ime_open = True
        elif event == MS_IME_END:
            self._ime_open = False
        elif event == MS_ERROR_EVENT:
            self._refused = True
        elif event == ED_APP_ICON_EVENT:
            self._note_icon(response.get("data"))
