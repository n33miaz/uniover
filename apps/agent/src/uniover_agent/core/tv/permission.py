"""Permissão do UniOver na TV Samsung: um aviso só, e nunca pedido em silêncio.

A TV Samsung mostra "Permitir" na tela na primeira vez e liga a resposta ao nome do cliente e ao
token. Se ela esquecer (permissão revogada ou vencida), reconectar faria o aviso aparecer de novo
sem ninguém ter pedido. Por isso o agente, ao perceber isso, **para de tentar** e avisa a API
(`tv.permission.v1` com `needed`); só o pedido explícito da pessoa (`tv.permission.request.v1`,
disparado pelo botão "Pedir Agora" do app, com o celular na tela de espera) volta a falar com a TV
nesse estado.

O gerenciador de sessão continua o único dono do canal da TV: o pedido roda com a sessão fechada
(`while_closed`).
"""

import asyncio
import json
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Final, Protocol

from uniover_agent.core.command_runner import AGENT_STOPPING, STOPPING_MESSAGE
from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.envelopes import EnvelopeFactory
from uniover_agent.core.handle_command import Handler
from uniover_agent.core.tv.pairing import PAIR_FAILED, TV_UNREACHABLE_CODE
from uniover_agent.core.tv.prompt_lease import (
    PermissionScreenRequired,
    PromptLeases,
    screen_required_result,
)
from uniover_agent.ports import Transport, TransportError, TvPairingFailed

_log = logging.getLogger(__name__)

# Declarada no `agent.hello.v1`: a API só manda `tv.permission.request.v1` a quem a tem.
PERMISSION_CAPABILITY: Final = "tv.permission.v1"
PERMISSION_IN_PROGRESS: Final = "permission_in_progress"
TV_STANDBY_CODE: Final = "tv_standby"
PERMISSION_REFUSED: Final = "permission_refused"
SEND_TIMEOUT_SECONDS: Final = 5.0
# How long, from its arrival, a request may take to reach the TV, and then how long an immediate
# refusal is waited for. Together they stay under the 12 s the API waits for the answer.
ASK_SECONDS: Final = 9.0
REFUSAL_SECONDS: Final = 1.0
_NOT_ASKABLE: Final = {
    TV_UNREACHABLE_CODE: "a TV não respondeu; ligue-a e tente de novo",
    TV_STANDBY_CODE: "a TV está em espera; ligue-a e tente de novo",
}


@dataclass(frozen=True, slots=True)
class PermissionMark:
    """Why a TV waits for an accept, how many times it refused, and when (time of day).

    A mark with no time is rested: one of an earlier version, which was written after one refusal.
    """

    reason: str = "saved"
    refusals: int = 1
    at: float | None = None

    def rested(self, now: float, rest_seconds: float) -> bool:
        """A clock that went back does not hold the TV for good."""
        return self.at is None or not 0 <= now - self.at < rest_seconds

    def encode(self) -> str:
        return json.dumps({"reason": self.reason, "refusals": self.refusals, "at": self.at})

    @classmethod
    def decode(cls, raw: str | None) -> PermissionMark | None:
        if raw is None:
            return None
        try:
            entry = json.loads(raw)
            at = entry["at"]
            return cls(
                str(entry["reason"]), int(entry["refusals"]), None if at is None else float(at)
            )
        except ValueError, TypeError, KeyError:
            return cls()


@dataclass(slots=True)
class SamsungAccess:
    """O acesso a uma TV Samsung: o token dela e se ela espera o aceite de alguém."""

    token: str | None = field(default=None, repr=False)
    # O token já está gravado como desta TV.
    mine: bool = False
    needed: bool = False
    # Por que ela espera; sem marca, falta o token.
    mark: PermissionMark | None = None

    @property
    def reason(self) -> str:
        return self.mark.reason if self.mark is not None else "saved"


class PermissionDriver(Protocol):
    """O que o serviço pede ao driver da TV (o driver Samsung implementa)."""

    @property
    def permission_needed(self) -> bool: ...

    def on_permission(self, callback: Callable[[bool], None]) -> None: ...

    async def unavailable(self) -> str | None: ...

    async def request_permission(self, asked: Callable[[], None]) -> None: ...


class PermissionSession(Protocol):
    async def while_closed(self, action: Callable[[], Awaitable[None]]) -> None: ...


