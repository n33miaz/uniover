"""The Samsung TV remote channel client: the library extension that opens it and types on it.

`open` keeps a pending "Allow" prompt apart from a slow TV, using the steps in
`tv_samsung_channel`; `send_text` writes on the keyboard the TV has open.
"""

import base64
import json
import ssl
import time
from typing import Any, Literal
from urllib.parse import quote

import websocket
from samsungtvws import helper as samsung_helper

from uniover_agent.adapters.tv_samsung_channel import SamsungAwaitingPermission, SamsungChannel
from uniover_agent.adapters.tv_samsung_messages import (
    PASSING_EVENTS_MAX,
    SAMSUNG_NOTICES_SECONDS,
    SamsungSocket,
    receive,
)
from uniover_agent.adapters.tv_samsung_steps import OpenSteps

# Antes de enviar só se lê o que a TV já mandou: esperar por notícia aqui atrasaria todo texto. O
# mínimo que ainda é uma leitura com tempo (zero faria a biblioteca ler sem esperar o quadro).
SAMSUNG_TEXT_LOOK_SECONDS = 0.001
# Quanto se espera a TV dar sinal do campo quando não se sabe se o teclado dela está aberto. Só no
# primeiro texto de cada conexão: a TV que não falou nele pode nunca falar.
SAMSUNG_TEXT_ANSWER_SECONDS = 1.0
# `closed`: o teclado da TV está fechado e nada foi enviado; `unconfirmed`: enviado sem sinal dela.
TextOutcome = Literal["sent", "closed", "unconfirmed", "refused"]


class _SamsungTvWs(SamsungChannel):
    """Extensão da biblioteca: o evento EDEN de ícones e a abertura que separa o aviso pendente."""

    # Só o driver da sessão guarda a conexão do aviso; o pareamento já espera o tempo inteiro.
    keep_pending = False
    # O aperto de mão do WebSocket passou: a partir daqui a TV pode ter mostrado o aviso.
    reached = False
    # O aviso que vem antes do primeiro texto já saiu: esta conexão já digitou.
    _text_announced = False

    def _get_token(self) -> str | None:
        """It goes into the address: a token that came from the phone may carry any character."""
        return quote(self.token, safe="") if self.token else self.token

    def open(self) -> websocket.WebSocket:
        """Igual à da biblioteca (2.7.2), mas o tempo esgotado **depois** do aperto de mão do
        WebSocket vira `SamsungAwaitingPermission`: a TV está viva e espera o aceite."""
        if self.connection:
            return self.connection
        steps = self.steps or OpenSteps()
        # No redirects on a checked connection: they would open another one, which nobody checked.
        checked: dict[str, Any] = (
            {"socket": self._checked_socket(self.pin), "redirect_limit": 0} if self.pin else {}
        )
        url = self._format_websocket_url(self.endpoint)
        sslopt = {"cert_reqs": ssl.CERT_NONE} if self._is_ssl_connection() else {}
        # Sem a conferência do certificado, a biblioteca faz TCP, TLS e o WebSocket de uma vez.
        with steps.measure("websocket" if checked else "tcp+tls+websocket"):
            connection = websocket.create_connection(
                url,
                self.timeout,
                SamsungSocket,
                sslopt=sslopt,
                connection="Connection: Upgrade",
                # Rede local: o proxy das variáveis do ambiente não chega à TV.
                http_no_proxy=[self.host],
                **checked,
            )
        if self._abandoned:
            # Quem abria desistiu antes do aperto de mão: a conexão não pode ficar com a TV.
            connection.close()
            raise ConnectionAbortedError("quem abria o canal desistiu")
        self.reached = True
        self._opening = connection
        try:
            with steps.measure("aceite"):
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
        with self.before_icons():
            return self._type(text, self.connection)

    def _type(self, text: str, connection: websocket.WebSocket) -> TextOutcome:
        self._take_notices(connection)
        first = not self._text_announced
        # Antes do primeiro texto, um erro da TV é de outro pedido. Depois, pode ser a recusa de um
        # texto cuja resposta já não era esperada: este a conta, mesmo com o teclado já fechado.
        late_refusal = self._refused and not first
        self._refused = False
        if self._ime_open is False:
            return "refused" if late_refusal else "closed"
        if first:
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
        self._listen(SAMSUNG_TEXT_ANSWER_SECONDS if first and not self._ime_open else 0.0)
        if self._refused or late_refusal:
            self._refused = False
            return "refused"
        return self._outcome()

    def _take_notices(self, connection: websocket.WebSocket) -> None:
        """O que a TV já disse do teclado dela, sem esperar por mais."""
        deadline = time.monotonic() + SAMSUNG_NOTICES_SECONDS
        connection.settimeout(SAMSUNG_TEXT_LOOK_SECONDS)
        try:
            for _ in range(PASSING_EVENTS_MAX):
                data = receive(connection, deadline)
                self._note_event(samsung_helper.process_api_response(data))
        except websocket.WebSocketTimeoutException:
            pass
        finally:
            connection.settimeout(self.timeout)

    def _outcome(self) -> TextOutcome:
        if self._ime_open is None:
            return "unconfirmed"
        return "sent" if self._ime_open else "closed"

    def _send_private(self, method: str, params: dict[str, Any]) -> None:
        # Direto no soquete: o registro de depuração da biblioteca escreveria o que se digita.
        assert self.connection is not None  # noqa: S101 - conferido por `send_text`
        self.connection.send(json.dumps({"method": method, "params": params}))
