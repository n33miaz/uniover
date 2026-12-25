"""A TV só mostra um aviso (permissão, código de pareamento) enquanto um celular da conta está na
tela que manda aceitar na TV.

Esse celular prova que está lá com uma concessão (`tv.permission.lease.v1`: `leaseId` e `seconds`,
0 a 120; 0 encerra). `PromptLeases` guarda as concessões vivas no relógio monotônico injetado.
`PromptGuard` é a única porta por onde se abre algo que pode fazer a TV perguntar.
"""

import asyncio
import logging
from collections import deque
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Final, TypeVar

from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.handle_command import Handler
from uniover_agent.core.tv.user_activity import (
    MAX_CLOCK_SKEW_SECONDS,
    MAX_SIGNAL_AGE_SECONDS,
    _age_seconds,
)

_log = logging.getLogger(__name__)
_T = TypeVar("_T")

# Declarada no `agent.hello.v1`: a API só manda `tv.permission.lease.v1` a quem a tem.
LEASE_CAPABILITY: Final = "tv.permission.lease.v1"
LEASE_TYPE: Final = "tv.permission.lease.v1"
LEASE_MAX_SECONDS: Final = 120
DEFAULT_LEASE_MAX_SECONDS: Final = 30.0
# Código de resultado de quem pede o aviso sem a tela de espera aberta no celular.
PERMISSION_SCREEN_REQUIRED: Final = "permission_screen_required"
PERMISSION_SCREEN_MESSAGE: Final = (
    "abra o UniOver no celular, na tela que pede para aceitar na TV, e tente de novo"
)
# De quanto em quanto o relógio da validade confere (uma concessão nova pode vencer antes).
EXPIRY_SLICE_SECONDS: Final = 1.0
CLOSED_IDS_KEPT: Final = 64
# Quanto se espera a conexão pendente fechar quando a tela de espera acaba. Uma TV que não responde
# nem ao fechamento não segura o canal: o toque seguinte precisa dele livre.
STOP_SECONDS: Final = 3.0


class PermissionScreenRequired(Exception):  # noqa: N818
    """Nenhum celular está na tela de espera (ou a concessão acabou no meio do pedido)."""


@dataclass(slots=True)
class QuestionMemory:
    """O aviso na tela de uma TV: quem espera a resposta e como o último pedido acabou."""

    deadlines: dict[str, float] = field(default_factory=dict)
    # Quando cada tela abriu, só para o registro dizer quanto tempo ela ficou.
    opened: dict[str, float] = field(default_factory=dict)
    # Ids já encerrados: uma renovação que chega depois do fim não reabre a tela.
    closed: deque[str] = field(default_factory=lambda: deque(maxlen=CLOSED_IDS_KEPT))
    # O código já foi enviado à TV: o fim da concessão não corta mais o pareamento.
    submitted: bool = False
    failure: tuple[str, str] | None = None