class TvPermission:
    def __init__(  # noqa: PLR0913 - what it talks to, and its two waits
        self,
        driver: PermissionDriver,
        session: PermissionSession,
        transport: Transport,
        envelopes: EnvelopeFactory,
        leases: PromptLeases,
        *,
        ask_seconds: float | None = None,
        refusal_seconds: float | None = None,
    ) -> None:
        self._leases = leases
        self._ask_seconds = ASK_SECONDS if ask_seconds is None else ask_seconds
        self._refusal_seconds = REFUSAL_SECONDS if refusal_seconds is None else refusal_seconds
        # The API was already told how the request in progress left the permission.
        self._told = False
        self._driver = driver
        self._session = session
        self._transport = transport
        self._envelopes = envelopes
        self._running: asyncio.Task[CommandResult] | None = None
        self._tasks: set[asyncio.Task[None]] = set()
        driver.on_permission(self._changed)

    @property
    def in_progress(self) -> bool:
        return self._running is not None and not self._running.done()

    def _changed(self, needed: bool) -> None:
        # Chamado de dentro do laço de eventos (o driver só muda o estado nele).
        self._told = True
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

    def handler(self) -> Handler:
        """`tv.permission.request.v1`: responde quando a TV recebe o pedido, sem esperar o
        aceite, ou com o motivo de ele não ter chegado."""

        async def handle(command: Command) -> CommandResult:
            deadline = asyncio.get_running_loop().time() + self._ask_seconds
            busy = CommandResult(
                command.id,
                ResultStatus.REJECTED,
                "o aviso já está na tela da TV",
                PERMISSION_IN_PROGRESS,
            )
            if self.in_progress:
                return busy
            # Sem celular na tela de espera a TV nem é consultada: o aviso seria de ninguém.
            if not self._leases.active:
                return screen_required_result(command.id)
            if (code := await self._driver.unavailable()) is not None:
                return CommandResult(command.id, ResultStatus.FAILED, _NOT_ASKABLE[code], code)
            if self.in_progress:  # outro pedido passou pela leitura ao mesmo tempo
                return busy
            # O aceite pode levar até um minuto: o resultado dele chega depois, por
            # `tv.permission.v1`.
            asked = asyncio.Event()
            task = asyncio.get_running_loop().create_task(self._ask(command.id, asked))
            self._running = task
            return await self._first_answer(command.id, task, asked, deadline)

        return handle

    async def _first_answer(
        self,
        command_id: str,
        task: asyncio.Task[CommandResult],
        asked: asyncio.Event,
        deadline: float,
    ) -> CommandResult:
        loop = asyncio.get_running_loop()
        waiter = loop.create_task(asked.wait())
        try:
            await asyncio.wait(
                {waiter, task},
                timeout=max(0.0, deadline - loop.time()),
                return_when=asyncio.FIRST_COMPLETED,
            )
            if asked.is_set() and not task.done():
                await asyncio.wait({task}, timeout=self._refusal_seconds)
        finally:
            waiter.cancel()
        if task.cancelled():
            return CommandResult(command_id, ResultStatus.FAILED, STOPPING_MESSAGE, AGENT_STOPPING)
        if task.done():
            return task.result()
        if asked.is_set():
            return CommandResult(command_id, ResultStatus.OK)
        # Answered as failed: the question must not appear later. Closing the connection may take
        # seconds, and until then `in_progress` refuses another request.
        task.cancel()
        return CommandResult(
            command_id, ResultStatus.FAILED, _NOT_ASKABLE[TV_UNREACHABLE_CODE], TV_UNREACHABLE_CODE
        )

    async def _ask(self, command_id: str, asked: asyncio.Event) -> CommandResult:
        self._told = False
        result = CommandResult(command_id, ResultStatus.OK)
        try:
            await self._session.while_closed(lambda: self._driver.request_permission(asked.set))
        except PermissionScreenRequired:
            result = screen_required_result(command_id)
        except TvPairingFailed as exc:
            result = CommandResult(command_id, ResultStatus.FAILED, str(exc), exc.reason)
        except Exception:
            _log.exception("falha ao pedir a permissão à TV")
            detail = "não consegui pedir a permissão à TV; tente de novo"
            result = CommandResult(command_id, ResultStatus.FAILED, detail, PAIR_FAILED)
        # The API waits for the end of every request the TV took, also one that changed nothing.
        needed = self._driver.permission_needed
        granted = result.status is ResultStatus.OK
        if not self._told and (granted or (asked.is_set() and needed)):
            self._changed(needed)
        return result

    async def aclose(self) -> None:
        pending = [task for task in (self._running, *self._tasks) if task is not None]
        for task in pending:
            task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
