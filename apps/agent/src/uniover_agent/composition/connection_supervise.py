"""A conexão com a API e o vigia do endereço da TV, mantidos juntos até ela acabar."""

import asyncio
from typing import Any

from uniover_agent.adapters.system_clock import SystemClock
from uniover_agent.care_setup import DiagnosticsKit
from uniover_agent.core import ConnectionSupervisor, TvRelocator
from uniover_agent.core.supervision import run_supervised
from uniover_agent.ports import Clock


async def supervise(  # noqa: PLR0913 - o vigia, o relógio e os ganchos da passagem, todos nomeados
    supervisor: ConnectionSupervisor,
    relocator: TvRelocator | None,
    *,
    clock: Clock | None = None,
    kit: DiagnosticsKit | None = None,
    ready: asyncio.Event | None = None,
    takeover: asyncio.Task[None] | None = None,
) -> bool:
    """Mantém a conexão com a API até ela acabar; devolve `True` se a TV mudou de endereço.

    Mudou de endereço: o novo já está gravado no arquivo, e a conexão com a API cai para `main`
    recomeçar com ele. Sem derrubá-la, o canal antigo, aberto, faria a API recusar o novo por
    "substituído" e custaria um minuto de espera.

    Na passagem sem queda, `ready` abre quando esta execução já é a dona da instalação e a TV está
    preparada (o vigia do endereço da TV só começa aí) e `takeover` é a tarefa que espera a anterior
    sair: se ela falhar (`HandoverTimeout`), a falha sobe daqui.
    """
    connection = asyncio.create_task(supervisor.run())

    async def locate() -> None:
        if ready is not None:
            await ready.wait()
        assert relocator is not None  # noqa: S101 - só é agendada quando há vigia
        await relocator.run()

    # Um erro do vigia do endereço não pode passar por "a TV mudou": ele é registrado e recomeça.
    watch = (
        asyncio.create_task(
            run_supervised(
                "tv.endereco",
                locate,
                clock=clock or SystemClock(),
                recorder=kit.recorder if kit is not None else None,
            )
        )
        if relocator is not None
        else None
    )
    tasks = [task for task in (connection, watch, takeover) if task is not None]
    try:
        waiting: set[asyncio.Task[Any]] = set(tasks)
        while True:
            done, waiting = await asyncio.wait(waiting, return_when=asyncio.FIRST_COMPLETED)
            if takeover is not None and takeover in done:
                takeover.result()  # a espera falhou: sobe `HandoverTimeout`
                if connection not in done and watch not in done:
                    continue  # a passagem terminou bem: a conexão e o vigia seguem
            break
        if connection.done():
            connection.result()
            return False
        return True
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
