"""Transporte WebSocket (biblioteca `websockets`): o agente disca para a API, nunca abre porta."""

import asyncio
import copy
import json
import logging
import socket
from collections.abc import AsyncIterator, Callable
from functools import partial
from typing import Any, Final
from urllib.parse import urlsplit, urlunsplit

from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import (
    ConnectionClosed,
    InvalidHandshake,
    InvalidStatus,
    WebSocketException,
)
from websockets.frames import Close

from uniover_agent.adapters.api_reach import ApiReach, shared_api_reach
from uniover_agent.adapters.cloud_link_thread import CloudLinkThread, ThreadedConnection
from uniover_agent.adapters.network_presence import read_network_presence
from uniover_agent.adapters.ssl_contexts import ssl_contexts
from uniover_agent.core.net_status import (
    UNKNOWN_PRESENCE,
    NetworkPresence,
    OpenFailure,
    failure_of_errno,
)
from uniover_agent.ports import (
    ConnectionReplaced,
    CredentialRejected,
    HandoverRequested,
    HandoverUnsupported,
    PolicyViolation,
    ServerRestarting,
    ServerRestartNow,
    Transport,
    TransportError,
)

_log = logging.getLogger(__name__)

# Igual ao limite do servidor: mensagem maior fecha a conexão com 1009.
MAX_MESSAGE_BYTES: Final = 64 * 1024
PING_INTERVAL_SECONDS: Final = 20.0
# Com o trabalho síncrono fora do laço, o prazo padrão volta a detectar um canal morto rapidamente.
PING_TIMEOUT_SECONDS: Final = 20.0
# A API dormindo (Render grátis) acorda em até ~1 minuto: a abertura espera 105 s e, se não deu, o
# laço tenta de novo (com espera crescente) em vez de deixar o agente fora do ar por minutos. O
# prazo do laço de conexão (`CONNECT_TIMEOUT_SECONDS`, 120 s) é a segunda barreira, acima deste.
OPEN_TIMEOUT_SECONDS: Final = 105.0
# Com IPv6 e IPv4 (ou várias placas), a tentativa seguinte começa depois deste atraso em vez de
# esperar a anterior estourar (RFC 8305): um endereço numa rota morta não segura a abertura.
HAPPY_EYEBALLS_DELAY_SECONDS: Final = 0.25

_REPLACED_REASON: Final = "replaced"
_HANDOVER_REASON: Final = "handover"
# A versão nova da passagem sem queda conecta numa rota PRÓPRIA (`<canal>/handover`) e é, ali,
# CANDIDATA a assumir a conexão: até o `hello` dela dizer `handover`, a API a deixa fora do
# roteamento e não fecha a velha. Rota, e não cabeçalho, porque uma API que não conhece a passagem
# (a instância anterior, numa troca em andamento) ignora um cabeçalho e trataria a candidata como
# conexão comum, substituindo a que serve; uma rota que ela não tem responde 404 e ninguém sai.
HANDOVER_PATH: Final = "/handover"
_REVOKED_REASON: Final = "revoked"
# Códigos que a API usa depois do upgrade: 4403 revogação, 4409 substituição, 4411 reinício.
_REPLACED_CLOSE_CODE: Final = 4409
_HANDOVER_CLOSE_CODE: Final = 4410
# Códigos de aplicação que a API usa para recusa de credencial depois do upgrade.
_CREDENTIAL_CLOSE_CODES: Final = frozenset({4401, 4403})
_CREDENTIAL_STATUS: Final = frozenset({401, 403})
_NOT_FOUND_STATUS: Final = 404
_SERVER_ERROR_STATUS: Final = 500
# 4411 "server-restart": a API que vai parar manda reconectar já (a API só o envia a quem declarou
# `transport.restart.v1`). Tem a volta mais curta de todas.
_SERVER_RESTART_REASON: Final = "server-restart"
_SERVER_RESTART_CLOSE_CODE: Final = 4411
# 1001 (indo embora) e 1012 (reinício do serviço): o servidor está trocando de instância.
_RESTART_CLOSE_CODES: Final = frozenset({1001, 1012})
# 1008: a API fechou por violação de política (recusou mensagens demais desta conexão).
POLICY_VIOLATION_CODE: Final = 1008


def build_ws_url(api_url: str, agent_id: str) -> str:
    """Troca o esquema (https->wss, http->ws) e aponta para o canal do agente."""
    parts = urlsplit(api_url)
    scheme = "wss" if parts.scheme == "https" else "ws"
    path = f"{parts.path.rstrip('/')}/api/v1/devices/agents/{agent_id}/ws"
    return urlunsplit((scheme, parts.netloc, path, "", ""))


