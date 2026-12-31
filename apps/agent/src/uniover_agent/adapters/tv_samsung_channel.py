"""The steps of opening the Samsung TV remote channel.

`SamsungChannel` checks the certificate before the token goes out, waits for the "Allow" on the TV
and lets go of the connection when whoever was opening it gave up. `open` itself, which calls these
steps, and typing stay in `tv_samsung_ws`; what the TV says on the open channel is in
`tv_samsung_messages`.
"""

import contextlib
import socket
import ssl
import time
from collections.abc import Callable
from typing import Any

import websocket
from samsungtvws import exceptions as samsung_exceptions
from samsungtvws import helper as samsung_helper
from samsungtvws.event import (
    IGNORE_EVENTS_AT_STARTUP,
    MS_CHANNEL_CONNECT_EVENT,
    MS_CHANNEL_UNAUTHORIZED,
)

from uniover_agent.adapters.tv_samsung_messages import SamsungMessages, receive
from uniover_agent.adapters.tv_samsung_pin import (
    SamsungCertificateMismatch,
    SamsungPin,
    open_samsung_tls,
)
from uniover_agent.adapters.tv_samsung_steps import OpenSteps

# De quanto em quanto tempo a espera do aceite confere se ainda interessa a alguém.
SAMSUNG_PERMISSION_SLICE_SECONDS = 1.0


class SamsungAwaitingPermission(Exception):  # noqa: N818
    """A TV atendeu o WebSocket mas não concluiu a conexão: espera alguém aceitar o aviso.

    Sem esta distinção a espera do aviso é indistinguível de uma TV lenta (as duas estouram o tempo
    do soquete), e a abertura seguinte faria a TV mostrar o aviso outra vez.

    `resume` segue esperando na MESMA conexão (a do aviso que está na tela) por tantos segundos:
    fechá-la jogaria fora o "Permitir" de quem demora mais que o tempo do soquete.
    """

    def __init__(self, resume: Callable[[float], None] | None = None) -> None:
        super().__init__()
        self.resume = resume


class SamsungChannel(SamsungMessages):
    """The connection until the TV accepts it, or until the opening is given up."""

    # The certificate the TV must show before the token is sent; `None` turns the check off.
    pin: SamsungPin | None = None
    # Pairing goes on without the token on a TV that shows another certificate: it asks "Allow".
    pair_without_token = False
    # Where the duration of each step of `open` goes; the driver gives one to each opening.
    steps: OpenSteps | None = None
    _certificate: str | None = None
    _opening: websocket.WebSocket | None = None
    _pending: websocket.WebSocket | None = None
    _abandoned = False

    def _checked_socket(self, pin: SamsungPin) -> ssl.SSLSocket:
        """The connection the WebSocket starts on, once the token may go to who answered it."""
        steps = self.steps or OpenSteps()
        secure, self._certificate = open_samsung_tls(self.host, self.port, self.timeout, steps)
        try:
            with steps.measure("certificado"):
                allowed = not self.token or pin.allows(self._certificate)
            if not allowed:
                if not self.pair_without_token:
                    raise SamsungCertificateMismatch
                self.token = None
        except BaseException:
            secure.close()
            raise
        return secure

    def resume(self, seconds: float) -> None:
        """Segue esperando o aceite na conexão do aviso; volta com ela aberta ou levanta."""
        # `close()` acorda por `_opening` quem lê aqui.
        self._opening, self._pending = self._pending, None
        connection = self._opening
        if connection is None:
            raise SamsungAwaitingPermission
        deadline = time.monotonic() + seconds
        try:
            while True:
                # Fatias curtas: `close()` pode chegar entre um `recv` e outro.
                remaining = deadline - time.monotonic()
                if self._abandoned or remaining <= 0:
                    raise SamsungAwaitingPermission
                slice_seconds = min(SAMSUNG_PERMISSION_SLICE_SECONDS, remaining)
                connection.settimeout(slice_seconds)
                with contextlib.suppress(SamsungAwaitingPermission):
                    self._await_connect(connection, time.monotonic() + slice_seconds)
                    break
        except BaseException:
            connection.close()
            raise
        finally:
            self._opening = None
        # A sessão segue nesta conexão: o tempo dela volta a ser o do controle, não o da fatia.
        connection.settimeout(self.timeout)
        self.connection = connection

    def close(self) -> None:
        self._abandoned = True
        opening = getattr(self._opening, "sock", None)
        if opening is not None:
            # Acorda o `recv` da outra thread: sem isso ela seguraria o fim do processo.
            with contextlib.suppress(OSError):
                opening.shutdown(socket.SHUT_RDWR)
        pending, self._pending = self._pending, None
        if pending is not None:
            pending.close()
        super().close()

    def _await_connect(self, connection: websocket.WebSocket, deadline: float) -> None:
        """Lê até a TV aceitar o canal; outros avisos dela não esticam o prazo."""
        event: str | None = None
        response: dict[str, Any] = {}
        while event is None or event in IGNORE_EVENTS_AT_STARTUP:
            if event is not None:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise SamsungAwaitingPermission
                connection.settimeout(remaining)
            try:
                data = receive(connection, deadline)
            except websocket.WebSocketTimeoutException:
                raise SamsungAwaitingPermission from None
            response = samsung_helper.process_api_response(data)
            event = response.get("event", "*")
            self._websocket_event(event, response)
        if event == MS_CHANNEL_UNAUTHORIZED:
            raise samsung_exceptions.UnauthorizedError(response)
        if event != MS_CHANNEL_CONNECT_EVENT:
            raise samsung_exceptions.ConnectionFailure(response)
        if self.pin is not None:
            self.pin.accepted = self._certificate
        self._check_for_token(response)
