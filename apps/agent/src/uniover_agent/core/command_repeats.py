"""O mesmo id não executa duas vezes: a memória dos ids recentes e as respostas repetidas."""

import asyncio
import logging
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Final

from uniover_agent.core.command_runner import is_power
from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.power_ids import PowerIds
from uniover_agent.core.tv.handlers import POWER_IGNORED
from uniover_agent.ports import TransportError

_log = logging.getLogger(__name__)

# O texto do PC: o único `pc.*` cujo `id` repetido é ignorado (ver `is_repeat`).
_PC_TEXT_PREFIX = "pc.text."
_PC_PREFIX = "pc."
# Os ids que já chegaram, só em memória (~60 KB no máximo): o mesmo id não executa duas vezes.
RECENT_COMMAND_SECONDS: Final = 120.0
RECENT_COMMAND_CAPACITY: Final = 512
# Respostas de comandos repetidos aguardando o envio (fora do leitor): passado o teto, a resposta
# repetida é descartada (o primeiro envio já foi feito; a API reenvia o pedido se ainda precisar).
MAX_PENDING_REPEAT_REPLIES: Final = 64


@dataclass(slots=True)
class _RecentCommand:
    """Quando o id chegou e, depois de terminar, a resposta que ele deu."""

    accepted_at: float
    result: CommandResult | None = None


@dataclass(slots=True, eq=False)
class CommandRepeats:
    """Lembra os ids que já chegaram e responde os repetidos sem executá-los de novo."""

    _power: PowerIds
    _reply_result: Callable[[Command, CommandResult], Awaitable[None]]
    _tasks: set[asyncio.Task[None]]  # as de `ProcessMessage`: o `drain` e o `aclose` valem aqui
    _silent_types: frozenset[str]
    _monotonic: Callable[[], float]
    _recent: OrderedDict[str, _RecentCommand] = field(default_factory=OrderedDict)
    # As respostas repetidas saem numa cadeia própria, fora do leitor, na ordem de chegada.
    _last_repeat_reply: asyncio.Task[None] | None = None
    _pending_repeat_replies: int = 0

    async def is_repeat(self, command: Command) -> bool:
        """O mesmo id já chegou nos últimos 2 minutos: não executa de novo.

        `POWER` (interruptor) tem lembrança à parte, em disco e pela hora de parede (30 dias, 1000
        ids), sem disputar vaga com as outras teclas: um reenvio tardio, ou depois de um reinício,
        nunca alterna a TV de novo.

        Se o primeiro já terminou, o repetido recebe a mesma resposta; em curso, a resposta do
        primeiro (que leva o mesmo id) serve aos dois. Ficam de fora o fluxo sem resposta (o
        movimento do mouse, dezenas por segundo, empurraria os outros ids para fora) e os `pc.*`,
        entrada que a API nunca reenvia e que a faixa do PC (outro laço) responde por conta própria.
        A exceção é o texto (`pc.text.*`): poucos pedidos, e um trecho colado digitado duas vezes
        estragaria o campo do PC. O repetido é só ignorado: a resposta do primeiro, que a faixa do
        PC manda com o mesmo id, serve aos dois.
        """
        if command.type in self._silent_types or (
            command.type.startswith(_PC_PREFIX) and not command.type.startswith(_PC_TEXT_PREFIX)
        ):
            return False
        if is_power(command):
            return self._is_power_repeat(command)
        now = self._monotonic()
        recent = self._recent
        seconds = RECENT_COMMAND_SECONDS
        capacity = RECENT_COMMAND_CAPACITY
        # A ordem é a de chegada: os mais antigos ficam na frente.
        while recent and now - next(iter(recent.values())).accepted_at > seconds:
            recent.popitem(last=False)
        previous = recent.get(command.id)
        if previous is None:
            if len(recent) >= capacity:
                recent.popitem(last=False)
            recent[command.id] = _RecentCommand(now)
            return False
        _log.info("comando %s repetido ignorado (id=%s)", command.type, command.id)
        if previous.result is not None:
            self._reply_repeat(command, previous.result)
        return True

    def _is_power_repeat(self, command: Command) -> bool:
        """`POWER` já aceito (neste processo ou em outro, até 30 dias atrás): nunca executa de novo.

        O id novo entra na memória na hora; a gravação em disco é feita fora do leitor, logo antes
        de a tecla executar (`CommandRunner.execute`).
        """
        if self._power.admit(command.id):
            return False
        _log.info("comando %s repetido ignorado (id=%s)", command.type, command.id)
        result = self._power.result_of(command.id)
        if result is None and self._power.was_restored(command.id):
            # Outro processo o aceitou e não sabemos como terminou: o repetido não executa, e a
            # API não fica esperando (no fio é `ok`, como um POWER ignorado).
            result = CommandResult(command.id, ResultStatus.OK, "", POWER_IGNORED)
        if result is not None:
            self._reply_repeat(command, result)
        return True

    def _reply_repeat(self, command: Command, result: CommandResult) -> None:
        """Manda a resposta de um repetido já concluído sem prender o leitor.

        Um websocket sob pressão faria o `send` esperar, e com ele o leitor: teclas e batimentos
        ficariam na fila e expirariam. A resposta vai numa cadeia (a ordem de chegada vale), com
        teto de pendentes.
        """
        if self._pending_repeat_replies >= MAX_PENDING_REPEAT_REPLIES:
            _log.warning(
                "resposta repetida de %s descartada: envio atrasado (id=%s)",
                command.type,
                command.id,
            )
            return
        self._pending_repeat_replies += 1
        task = asyncio.create_task(self._send_repeat(command, result, self._last_repeat_reply))
        self._last_repeat_reply = task
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _send_repeat(
        self, command: Command, result: CommandResult, previous: asyncio.Task[None] | None
    ) -> None:
        try:
            if previous is not None:
                await asyncio.wait([previous])
            await self._reply_result(command, result)
        except TransportError as exc:
            _log.debug("resposta repetida de %s não enviada (%s)", command.type, exc)
        except Exception:
            _log.exception("falha ao responder o repetido %s (id=%s)", command.type, command.id)
        finally:
            self._pending_repeat_replies -= 1

    def remember_result(self, command: Command, result: CommandResult) -> None:
        if is_power(command):
            self._power.remember_result(command.id, result)
            return
        entry = self._recent.get(command.id)
        if entry is not None:
            entry.result = result
