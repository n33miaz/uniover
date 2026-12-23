"""A troca de conexão sem queda: a API de saída avisa, e a conexão nova é confirmada antes de a
atual sair (ver `transport.swap.v1` no contrato)."""

import asyncio
import json
import logging
import uuid
from collections.abc import Callable
from contextlib import aclosing
from dataclasses import dataclass
from typing import Any, Final, Protocol, runtime_checkable

from uniover_agent.ports import (
    Clock,
    CredentialRejected,
    HandoverUnsupported,
    PolicyViolation,
    Transport,
    TransportError,
)

RESTART_NOTICE_TYPE: Final = "api.restart.v1"
HANDOVER_ACCEPTED_TYPE: Final = "agent.handover.accepted.v1"
SERVER_INSTANCE_MAX: Final = 64
_log = logging.getLogger(__name__)


@runtime_checkable
class SwappableTransport(Protocol):
    """O transporte que sustenta duas conexões durante a troca. Sem isto, o aviso não faz nada."""

    def candidate(self) -> Transport:
        """Uma conexão a mais, ainda por abrir, que não toca na atual."""
        ...

    def adopt(self, candidate: Transport) -> Transport:
        """Passa a usar a conexão de `candidate` e devolve a anterior, ainda aberta."""
        ...


@dataclass(frozen=True, slots=True)
class NewLink:
    """A conexão que a API confirmou e o que chegou por ela antes da confirmação."""

    transport: Transport
    early: tuple[str | bytes, ...]


def api_message_body(raw: str | bytes, message_type: str) -> dict[str, Any] | None:
    """O corpo da mensagem de tipo `message_type` mandada pela API. `None`: é de outro tipo. Vazio:
    é do tipo, mas não vale (outra origem, corpo malformado)."""
    if (message_type.encode("ascii") if isinstance(raw, bytes) else message_type) not in raw:  # type: ignore[operator]
        return None
    try:
        message = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(message, dict) or message.get("type") != message_type:
        return None
    body = message.get("body")
    return body if message.get("source") == "api" and isinstance(body, dict) else {}


async def close_quietly(transport: Transport, seconds: float) -> None:
    try:
        async with asyncio.timeout(seconds):
            await transport.close()
    except TimeoutError, TransportError, OSError:
        _log.debug("uma conexão da troca não fechou no prazo")


class LinkSwap:
    """Espera o aviso de uma sessão e procura a conexão nova enquanto a atual segue servindo."""

    def __init__(  # noqa: PLR0913 - dependências injetadas, todas necessárias
        self,
        transport: SwappableTransport,
        hello: Callable[[str, str], dict[str, Any]],
        clock: Clock,
        retry_delay: Callable[[], float],
        *,
        window: float,
        attempt_timeout: float,
        close_timeout: float,
    ) -> None:
        """`hello(instance_id, swap_from)` monta o anúncio da candidata."""
        self._transport = transport
        self._hello = hello
        self._clock = clock
        self._retry_delay = retry_delay
        self._window = window
        self._attempt_timeout = attempt_timeout
        self._close_timeout = close_timeout
        self._server: str | None = None
        self._noticed = asyncio.Event()
        # Uma tentativa em curso: se a conexão atual cai agora, vale esperar por ela.
        self.attempting = False
        # A conexão atual já caiu: a tentativa em curso é a última.
        self.last_attempt = False

    def notice(self, body: dict[str, Any]) -> None:
        """O aviso chegou. Durante a janela de um anterior não muda nada."""
        server = body.get("serverInstance")
        if self._noticed.is_set() or not isinstance(server, str):
            return
        if 0 < len(server) <= SERVER_INSTANCE_MAX:
            self._server = server
            self._noticed.set()

    async def run(self) -> NewLink | None:
        """Devolve a conexão confirmada; `None` quando a atual caiu e a última tentativa falhou."""
        while True:
            await self._noticed.wait()
            assert self._server is not None  # noqa: S101 - `notice` o grava antes do sinal
            _log.info("a API vai trocar de instância; abro a conexão nova antes de deixar a atual")
            link = await self._search(self._server)
            if link is not None or self.last_attempt:
                return link
            _log.info("a troca de conexão não se confirmou; sigo na atual")
            self._noticed.clear()

    async def _search(self, server: str) -> NewLink | None:
        deadline = self._clock.monotonic() + self._window
        while not self.last_attempt:
            delay = self._retry_delay()
            if self._clock.monotonic() + delay > deadline:
                return None
            await self._clock.sleep(delay)
            self.attempting = True
            try:
                async with asyncio.timeout(self._attempt_timeout):
                    return await self._attempt(server)
            except (CredentialRejected, HandoverUnsupported, PolicyViolation) as exc:
                # Tentar de novo não muda a resposta; a conexão atual segue e decide o resto.
                _log.info("a API não aceita a troca de conexão (%s)", type(exc).__name__)
                return None
            except (TimeoutError, TransportError) as exc:
                _log.debug("a troca de conexão ainda não deu certo: %s", exc)
            except Exception:
                _log.exception("falha inesperada na troca de conexão")
                return None
            finally:
                self.attempting = False
        return None

    async def _attempt(self, server: str) -> NewLink:
        instance = str(uuid.uuid4())
        candidate = self._transport.candidate()
        early: list[str | bytes] = []
        confirmed = False
        try:
            await candidate.connect()
            await candidate.send(self._hello(instance, server))
            async with aclosing(candidate.incoming()) as frames:  # type: ignore[type-var]
                async for raw in frames:
                    body = api_message_body(raw, HANDOVER_ACCEPTED_TYPE)
                    if body is None:
                        early.append(raw)
                    elif body.get("instanceId") == instance:
                        confirmed = True
                        return NewLink(candidate, tuple(early))
            raise TransportError("a candidata fechou antes da confirmação")
        finally:
            if not confirmed:
                await close_quietly(candidate, self._close_timeout)


async def discard(task: asyncio.Task[NewLink | None], close_timeout: float) -> None:
    """Fecha a conexão que uma busca já encerrada achou e que ninguém vai usar."""
    if task.done() and not task.cancelled() and task.exception() is None:
        link = task.result()
        if link is not None:
            await close_quietly(link.transport, close_timeout)