def build_presence_url(api_url: str, agent_id: str) -> str:
    """A rota do serviço de presença (ADR 0025): o mesmo transporte, fora do canal do agente."""
    parts = urlsplit(api_url)
    scheme = "wss" if parts.scheme == "https" else "ws"
    path = f"{parts.path.rstrip('/')}/api/v1/devices/agents/{agent_id}/presence"
    return urlunsplit((scheme, parts.netloc, path, "", ""))


def candidate_url(url: str) -> str:
    """O endereço da rota da candidata da passagem, a partir do canal comum."""
    parts = urlsplit(url)
    path = f"{parts.path.rstrip('/')}{HANDOVER_PATH}"
    return urlunsplit((parts.scheme, parts.netloc, path, parts.query, parts.fragment))


def open_failure_of(exc: BaseException) -> OpenFailure:
    """O tipo de falha da abertura do canal, para dizer se a culpa é da internet ou da API."""
    if isinstance(exc, socket.gaierror):
        return "dns"
    if isinstance(exc, InvalidStatus):
        return "server" if exc.response.status_code >= _SERVER_ERROR_STATUS else "other"
    if isinstance(exc, InvalidHandshake):
        # Alguém respondeu, mas não com um WebSocket (página de erro do provedor, por exemplo).
        return "server"
    if isinstance(exc, TimeoutError | ConnectionError):
        return "other"  # API acordando, conexão derrubada: não dá para afirmar nada
    if isinstance(exc, OSError):
        return failure_of_errno(getattr(exc, "winerror", None) or exc.errno)
    return "other"


def _close_outcome(close: Close | None) -> Exception | None:  # noqa: PLR0911 - um retorno por código
    """Traduz o fechamento recebido do servidor: revogação e `replaced` têm tratamento próprio."""
    if close is None:
        return None
    reason = close.reason.strip().lower()
    if reason == _HANDOVER_REASON or close.code == _HANDOVER_CLOSE_CODE:
        return HandoverRequested("uma versão nova assumiu a conexão")
    if reason == _REPLACED_REASON or close.code == _REPLACED_CLOSE_CODE:
        return ConnectionReplaced("outra conexão do mesmo agente assumiu")
    if reason == _REVOKED_REASON or close.code in _CREDENTIAL_CLOSE_CODES:
        return CredentialRejected("o servidor encerrou por revogação da credencial")
    if close.code == _SERVER_RESTART_CLOSE_CODE or reason == _SERVER_RESTART_REASON:
        return ServerRestartNow("a API vai parar e pediu para reconectar já")
    if close.code in _RESTART_CLOSE_CODES:
        detail = f"código {close.code}"
        if close.reason:
            detail += f", motivo {close.reason!r}"
        return ServerRestarting(detail)
    if close.code == POLICY_VIOLATION_CODE:
        detail = f"código {close.code}"
        if close.reason:
            detail += f", motivo {close.reason!r}"
        return PolicyViolation(detail)
    return None


