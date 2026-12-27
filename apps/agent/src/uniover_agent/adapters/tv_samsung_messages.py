"""What a Samsung TV says on the open remote channel.

The TV mixes the answer to a request with notices nobody asked for (somebody else connected, its
keyboard opened). `SamsungMessages` reads both from the same synchronous socket: it returns the
answer and remembers what the notices said about the keyboard. The steps of opening the channel are
in `tv_samsung_channel`; typing stays in `tv_samsung_ws`.

Every channel of the TV reads through `SamsungSocket` and `receive`: a message has a most of bytes
and must be whole before a deadline.
"""

import socket
import time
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
# Avisos que podem chegar no meio de uma resposta esperada e não são ela.
PASSING_EVENTS = frozenset(
    {
        *IGNORE_EVENTS_AT_STARTUP,
        MS_CHANNEL_CLIENT_CONNECT_EVENT,
        MS_CHANNEL_CLIENT_DISCONNECT_EVENT,
        MS_IME_START,
        MS_IME_UPDATE,
        MS_IME_END,
    }
)
PASSING_EVENTS_MAX = 20
SAMSUNG_TEXT_SLICE_SECONDS = 0.05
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


class SamsungMessages(SamsungTVWS):
    """The library's client plus the reading of answers and keyboard notices."""

    # O teclado da TV nesta conexão: aberto, fechado ou (`None`) a TV ainda não disse.
    _ime_open: bool | None = None
    # A TV disse um erro que nenhum texto contou ainda. Ela não diz de qual pedido ele é.
    _refused = False

    def app_icon(self, icon_path: str) -> str | None:
        # A resposta vem no mesmo socket síncrono usado pelo `app_list`; não iniciamos o loop de
        # eventos porque o driver mantém a conexão quente e faz as chamadas numa thread.
        self._ws_send(
            {
                "method": "ms.channel.emit",
                "params": {
                    "event": "ed.apps.icon",
                    "to": "host",
                    "data": {"iconPath": icon_path},
                },
            }
        )
        if self.connection is None:
            return None
        try:
            response = self._answer()
        except Exception:
            return None
        if response.get("event") != "ed.apps.icon":
            return None
        data = response.get("data")
        if not isinstance(data, dict):
            return None
        image = data.get("imageBase64")
        return image if isinstance(image, str) and image else None

    def app_list(self) -> list[dict[str, Any]] | None:
        """Igual à da biblioteca, mas um aviso do teclado da TV na fila não vira "sem lista"."""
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
