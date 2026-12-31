"""O reenvio do `hello` fora do periódico: os campos que esperavam a API e o que mudou no PC."""

import asyncio
import logging
from collections.abc import Awaitable, Callable, Coroutine
from typing import Any

from uniover_agent.adapters import bitlocker
from uniover_agent.adapters.local_networks import WakeTarget
from uniover_agent.core.api_features import (
    HELLO_STARTUP_PROTECTOR_FEATURE,
    HELLO_UPTIME_FEATURE,
    HELLO_WAKE_MAC_FEATURE,
    ApiFeatures,
)
from uniover_agent.core.net_wake import device_mac

# O mesmo registro da composição da conexão: as linhas saem com o nome de sempre.
_log = logging.getLogger("uniover_agent")


class HelloAnnouncer:
    """Lê o tempo ligado e o MAC de acordar para o `hello` e o reenvia quando há algo a declarar.

    `hello_now` reenvia o `hello` na sessão aberta (sem sessão, não faz nada)."""

    def __init__(
        self,
        features: ApiFeatures,
        read_uptime: Callable[[], float | None],
        read_wake_target: Callable[[], WakeTarget | None],
        hello_now: Callable[[], Awaitable[None]],
    ) -> None:
        self._features = features
        self._read_uptime = read_uptime
        self._read_wake_target = read_wake_target
        self._hello_now = hello_now
        # O que ficou fora do último `hello` só por falta da confirmação desta conexão.
        self._held_back: set[str] = set()
        self._tasks: set[asyncio.Task[None]] = set()

    def hello_uptime_seconds(self) -> int | None:
        if not self._may_send(HELLO_UPTIME_FEATURE):
            return None
        # Fora do Windows não há leitura e o campo não vai.
        seconds = self._read_uptime()
        return None if seconds is None else int(seconds)

    def startup_protector(self) -> str | None:
        # What the service read, if it runs: this process has no right to ask Windows.
        return bitlocker.reported() if self._may_send(HELLO_STARTUP_PROTECTOR_FEATURE) else None

    def hello_wake_mac(self) -> str | None:
        if not self._may_send(HELLO_WAKE_MAC_FEATURE):
            return None
        # Sem placa que sirva, ou com um MAC que nenhum vizinho conseguiria mirar, o campo não vai.
        target = self._read_wake_target()
        return None if target is None else device_mac(target.mac)

    def on_api_answered(self) -> None:
        # A API desta conexão respondeu, com a mesma lista ou outra: o hello que saiu sem algum
        # campo (esperando a confirmação) pode levá-lo agora.
        if self._may_complete():
            self._start(self._hello_with_held_back())

    def hello_soon(self) -> None:
        # O que este PC declara mudou: o `hello` leva já, sem esperar o periódico.
        self._start(self._hello_with_change())

    def _may_send(self, feature: str) -> bool:
        # Só para a API que aceita o campo, e só depois de a consulta desta conexão responder: a
        # lista da conexão anterior não vale para uma API que pode ter voltado de versão.
        confirmed = self._features.supports_confirmed(feature)
        if not confirmed and self._features.supports(feature):
            self._held_back.add(feature)
        else:
            self._held_back.discard(feature)
        return confirmed

    def _may_complete(self) -> bool:
        return any(self._features.supports_confirmed(feature) for feature in self._held_back)

    async def _hello_with_held_back(self) -> None:
        # Conferido só quando a tarefa roda: se a lista ganhou algo, o `on_added` já montou um
        # hello completo e este não precisa sair.
        if not self._may_complete():
            return
        try:
            await self._hello_now()
        except Exception as exc:
            _log.info("hello com os campos novos fica para o periódico (%s)", type(exc).__name__)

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
