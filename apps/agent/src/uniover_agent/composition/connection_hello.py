"""O reenvio do `hello` fora do periódico: o tempo ligado que esperava a API e o que mudou no PC."""

import asyncio
import logging
from collections.abc import Awaitable, Callable, Coroutine
from typing import Any

from uniover_agent.core.api_features import HELLO_UPTIME_FEATURE, ApiFeatures

# O mesmo registro da composição da conexão: as linhas saem com o nome de sempre.
_log = logging.getLogger("uniover_agent")


class HelloAnnouncer:
    """Lê o tempo ligado para o `hello` e o reenvia quando há algo novo a declarar.

    `hello_now` reenvia o `hello` na sessão aberta (sem sessão, não faz nada)."""

    def __init__(
        self,
        features: ApiFeatures,
        read_uptime: Callable[[], float | None],
        hello_now: Callable[[], Awaitable[None]],
    ) -> None:
        self._features = features
        self._read_uptime = read_uptime
        self._hello_now = hello_now
        # O último `hello` saiu sem o tempo ligado só por falta da confirmação desta conexão.
        self._uptime_held_back = False
        self._tasks: set[asyncio.Task[None]] = set()

    def hello_uptime_seconds(self) -> int | None:
        # Só para a API que aceita o campo, e só depois de a consulta desta conexão responder: a
        # lista da conexão anterior não vale para uma API que pode ter voltado de versão.
        if not self._features.supports_confirmed(HELLO_UPTIME_FEATURE):
            self._uptime_held_back = self._features.supports(HELLO_UPTIME_FEATURE)
            return None
        self._uptime_held_back = False
        # Fora do Windows não há leitura e o campo não vai.
        seconds = self._read_uptime()
        return None if seconds is None else int(seconds)

    def on_api_answered(self) -> None:
        # A API desta conexão respondeu, com a mesma lista ou outra: o hello que saiu sem o tempo
        # ligado (esperando a confirmação) pode levá-lo agora.
        if self._uptime_held_back and self._features.supports_confirmed(HELLO_UPTIME_FEATURE):
            self._start(self._hello_with_uptime())

    def hello_soon(self) -> None:
        # O que este PC declara mudou: o `hello` leva já, sem esperar o periódico.
        self._start(self._hello_with_change())

    async def _hello_with_uptime(self) -> None:
        # Conferido só quando a tarefa roda: se a lista ganhou algo, o `on_added` já montou um
        # hello com o tempo ligado e este não precisa sair.
        if not self._uptime_held_back:
            return
        try:
            await self._hello_now()
        except Exception as exc:
            _log.info("hello com o tempo ligado fica para o periódico (%s)", type(exc).__name__)

    async def _hello_with_change(self) -> None:
        try:
            await self._hello_now()
        except Exception as exc:
            _log.info("hello com a mudança fica para o periódico (%s)", type(exc).__name__)

    def _start(self, hello: Coroutine[Any, Any, None]) -> None:
        # A referência segura a tarefa até ela terminar.
        task = asyncio.get_running_loop().create_task(hello)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
