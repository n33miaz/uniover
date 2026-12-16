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


class PermissionScreenRequired(Exception):  # noqa: N818
    """Nenhum celular está na tela de espera (ou a concessão acabou no meio do pedido)."""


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
        self._deadlines: dict[str, float] = {}
        # Ids já encerrados: uma renovação que chega depois do fim não reabre a tela.
        self._closed: deque[str] = deque(maxlen=CLOSED_IDS_KEPT)
        self._on_end: list[Callable[[], None]] = []
        self._wake = asyncio.Event()

    @property
    def active(self) -> bool:
        self.expire()
        return bool(self._deadlines)

    def grant(self, lease_id: str, seconds: float) -> None:
        """`seconds` 0 encerra a concessão; acima do teto vale o teto."""
        if seconds <= 0:
            self._closed.append(lease_id)
            if self._deadlines.pop(lease_id, None) is not None:
                self._ended_if_none()
            return
        if lease_id in self._closed:
            return
        self._deadlines[lease_id] = self._monotonic() + min(seconds, self._max)
        self._wake.set()

    def expire(self) -> None:
        now = self._monotonic()
        gone = [key for key, deadline in self._deadlines.items() if deadline <= now]
        for key in gone:
            del self._deadlines[key]
        if gone:
            self._ended_if_none()

    def on_end(self, callback: Callable[[], None]) -> Callable[[], None]:
        """Chama `callback` quando a última concessão acaba (fechada ou vencida); devolve o
        cancelamento do registro."""
        self._on_end.append(callback)

        def remove() -> None:
            if callback in self._on_end:
                self._on_end.remove(callback)

        return remove

    def _ended_if_none(self) -> None:
        if self._deadlines:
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
            while self._deadlines:
                nearest = min(self._deadlines.values()) - self._monotonic()
                await self._sleep(max(0.0, min(nearest, EXPIRY_SLICE_SECONDS)))
                self.expire()


class PromptGuard:
    """A única porta para abrir o que pode fazer a TV mostrar um aviso.

    `under_lease` só roda com uma concessão viva e, quando ela acaba, chama `stop` (fecha a
    conexão pendente) e levanta `PermissionScreenRequired`. `at_terminal` é a exceção declarada:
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
            await self._stop(stop)
            await asyncio.gather(task, return_exceptions=True)
            raise PermissionScreenRequired
        except asyncio.CancelledError:
            await self._stop(stop)
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            raise
        finally:
            remove()
            ended.cancel()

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
    que talvez já tenha fechado."""

    async def handle(command: Command) -> CommandResult:
        lease_id = command.body.get("leaseId")
        seconds = command.body.get("seconds")
        if not isinstance(lease_id, str) or isinstance(seconds, bool):
            return CommandResult(command.id, ResultStatus.OK)
        if not isinstance(seconds, int | float) or not 0 <= seconds <= LEASE_MAX_SECONDS:
            return CommandResult(command.id, ResultStatus.OK)
        age = _age_seconds(command.sent_at, now())
        if seconds == 0 or age is None or -max_skew_seconds <= age <= max_age_seconds:
            leases.grant(lease_id, seconds)
        return CommandResult(command.id, ResultStatus.OK)

    return handle


def screen_required_result(command_id: str) -> CommandResult:
    return CommandResult(
        command_id, ResultStatus.REJECTED, PERMISSION_SCREEN_MESSAGE, PERMISSION_SCREEN_REQUIRED
    )
