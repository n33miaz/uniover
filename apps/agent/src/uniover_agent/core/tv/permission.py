"""Permissão do UniOver na TV Samsung: um aviso só, e nunca pedido em silêncio.

A TV Samsung mostra "Permitir" na tela na primeira vez e liga a resposta ao nome do cliente e ao
token. Se ela esquecer (permissão revogada ou vencida), reconectar faria o aviso aparecer de novo
sem ninguém ter pedido. Por isso o agente, ao perceber isso, **para de tentar** e avisa a API
(`tv.permission.v1` com `needed`); só o pedido explícito da pessoa (`tv.permission.request.v1`,
disparado pelo botão "Pedir Agora" do app) volta a falar com a TV nesse estado.

O gerenciador de sessão continua o único dono do canal da TV: o pedido roda com a sessão fechada
(`while_closed`).
"""

import asyncio
import logging
from collections.abc import Awaitable, Callable
from typing import Final, Protocol

from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.core.handle_command import Handler
from uniover_agent.ports import Transport, TransportError

_log = logging.getLogger(__name__)

# Declarada no `agent.hello.v1`: a API só manda `tv.permission.request.v1` a quem a tem.
PERMISSION_CAPABILITY: Final = "tv.permission.v1"
PERMISSION_IN_PROGRESS: Final = "permission_in_progress"
TV_UNREACHABLE_CODE: Final = "tv_unreachable"
SEND_TIMEOUT_SECONDS: Final = 5.0


class PermissionDriver(Protocol):
    """O que o serviço pede ao driver da TV (o driver Samsung implementa)."""

    @property
    def permission_needed(self) -> bool: ...

    def on_permission(self, callback: Callable[[bool], None]) -> None: ...

    async def reachable(self) -> bool: ...

    async def request_permission(self) -> bool: ...


class PermissionSession(Protocol):
    async def while_closed(self, action: Callable[[], Awaitable[bool]]) -> bool: ...


class TvPermission:
    def __init__(  # noqa: PLR0913 - as portas e o pedido herdado da instalação
        self,
        driver: PermissionDriver,
        session: PermissionSession,
        transport: Transport,
        envelopes: EnvelopeFactory,
        *,
        follow_ups: int = 0,
        on_follow_up: Callable[[], None] = lambda: None,
    ) -> None:
        """`follow_ups`: quantas vezes continuar, sozinho, o pedido da instalação que ninguém
        aceitou a tempo. A pessoa já pediu ao instalar; quem aceitou depois conecta sem aviso."""
        self._follow_ups = follow_ups
        self._on_follow_up = on_follow_up
        self._driver = driver
        self._session = session
        self._transport = transport
        self._envelopes = envelopes
        self._running: asyncio.Task[None] | None = None
        self._tasks: set[asyncio.Task[None]] = set()
        driver.on_permission(self._changed)

    @property
    def in_progress(self) -> bool:
        return self._running is not None and not self._running.done()

    def _changed(self, needed: bool) -> None:
        # Chamado de dentro do laço de eventos (o driver só muda o estado nele).
        task = asyncio.get_running_loop().create_task(self._send(needed))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _send(self, needed: bool) -> None:
        try:
            await asyncio.wait_for(
                self._transport.send(
                    self._envelopes.tv_permission("needed" if needed else "granted")
                ),
                SEND_TIMEOUT_SECONDS,
            )
        except TransportError, TimeoutError:
            # Sem conexão com a API: o `hello` seguinte repete o estado atual.
            _log.debug("estado da permissão da TV aguarda a conexão com a API")

    async def announce(self) -> None:
        """A API recém-conectada não conhece o estado: informa o atual depois do `hello`."""
        await self._send(self._driver.permission_needed)

    async def follow_up(self) -> None:
        """Continua o pedido que a instalação deixou sem resposta (uma vez por partida)."""
        if not self._follow_ups or self.in_progress or not self._driver.permission_needed:
            return
        if not await self._driver.reachable() or self.in_progress:
            return  # TV desligada: o próximo `hello` tenta de novo
        attempts, self._follow_ups = self._follow_ups, 0
        # Antes do pedido: reiniciar o agente não pode fazer o aviso voltar a cada partida.
        self._on_follow_up()
        self._running = asyncio.get_running_loop().create_task(self._ask(attempts))

    def handler(self) -> Handler:
        """`tv.permission.request.v1`: pede o aviso na TV e responde logo, sem esperar o aceite."""

        async def handle(command: Command) -> CommandResult:
            busy = CommandResult(
                command.id,
                ResultStatus.REJECTED,
                "o aviso já está na tela da TV",
                PERMISSION_IN_PROGRESS,
            )
            if self.in_progress:
                return busy
            if not await self._driver.reachable():
                return CommandResult(
                    command.id,
                    ResultStatus.FAILED,
                    "a TV não respondeu; ligue-a e tente de novo",
                    TV_UNREACHABLE_CODE,
                )
            if self.in_progress:  # outro pedido passou pela leitura ao mesmo tempo
                return busy
            # O aceite pode levar até um minuto: o pedido responde agora e o resultado chega
            # depois por `tv.permission.v1`.
            self._running = asyncio.get_running_loop().create_task(self._ask())
            return CommandResult(command.id, ResultStatus.OK)

        return handle

    async def _ask(self, attempts: int = 1) -> None:
        try:
            for _ in range(attempts):
                if await self._session.while_closed(self._driver.request_permission):
                    return
        except Exception:
            _log.exception("falha ao pedir a permissão à TV")

    async def aclose(self) -> None:
        pending = [task for task in (self._running, *self._tasks) if task is not None]
        for task in pending:
            task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
