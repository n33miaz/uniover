"""The Samsung TV remote channel client: the library extension that opens it and types on it.

`open` keeps a pending "Allow" prompt apart from a slow TV, using the steps in
`tv_samsung_channel`; `send_text` writes on the keyboard the TV has open.
"""

import base64
import json
import ssl
import time
from typing import Any, Literal

import websocket

from uniover_agent.adapters.tv_samsung_channel import SamsungAwaitingPermission, SamsungChannel

# Quanto se espera a TV dar sinal do campo quando não se sabe se o teclado dela está aberto.
SAMSUNG_TEXT_ANSWER_SECONDS = 1.0
# `closed`: o teclado da TV está fechado e nada foi enviado; `unconfirmed`: enviado sem sinal dela.
TextOutcome = Literal["sent", "closed", "unconfirmed", "refused"]


class _SamsungTvWs(SamsungChannel):
    """Extensão da biblioteca: o evento EDEN de ícones e a abertura que separa o aviso pendente."""

    # Só o driver da sessão guarda a conexão do aviso; o pareamento já espera o tempo inteiro.
    keep_pending = False
    # O aperto de mão do WebSocket passou: a partir daqui a TV pode ter mostrado o aviso.
    reached = False
    _text_announced = False

    def open(self) -> websocket.WebSocket:
        """Igual à da biblioteca (2.7.2), mas o tempo esgotado **depois** do aperto de mão do
        WebSocket vira `SamsungAwaitingPermission`: a TV está viva e espera o aceite."""
        if self.connection:
            return self.connection
        # No redirects on a checked connection: they would open another one, which nobody checked.
        checked: dict[str, Any] = (
            {"socket": self._checked_socket(self.pin), "redirect_limit": 0} if self.pin else {}
        )
        url = self._format_websocket_url(self.endpoint)
        sslopt = {"cert_reqs": ssl.CERT_NONE} if self._is_ssl_connection() else {}
        connection = websocket.create_connection(
            url, self.timeout, sslopt=sslopt, connection="Connection: Upgrade", **checked
        )
        if self._abandoned:
            # Quem abria desistiu antes do aperto de mão: a conexão não pode ficar com a TV.
            connection.close()
            raise ConnectionAbortedError("quem abria o canal desistiu")
        self.reached = True
        self._opening = connection
        try:
            self._await_connect(connection, time.monotonic() + float(self.timeout or 0))
            if self._abandoned:
                raise ConnectionAbortedError("quem abria o canal desistiu")
        except SamsungAwaitingPermission:
            if not self.keep_pending or self._abandoned:
                connection.close()
                raise
            self._pending = connection
            raise SamsungAwaitingPermission(self.resume) from None
        except BaseException:
            connection.close()
            raise
        finally:
            self._opening = None
        self.connection = connection
        return connection

    def send_text(self, text: str) -> TextOutcome:
        """O campo aberto no teclado da TV passa a ter este texto (vazio o limpa)."""
        if self.connection is None:
            raise ConnectionError("o canal da TV Samsung não está aberto")
        self._refused = False
        self._listen(0.0)
        if self._ime_open is False:
            return "closed"
        if not self._text_announced:
            # Alguns modelos só aceitam o texto depois deste aviso.
            self._send_private(
                "ms.channel.emit", {"event": "custom.remote.textReceived", "to": "broadcast"}
            )
            self._text_announced = True
        self._send_private(
            "ms.remote.control",
            {
                "Cmd": base64.b64encode(text.encode("utf-8")).decode("ascii"),
                "DataOfCmd": "base64",
                "TypeOfRemote": "SendInputString",
            },
        )
        # Teclado aberto antes desta conexão: nem todo modelo o anuncia, então a resposta decide.
        self._listen(0.0 if self._ime_open else SAMSUNG_TEXT_ANSWER_SECONDS)
        if self._refused:
            return "refused"
        return self._outcome()

    def _outcome(self) -> TextOutcome:
        if self._ime_open is None:
            return "unconfirmed"
        return "sent" if self._ime_open else "closed"

    def _send_private(self, method: str, params: dict[str, Any]) -> None:
        # Direto no soquete: o registro de depuração da biblioteca escreveria o que se digita.
        assert self.connection is not None  # noqa: S101 - conferido por `send_text`
        self.connection.send(json.dumps({"method": method, "params": params}))