class PromptLeases:
    """As concessões vivas, por id, com o prazo no relógio monotônico injetado."""

    def __init__(
        self,
        monotonic: Callable[[], float],
        max_seconds: float = DEFAULT_LEASE_MAX_SECONDS,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._monotonic = monotonic
        self._max = max_seconds
        self._sleep = sleep
        self.memory = QuestionMemory()  # a montagem põe aqui a da TV (`TvMemory.question`)
        self._on_end: list[Callable[[], None]] = []
        self._wake = asyncio.Event()

    @property
    def active(self) -> bool:
        self.expire()
        return bool(self.memory.deadlines)

    def grant(self, lease_id: str, seconds: float) -> None:
        """`seconds` 0 encerra a concessão; acima do teto vale o teto."""
        if seconds <= 0:
            self.memory.closed.append(lease_id)
            if self.memory.deadlines.pop(lease_id, None) is not None:
                self._log_end(lease_id, "fechada")
                self._ended_if_none()
            return
        if lease_id in self.memory.closed:
            return
        if lease_id not in self.memory.deadlines:
            self.memory.opened[lease_id] = self._monotonic()
            _log.info("pedido de permissão da TV: tela de espera aberta no celular")
        self.memory.deadlines[lease_id] = self._monotonic() + min(seconds, self._max)
        self._wake.set()

    def expire(self) -> None:
        now = self._monotonic()
        gone = [key for key, deadline in self.memory.deadlines.items() if deadline <= now]
        for key in gone:
            del self.memory.deadlines[key]
            self._log_end(key, "venceu sem renovação")
        if gone:
            self._ended_if_none()

    def _log_end(self, lease_id: str, how: str) -> None:
        seconds = self._monotonic() - self.memory.opened.pop(lease_id, self._monotonic())
        _log.info("pedido de permissão da TV: tela de espera %s depois de %.0f s", how, seconds)

    def on_end(self, callback: Callable[[], None]) -> Callable[[], None]:
        """Chama `callback` quando a última concessão acaba (fechada ou vencida); devolve o
        cancelamento do registro."""
        self._on_end.append(callback)

        def remove() -> None:
            if callback in self._on_end:
                self._on_end.remove(callback)

        return remove

    def _ended_if_none(self) -> None:
        if self.memory.deadlines:
            return
        for callback in list(self._on_end):
            try:
                callback()
            except Exception:
                _log.exception("falha ao encerrar o que dependia da concessão da TV")

    async def run(self) -> None:
        """No laço da TV: faz o vencimento acontecer por tempo, não só quando alguém lê."""
        while True:
            await self._wake.wait()
            self._wake.clear()
            while self.memory.deadlines:
                nearest = min(self.memory.deadlines.values()) - self._monotonic()
                await self._sleep(max(0.0, min(nearest, EXPIRY_SLICE_SECONDS)))
                self.expire()


class PromptGuard:
    """A única porta para abrir o que pode fazer a TV mostrar um aviso.

    `under_lease` só roda com uma concessão viva e, quando ela acaba, chama `stop` (fecha a
    conexão pendente) e levanta `PermissionScreenRequired`, no máximo `STOP_SECONDS` depois, também
    com uma conexão que não se solta. `at_terminal` é a exceção declarada:
    a pessoa digitando no terminal do PC (`tv-pair` da Android TV sem `--code-on-phone`).
    """

    def __init__(self, leases: PromptLeases | None, *, at_terminal: bool = False) -> None:
        self._leases = leases
        self._at_terminal = at_terminal

    @classmethod
    def at_terminal(cls) -> PromptGuard:
        return cls(None, at_terminal=True)

    @property
    def live(self) -> bool:
        return self._at_terminal or (self._leases is not None and self._leases.active)

    async def under_lease(
        self,
        action: Callable[[], Awaitable[_T]],
        stop: Callable[[], Awaitable[None] | None],
    ) -> _T:
        if not self.live:
            raise PermissionScreenRequired
        loop = asyncio.get_running_loop()
        task: asyncio.Future[_T] = asyncio.ensure_future(action())
        ended: asyncio.Future[None] = loop.create_future()

        def lease_ended() -> None:
            if not ended.done():
                ended.set_result(None)

        remove: Callable[[], None] = (
            (lambda: None) if self._leases is None else self._leases.on_end(lease_ended)
        )
        try:
            waiting: set[asyncio.Future[Any]] = {task, ended}
            await asyncio.wait(waiting, return_when=asyncio.FIRST_COMPLETED)
            if task.done():
                result: _T = task.result()
                return result
            await self._let_go(task, stop)
            raise PermissionScreenRequired
        except asyncio.CancelledError:
            await self._stop(stop)
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            raise
        finally:
            remove()
            ended.cancel()

    async def _let_go(
        self, task: asyncio.Future[_T], stop: Callable[[], Awaitable[None] | None]
    ) -> None:
        """Fecha a conexão pendente e espera quem a usava; o que passar do prazo é cancelado."""
        stopping = asyncio.ensure_future(self._stop(stop))
        both: set[asyncio.Future[Any]] = {task, stopping}
        try:
            _, late = await asyncio.wait(both, timeout=STOP_SECONDS)
            if late:
                _log.warning("a conexão pendente da TV não fechou a tempo; larguei a espera")
        finally:
            for pending in both:
                pending.cancel()  # sem efeito em quem já terminou
            await asyncio.gather(*both, return_exceptions=True)

    @staticmethod
    async def _stop(stop: Callable[[], Awaitable[None] | None]) -> None:
        try:
            result = stop()
            if result is not None:
                await result
        except Exception:
            _log.warning("falha ao fechar a conexão pendente da TV")


def tv_permission_lease_handler(
    leases: PromptLeases,
    *,
    now: Callable[[], datetime] = lambda: datetime.now(UTC),
    max_age_seconds: float = MAX_SIGNAL_AGE_SECONDS,
    max_skew_seconds: float = MAX_CLOCK_SKEW_SECONDS,
) -> Handler:
    """`tv.permission.lease.v1`: o celular está (ou saiu) da tela de espera. Sem resposta.

    Como a presença, uma concessão entregue com atraso não conta: ela seria o aval de uma tela
    que talvez já tenha fechado. O registro diz isso uma vez por tela: sem a concessão a TV não
    mostra aviso nenhum, e a diferença de tempo aponta o relógio deste PC ou a entrega."""
    refused: str | None = None

    async def handle(command: Command) -> CommandResult:
        nonlocal refused
        lease_id = command.body.get("leaseId")
        seconds = command.body.get("seconds")
        if not isinstance(lease_id, str) or isinstance(seconds, bool):
            return CommandResult(command.id, ResultStatus.OK)
        if not isinstance(seconds, int | float) or not 0 <= seconds <= LEASE_MAX_SECONDS:
            return CommandResult(command.id, ResultStatus.OK)
        age = _age_seconds(command.sent_at, now())
        if seconds == 0 or age is None or -max_skew_seconds <= age <= max_age_seconds:
            leases.grant(lease_id, seconds)
        elif lease_id != refused:
            refused = lease_id
            _log.warning(
                "pedido de permissão da TV não aceito: a hora dele difere %.0f s da deste PC", age
            )
        return CommandResult(command.id, ResultStatus.OK)

    return handle


def screen_required_result(command_id: str) -> CommandResult:
    return CommandResult(
        command_id, ResultStatus.REJECTED, PERMISSION_SCREEN_MESSAGE, PERMISSION_SCREEN_REQUIRED
    )
