"""O que roda depois da partida: a arrumação da pasta, o preparo da TV e a tomada da posse."""

import asyncio
import contextlib
import logging
from collections.abc import Awaitable, Callable
from typing import Final

from uniover_agent.adapters.absence_diary import AbsenceDiary
from uniover_agent.adapters.connection_marker import ConnectionMarker
from uniover_agent.composition.connection_handover import wait_for_lock
from uniover_agent.composition.connection_shared_state import SharedStateOpener
from uniover_agent.composition.diagnostics_delivery import DiagnosticsDelivery
from uniover_agent.composition.pc import PcSetup
from uniover_agent.composition.tv import TvSetup
from uniover_agent.composition.tv_lane import TvLaneHop
from uniover_agent.core import ProcessMessage
from uniover_agent.ports import Clock

# O mesmo registro da composição da conexão: as linhas saem com o nome de sempre.
_log = logging.getLogger("uniover_agent")

VACUUM_TAKE_OVER_SECONDS: Final = 5.0


class ConnectionStartup:
    """As tarefas de `after_connect`, `prepare_tv_within` e `take_over` de uma execução.

    As que elas criam entram em `tasks`, que o encerramento cancela."""

    def __init__(  # noqa: PLR0913 - tudo o que a partida toca, nomeado
        self,
        *,
        tv: TvSetup | None,
        tv_hop: TvLaneHop,
        pc: PcSetup | None,
        clock: Clock,
        process: ProcessMessage,
        shared_state: SharedStateOpener,
        delivery: DiagnosticsDelivery,
        diary: AbsenceDiary,
        connection_mark: ConnectionMarker,
        first_connection: asyncio.Event,
        owner: asyncio.Event,
        tv_ready: asyncio.Event,
        accepted: asyncio.Event,
        acquire: Callable[[], bool],
        confirm_until: Callable[[], float],
        hello_now: Callable[[], Awaitable[None]],
        start_background: Callable[[], None],
        tasks: list[asyncio.Task[None]],
        after_connect_wait_seconds: float,
        tv_prepare_seconds: float,
        takeover_seconds: Callable[[], float],
        log_seconds: float,
        poll_seconds: float,
        take_over_vacuum: Callable[[], None] = lambda: None,
    ) -> None:
        self._tv = tv
        self._tv_hop = tv_hop
        self._pc = pc
        self._clock = clock
        self._process = process
        self._shared_state = shared_state
        self._delivery = delivery
        self._diary = diary
        self._connection_mark = connection_mark
        self._first_connection = first_connection
        self._owner = owner
        self._tv_ready = tv_ready
        self._accepted = accepted
        self._acquire = acquire
        self._confirm_until = confirm_until
        self._hello_now = hello_now
        self._start_background = start_background
        self._tasks = tasks
        self._after_connect_wait_seconds = after_connect_wait_seconds
        self._tv_prepare_seconds = tv_prepare_seconds
        self._takeover_seconds = takeover_seconds
        self._log_seconds = log_seconds
        self._poll_seconds = poll_seconds
        self._take_over_vacuum = take_over_vacuum

    async def _prepare_tv(self) -> None:
        """Preparo da TV (o ADB) de quem acabou de virar a dona, e o `hello` com o que ele declarou.

        Roda como tarefa própria: passado `tv_prepare_seconds` a passagem segue sem ele, e
        ele termina quando terminar (cancelá-lo no meio deixaria a capacidade sem ser declarada).
        Uma falha é registrada e nunca derruba a execução que já é a dona do PC."""
        assert self._tv is not None  # noqa: S101 - só é agendada com TV
        try:
            for step in self._tv.prepare:
                await self._tv_hop.call(step)
        except Exception:
            _log.exception("falha no preparo da TV depois da passagem; sigo sem ele")
        # Antes do `hello`, que é o que diz à API que a TV pode ser comandada: um comando pode vir
        # antes de o envio dele devolver, e não pode ser recusado.
        self._tv_ready.set()
        # As capacidades do preparo não estavam no `hello` da candidata: sem o reenvio, a API só as
        # leria no `hello` periódico, até 5 minutos depois.
        try:
            await self._hello_now()
        except Exception:
            _log.warning("não consegui reenviar o hello depois do preparo da TV", exc_info=True)

    async def _take_over_vacuum_within(self) -> None:
        """A limpeza do cofre do robô, fora do laço: um cofre lento não segura a posse."""
        cleaning = asyncio.create_task(
            asyncio.to_thread(self._take_over_vacuum), name="vacuum-take-over"
        )
        self._tasks.append(cleaning)
        done, _ = await asyncio.wait({cleaning}, timeout=VACUUM_TAKE_OVER_SECONDS)
        if not done:
            _log.warning("o cofre do robô demora a responder; sigo sem esperar por ele")

    async def prepare_tv_within(self) -> None:
        assert self._tv is not None  # noqa: S101 - só é chamada com TV
        preparing = asyncio.create_task(self._prepare_tv(), name="tv-prepare")
        self._tasks.append(preparing)
        done, _ = await asyncio.wait({preparing}, timeout=self._tv_prepare_seconds)
        if not done:
            _log.warning(
                "o preparo da TV passou de %.0f s; sigo sem esperar por ele",
                self._tv_prepare_seconds,
            )
        self._tv_ready.set()  # o preparo que passou do prazo ainda não a liberou

    async def after_connect(self) -> None:
        """O rastro da execução anterior e a arrumação da pasta: nunca antes da conexão."""
        with contextlib.suppress(TimeoutError):
            async with asyncio.timeout(self._after_connect_wait_seconds):
                await self._first_connection.wait()
        await self._shared_state.start(self._send_start)

    async def _send_start(self) -> None:
        # O envio do `hello` já passou: a ocorrência da partida sai agora, e não na próxima volta.
        if not self._first_connection.is_set():
            return
        try:
            await self._delivery.after_hello()
        except Exception:
            _log.warning("não consegui enviar a ocorrência da partida agora", exc_info=True)

    async def take_over(self) -> None:
        """Passagem sem queda: espera a execução antiga largar a trava e só então abre o dela."""
        await wait_for_lock(
            self._acquire,
            self._clock,
            self._accepted,
            confirm_until=self._confirm_until,
            takeover_seconds=self._takeover_seconds(),
            log_seconds=self._log_seconds,
            poll_seconds=self._poll_seconds,
        )
        # Sob a trava, antes de virar dona: a antiga ainda gravou POWER depois que esta nascer.
        await self._process.refresh_power_ids()
        previous = self._shared_state.begin()
        pc = self._pc
        if (
            pc is not None
            and pc.release_orphans is not None
            and previous is not None
            and previous.outcome != "clean"
        ):
            # A antiga NÃO saiu de forma ordenada (foi derrubada ou morreu): ela não soltou o que
            # apertou. Numa saída ordenada ela mesma solta tudo. Só sai o que ela anotou: o resto
            # pode ser de uma pessoa de verdade. No laço da entrada, antes do primeiro comando.
            pc.on_lane(pc.release_orphans)
        if pc is not None and pc.resume_power is not None:
            pc.resume_power()  # a contagem de energia que a antiga deixou é desta execução
        self._diary.start()
        if pc is not None and pc.approvals is not None:
            pc.on_lane(pc.approvals.load_decisions)
            pc.on_lane(pc.approvals.note_api)
        if pc is not None and pc.files_access is not None:
            pc.on_lane(pc.files_access.take_over)
        await self._take_over_vacuum_within()
        # Dona logo depois da trava: o PC já atende. A arrumação da pasta e o preparo da TV (que
        # podem levar dezenas de segundos) não seguram mais a recusa `agent_starting`.
        self._owner.set()
        self._connection_mark.ready()
        _log.info("passagem concluída: esta execução é a dona do PC")
        self._tasks.append(asyncio.create_task(self._shared_state.tidy_folder(), name="tidy"))
        if self._tv is not None:
            await self.prepare_tv_within()
        self._start_background()