class WebSocketTransport:
    """Implementa a porta `Transport` por WebSocket.

    O token vem de `token_provider` a cada conexão (lido do cofre) e só vai no cabeçalho
    `Authorization` do upgrade: nunca em URL, log ou mensagem de erro.
    """

    def __init__(  # noqa: PLR0913 - opções do canal, todas com padrão
        self,
        url: str,
        token_provider: Callable[[], str | None],
        *,
        user_agent: str = "uniover-agent",
        open_timeout: float = OPEN_TIMEOUT_SECONDS,
        ping_interval: float = PING_INTERVAL_SECONDS,
        ping_timeout: float = PING_TIMEOUT_SECONDS,
        handover_candidate: Callable[[], bool] | None = None,
        reach: ApiReach | None = None,
    ) -> None:
        if url.startswith("ws://"):
            _log.warning("canal sem criptografia (ws://); só para desenvolvimento")
        elif not url.startswith("wss://"):
            raise ValueError(
                "a URL do canal precisa começar com wss:// (ou ws:// em desenvolvimento)"
            )
        self._url = url
        self._token_provider = token_provider
        self._user_agent = user_agent
        self._open_timeout = open_timeout
        self._ping_interval = ping_interval
        self._ping_timeout = ping_timeout
        # Verdadeiro até a API confirmar a promoção: toda conexão da versão nova até lá é candidata
        # (rota própria), e nenhuma delas substitui a antiga por engano.
        self._handover_candidate = handover_candidate
        # Onde fica o motivo da última abertura que falhou (a bandeja o lê na queda).
        self._reach = reach or shared_api_reach()
        self._ws: ClientConnection | ThreadedConnection | None = None
        # Com ela, a conexão é lida fora do laço de quem usa o transporte (ver `read_on`).
        self._link_thread: CloudLinkThread | None = None
        # O código com que o servidor fechou a última conexão (`None`: ainda aberta, ou caiu sem
        # quadro de fechamento). Quem monta o agente o lê ao saber da queda.
        self.last_close_code: int | None = None
        # Na troca de conexão: a anterior, ainda aberta, e os ids que chegaram pela atual desde
        # então (a resposta de um comando volta pela conexão que o trouxe).
        self._leaving: WebSocketTransport | None = None
        self._seen: set[str] | None = None

    def read_on(self, thread: CloudLinkThread) -> None:
        """As próximas conexões (e as candidatas) vivem em `thread`, já iniciada."""
        self._link_thread = thread

    def candidate(self) -> WebSocketTransport:
        """Uma conexão a mais para o mesmo agente, na rota da candidata; não toca na atual."""
        other = copy.copy(self)
        other._ws = other._leaving = None
        other._handover_candidate = lambda: True
        # Uma tentativa que falha não é queda: a bandeja não pode lê-la como tal.
        other._reach = ApiReach()
        other._seen = set()
        return other

    def adopt(self, candidate: Transport) -> WebSocketTransport:
        """Troca de conexão com `candidate`, que passa a guardar a anterior, ainda aberta."""
        if not isinstance(candidate, WebSocketTransport):
            raise TypeError("a candidata precisa vir de `candidate()`")
        self._ws, candidate._ws = candidate._ws, self._ws
        self._seen, candidate._seen = candidate._seen, None
        self._leaving = candidate
        return candidate

    @property
    def connected(self) -> bool:
        return self._ws is not None

    async def connect(self) -> None:
        try:
            token = self._token_provider()
            if not token:
                raise CredentialRejected("não há token de dispositivo no cofre")
            headers = {"Authorization": f"Bearer {token}"}
            candidate = self._handover_candidate is not None and self._handover_candidate()
            url = candidate_url(self._url) if candidate else self._url
            self.last_close_code = None
            # O contexto TLS sai pronto de uma thread: criá-lo no laço a cada reconexão o travava.
            tls = await ssl_contexts.verified() if self._url.startswith("wss:") else None
        except BaseException:
            # A tentativa nem chegou à rede: o motivo da anterior já não vale.
            self._reach.forget()
            raise
        try:
            # Sem endereço local nem placa escolhida: a rota é a do sistema na hora da abertura,
            # então, se a rota padrão trocou de placa (cabo sem internet, ponto de acesso do
            # celular), a reconexão já sai pela placa nova.
            opening = partial(
                connect,
                url,
                ssl=tls,
                additional_headers=headers,
                user_agent_header=self._user_agent,
                ping_interval=self._ping_interval,
                ping_timeout=self._ping_timeout,
                max_size=MAX_MESSAGE_BYTES,
                open_timeout=self._open_timeout,
                happy_eyeballs_delay=HAPPY_EYEBALLS_DELAY_SECONDS,
            )
            thread = self._link_thread
            self._ws = await (opening() if thread is None else thread.open(opening))
        except InvalidStatus as exc:
            status = exc.response.status_code
            if status >= _SERVER_ERROR_STATUS:
                self._reach.failed("server", UNKNOWN_PRESENCE)
            else:
                self._reach.opened()  # a API respondeu: rede e internet estão de pé
            if status in _CREDENTIAL_STATUS:
                raise CredentialRejected(
                    f"o servidor recusou a credencial (HTTP {status})"
                ) from None
            if candidate and status == _NOT_FOUND_STATUS:
                raise HandoverUnsupported("a API não tem a rota da passagem") from None
            raise TransportError(f"o servidor recusou a abertura (HTTP {status})") from None
        except (OSError, TimeoutError, InvalidHandshake, WebSocketException) as exc:
            await self._note_open_failure(exc)
            # Só o nome da classe: a mensagem da biblioteca não deve carregar cabeçalhos.
            raise TransportError(f"falha ao abrir o canal ({type(exc).__name__})") from None
        self._reach.opened()

    async def _note_open_failure(self, exc: BaseException) -> None:
        """Anota por que a abertura falhou, para a bandeja dizer o que fazer. Nada sai pela rede:
        só se lê a lista de placas, e só quando a falha pode ser de rede."""
        failure = open_failure_of(exc)
        presence = UNKNOWN_PRESENCE
        if failure != "server":
            presence = await asyncio.to_thread(self._presence)
        self._reach.failed(failure, presence)

    @staticmethod
    def _presence() -> NetworkPresence:
        return read_network_presence()

    async def send(self, message: dict[str, Any]) -> None:
        ws = self._require()
        text = json.dumps(message, ensure_ascii=False, separators=(",", ":"))
        leaving = self._leaving_link(message)
        if leaving is not None:
            try:
                await leaving.send(text)
                return
            except ConnectionClosed:
                pass  # ela saiu antes da resposta: vai pela atual
        try:
            await ws.send(text)
        except ConnectionClosed as exc:
            # O servidor pode ter fechado com `replaced`/revogação antes de o envio sair.
            self.last_close_code = exc.rcvd.code if exc.rcvd is not None else None
            outcome = _close_outcome(exc.rcvd)
            if outcome is not None:
                raise outcome from None
            raise TransportError("o canal fechou durante o envio") from None

    def reply_path(self, command_id: str) -> Callable[[], bool]:
        """Chamado quando o comando chega; diz depois se a conexão que o trouxe ainda está aqui
        (a atual, ou a anterior de uma troca enquanto não fecha)."""
        leaving = self._leaving
        came_before = self._seen is not None and command_id not in self._seen
        link = leaving._ws if leaving is not None and came_before else self._ws

        def answerable() -> bool:
            old = self._leaving
            return link is not None and (link is self._ws or (old is not None and link is old._ws))

        return answerable

    def _leaving_link(
        self, message: dict[str, Any]
    ) -> ClientConnection | ThreadedConnection | None:
        """A conexão anterior, se ainda aberta e se `message` responde a algo que veio por ela."""
        ws = self._leaving._ws if self._leaving is not None else None
        answers = message.get("correlationId")
        if ws is None or answers is None or (self._seen is not None and answers in self._seen):
            return None
        return ws

    def _note_received(self, raw: str | bytes) -> None:
        if self._seen is None:
            return
        if self._leaving is not None and self._leaving._ws is None:
            self._leaving = self._seen = None  # a anterior já fechou: a troca acabou
            return
        try:
            message = json.loads(raw)
        except ValueError:
            return
        if isinstance(message, dict) and isinstance(message.get("id"), str):
            self._seen.add(message["id"])

    async def incoming(self) -> AsyncIterator[str | bytes]:
        ws = self._require()
        try:
            async for message in ws:
                if ws is self._ws:
                    self._note_received(message)
                yield message
        except ConnectionClosed as exc:
            if ws is self._ws:
                self.last_close_code = exc.rcvd.code if exc.rcvd is not None else None
            outcome = _close_outcome(exc.rcvd)
            if outcome is not None:
                raise outcome from None
            if exc.rcvd is None:
                # Nenhum quadro de fechamento veio: ou a conexão sumiu (proxy, rede) ou fomos nós,
                # por falta de pong (1011 enviado). Não é "o servidor fechou".
                sent = f", enviado {exc.sent.code}" if exc.sent else ""
                raise TransportError(f"conexão perdida sem aviso do servidor{sent}") from None
            reason = f", motivo {exc.rcvd.reason!r}" if exc.rcvd.reason else ""
            raise TransportError(
                f"fechada pelo servidor (código {exc.rcvd.code}{reason})"
            ) from None
        # Fechamento limpo: ainda assim o motivo pode ser `replaced` ou revogação.
        received = ws.protocol.close_rcvd
        if ws is self._ws:
            self.last_close_code = received.code if received is not None else None
        outcome = _close_outcome(received)
        if outcome is not None:
            raise outcome

    async def check_alive(self, within: float) -> bool:
        """O canal aberto ainda responde? Um ping do WebSocket com prazo curto (usado quando a rede
        do PC muda: um canal que ficou na placa que caiu não responde mais)."""
        ws = self._ws
        if ws is None:
            return False
        try:
            async with asyncio.timeout(within):
                pong = await ws.ping()
                await pong
        except TimeoutError, OSError, WebSocketException:
            return False
        return True

    async def close(self) -> None:
        ws, self._ws = self._ws, None
        if ws is not None:
            await ws.close()

    def _require(self) -> ClientConnection | ThreadedConnection:
        if self._ws is None:
            raise TransportError("o canal não está aberto")
        return self._ws
