"""Espera do aceite do aviso "Permitir depuração USB" que um pedido da pessoa deixou na TV.

A trava, a identidade da TV e a conexão são de quem a compõe (`AdbTv`, o `AcceptanceHost`).
"""

import asyncio
import logging
from collections.abc import Awaitable, Callable
from typing import Protocol

from uniover_agent.adapters.adb_authorization import AdbAuthorization
from uniover_agent.adapters.tv_adb_parsing import AdbOutput, DeviceState, parse_device_state
from uniover_agent.core.priority_lock import PriorityLock
from uniover_agent.core.tv.prompt_lease import PromptLeases
from uniover_agent.ports import AdbError, AdbPermissionState

_log = logging.getLogger(__name__)


class AcceptanceHost(Protocol):
    """O que a espera usa de quem a compõe."""

    @property
    def _lock(self) -> PriorityLock:
        """A mesma trava de todos os comandos do `adb`."""

    @property
    def _serial(self) -> str: ...

    @property
    def _authorization(self) -> AdbAuthorization: ...

    @property
    def _leases(self) -> PromptLeases | None: ...

    @property
    def _permission_state(self) -> str | None: ...

    def _may_prompt(self) -> bool:
        """O pedido da pessoa pode abrir o aviso da TV."""

    async def _exec(self, *args: str) -> AdbOutput:
        """Um comando do `adb` do PC."""

    async def _identity_mac(self) -> str | None:
        """O MAC da TV de agora; `None` se a TV não atende."""

    async def _adopt_accepted_locked(self) -> None:
        """A TV aceitou o aviso e o registro já foi gravado; quem chama já segura a trava."""

    async def _disconnect_unless_verified_locked(self) -> None:
        """Sem prova, desfaz a conexão; quem chama já segura a trava."""

    def _report_permission(
        self, state: AdbPermissionState, reason: str, detail: str = "", *, final: bool = False
    ) -> None:
        """Conta ao app o estado da permissão."""


class AdbAcceptanceWatch:
    """A continuação do toque enquanto o aviso está na tela. Dona da única tarefa de espera."""

    def __init__(
        self,
        host: AcceptanceHost,
        *,
        watch_seconds: float,
        poll_seconds: float,
        monotonic: Callable[[], float],
        sleep: Callable[[float], Awaitable[None]],
    ) -> None:
        self._host = host
        self._watch_seconds = watch_seconds
        self._poll_seconds = poll_seconds
        self._monotonic = monotonic
        self._sleep = sleep
        self.task: asyncio.Task[None] | None = None

    def watching(self) -> bool:
        return self.task is not None and not self.task.done()

    def start(self, snapshot: str | None) -> None:
        """Pedido da pessoa que deixou o aviso na tela: espera o aceite lendo só o estado (90 s)."""
        if not self._host._may_prompt():
            return
        if not self.watching():
            self.task = asyncio.create_task(self._acceptance_watch(snapshot))

    def detach(self) -> asyncio.Task[None] | None:
        """Entrega a tarefa a quem vai cancelá-la; a espera deixa de contar como em andamento."""
        task, self.task = self.task, None
        return task

    async def _acceptance_watch(self, snapshot: str | None) -> None:
        """Continuação do toque da pessoa: espera o aceite por até `watch_seconds` (90 s).

        **Nunca conecta** e não leva a marca de pedido da pessoa. Enquanto espera só lê `get-state`
        (a conexão do toque precisa ficar para ela ver o `device`). Quando a TV diz `device`,
        registra a permissão como `granted` (ainda não provada) e, como continuação do mesmo toque,
        roda sobre o transporte já autorizado dois comandos fixos de shell: desliga o vencimento de
        7 dias (`settings put`/`get`) e anota o serial (`getprop`). A prova (uma conexão nova) só
        acontece num pedido seguinte da pessoa.

        **Ao terminar** (aceite, fim da janela, recusa) desfaz a conexão com `adb disconnect`, a
        menos que a permissão esteja provada: o servidor do `adb` religa sozinho conexões TCP não
        provadas.

        É limitada no tempo (contagem e relógio, conferido de novo depois de esperar a trava) e só
        existe na memória: nada a retoma depois dos 90 s nem depois de reiniciar o agente.
        """
        host = self._host
        try:
            await self._watch_loop(snapshot)
        finally:
            try:
                async with host._lock:
                    await host._disconnect_unless_verified_locked()
            except Exception:
                _log.debug("adb disconnect ao fim da espera não confirmou")
        if (host._permission_state or "").startswith("pending"):
            # A janela acabou sem aceite: o aviso sumiu da TV e o app precisa saber.
            host._report_permission(
                "missing", "prompt_expired", "ninguém aceitou o aviso do ADB a tempo", final=True
            )

    async def _watch_loop(self, snapshot: str | None) -> None:
        host = self._host
        authorization = host._authorization
        poll = max(self._poll_seconds, 0.001)
        deadline = self._monotonic() + self._watch_seconds
        waited = 0.0
        while waited < self._watch_seconds and self._monotonic() <= deadline:
            await self._sleep(poll)
            waited += poll
            if host._leases is None or not host._leases.active:
                return  # a tela de espera fechou: o aviso não é mais esperado
            try:
                async with host._lock:
                    if self._monotonic() > deadline:
                        return  # esperou a trava além da janela: a continuação do toque acabou
                    output = await host._exec("-s", host._serial, "get-state")
                    if parse_device_state(output.text) is not DeviceState.DEVICE:
                        continue
                    mac = await host._identity_mac()
                    if not authorization.mark_granted(snapshot, mac):
                        return
                    await host._adopt_accepted_locked()
                    return
            except AdbError as exc:
                _log.debug("espera do aceite do ADB: %s", exc.code)
