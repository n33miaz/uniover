"""Espera do aceite do aviso "Permitir depuração USB" que um pedido da pessoa deixou na TV.

A trava, a identidade da TV e a conexão são de quem herda (`AdbTv`).
"""

import asyncio
import logging
from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable

from uniover_agent.adapters.adb_authorization import AdbAuthorization
from uniover_agent.adapters.tv_adb_parsing import AdbOutput, DeviceState, parse_device_state
from uniover_agent.core.priority_lock import PriorityLock
from uniover_agent.core.tv.adb_permission import AdbFailures
from uniover_agent.core.tv.prompt_lease import PromptLeases
from uniover_agent.ports import AdbError, AdbPermissionState

_log = logging.getLogger(__name__)


class AdbAcceptanceWatch(ABC):
    """A continuação do toque enquanto o aviso está na tela, sobre o estado de quem herda."""

    _lock: PriorityLock
    _authorization: AdbAuthorization
    _leases: PromptLeases | None
    _failures: AdbFailures
    _pairing_task: asyncio.Task[None] | None
    _pairing_watch_seconds: float
    _pairing_poll_seconds: float
    _monotonic: Callable[[], float]
    _sleep: Callable[[float], Awaitable[None]]
    _serial: str
    _connected: bool
    _authorization_pending: bool
    _permission_state: str | None

    @abstractmethod
    def _may_prompt(self) -> bool:
        """O pedido da pessoa pode abrir o aviso da TV."""

    @abstractmethod
    async def _exec(self, *args: str) -> AdbOutput:
        """Um comando do `adb` do PC."""

    @abstractmethod
    async def _identity_mac(self) -> str | None:
        """O MAC da TV de agora; `None` se a TV não atende."""

    @abstractmethod
    async def _finish_pairing_locked(self) -> None:
        """O que roda uma vez sobre a permissão dada; quem chama já segura a trava."""

    @abstractmethod
    async def _disconnect_unless_verified_locked(self) -> None:
        """Sem prova, desfaz a conexão; quem chama já segura a trava."""

    @abstractmethod
    def _report_permission(
        self, state: AdbPermissionState, reason: str, detail: str = "", *, final: bool = False
    ) -> None:
        """Conta ao app o estado da permissão."""

    def _watching_for_acceptance(self) -> bool:
        task = self._pairing_task
        return task is not None and not task.done()

    def _watch_for_acceptance(self, snapshot: str | None) -> None:
        """Pedido da pessoa que deixou o aviso na tela: espera o aceite lendo só o estado (90 s)."""
        if not self._may_prompt():
            return
        task = self._pairing_task
        if task is None or task.done():
            self._pairing_task = asyncio.create_task(self._acceptance_watch(snapshot))

    async def _acceptance_watch(self, snapshot: str | None) -> None:
        """Continuação do toque da pessoa: espera o aceite por até `pairing_watch_seconds` (90 s).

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
        try:
            await self._watch_loop(snapshot)
        finally:
            try:
                async with self._lock:
                    await self._disconnect_unless_verified_locked()
            except Exception:
                _log.debug("adb disconnect ao fim da espera não confirmou")
        if (self._permission_state or "").startswith("pending"):
            # A janela acabou sem aceite: o aviso sumiu da TV e o app precisa saber.
            self._report_permission(
                "missing", "prompt_expired", "ninguém aceitou o aviso do ADB a tempo", final=True
            )

    async def _watch_loop(self, snapshot: str | None) -> None:
        authorization = self._authorization
        poll = max(self._pairing_poll_seconds, 0.001)
        deadline = self._monotonic() + self._pairing_watch_seconds
        waited = 0.0
        while waited < self._pairing_watch_seconds and self._monotonic() <= deadline:
            await self._sleep(poll)
            waited += poll
            if self._leases is None or not self._leases.active:
                return  # a tela de espera fechou: o aviso não é mais esperado
            try:
                async with self._lock:
                    if self._monotonic() > deadline:
                        return  # esperou a trava além da janela: a continuação do toque acabou
                    output = await self._exec("-s", self._serial, "get-state")
                    if parse_device_state(output.text) is not DeviceState.DEVICE:
                        continue
                    mac = await self._identity_mac()
                    if not authorization.mark_granted(snapshot, mac):
                        return
                    self._failures.error = None
                    self._authorization_pending = False
                    self._connected = True
                    self._report_permission("granted", "accepted", final=True)
                    await self._finish_pairing_locked()
                    return
            except AdbError as exc:
                _log.debug("espera do aceite do ADB: %s", exc.code)
