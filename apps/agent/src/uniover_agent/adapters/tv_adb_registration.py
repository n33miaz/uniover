"""O que a pessoa muda no registro da permissão do ADB: refazer (mesma TV) e esquecer.

A trava, a identidade da TV e a conexão são de quem herda (`AdbTv`).
"""

import logging
from abc import ABC, abstractmethod
from typing import Final

from uniover_agent.adapters.adb_authorization import (
    GATE_OTHER,
    GRANTED,
    REBIND_KEY_CHANGED,
    VERIFIED,
    AdbAuthorization,
)
from uniover_agent.adapters.tv_adb_acceptance import AdbAcceptanceWatch
from uniover_agent.core.priority_lock import PriorityLock
from uniover_agent.core.tv.adb_permission import AdbFailures
from uniover_agent.ports import (
    AdbIdentityUnconfirmed,
    AdbPermissionState,
    AdbUnreachable,
)

_log = logging.getLogger(__name__)

IDENTITY_MESSAGE: Final = "não deu para confirmar qual aparelho responde aqui; peça pelo app"


class AdbRegistration(ABC):
    """As mudanças no registro pedidas pela pessoa, sobre o estado de quem herda."""

    _lock: PriorityLock
    _authorization: AdbAuthorization
    _acceptance: AdbAcceptanceWatch
    _failures: AdbFailures
    _authorization_pending: bool
    _gate_reason: str
    _lost_from: str | None
    _permission_state: str | None
    _connected: bool

    @abstractmethod
    async def _identity_mac(self) -> str | None:
        """O MAC da TV de agora; `None` se a TV não atende."""

    @abstractmethod
    async def _disconnect_locked(self) -> None:
        """Desfaz o transporte no `adb`; quem chama já segura a trava."""

    @abstractmethod
    def _report_permission(
        self, state: AdbPermissionState, reason: str, detail: str = "", *, final: bool = False
    ) -> None:
        """Conta ao app o estado da permissão."""

    def _forget_state_of_the_old_registration(self, reason: str, detail: str) -> None:
        """O registro mudou a pedido da pessoa: o que se sabia da recusa e do aviso já não vale.

        Uma espera do aceite em andamento acaba aqui (o aviso era do registro antigo): o estado
        nunca fica preso em `pending`. Quem cancela não espera a tarefa: ela termina quando a
        trava (que quem chamou segura) for solta.
        """
        task = self._acceptance.detach()
        if task is not None and not task.done():
            task.cancel()
        self._failures.error = None
        self._authorization_pending = False
        self._gate_reason = GATE_OTHER
        self._lost_from = None
        self._permission_state = None
        self._report_permission("missing", reason, detail, final=True)

    async def rebind_registration(self) -> None:
        """A pessoa confirmou, no app, que o aparelho do endereço agora é a mesma TV.

        Refaz o registro da permissão para o MAC de agora. **Não conecta** a nada nem abre aviso: só
        lê a ARP e grava o registro. O pedido de permissão que vem depois é o de sempre, da pessoa.
        Só o comando `tv.adb.rebind.v1` chega aqui; nenhum caminho automático troca o aparelho do
        registro.
        """
        async with self._lock:
            mac = await self._identity_mac()
            if mac is None:
                raise AdbUnreachable("a TV não respondeu na rede")
            if not mac:
                raise AdbIdentityUnconfirmed(IDENTITY_MESSAGE)
            outcome = self._authorization.rebind(mac)
            self._connected = False
            await (
                self._disconnect_locked()
            )  # um transporte de antes não vale para o aparelho de agora
            _log.info("registro do ADB: pedido de refazer atendido (%s)", outcome)
            if outcome == REBIND_KEY_CHANGED:
                # A chave mudou: nada foi concedido; o pedido seguinte é o da chave nova.
                self._forget_state_of_the_old_registration(
                    "key_changed", "a chave do ADB deste PC mudou; a permissão antiga não vale"
                )
                return
            self._forget_state_of_the_old_registration(
                "rebound", "a pessoa confirmou que é a mesma TV; falta provar a permissão"
            )

    async def forget_registration(self) -> None:
        """Um pareamento novo (a pessoa o pediu): a permissão do ADB volta a exigir prova.

        Com o **mesmo aparelho** (MAC igual, ou ainda sem como ler) o registro só cai para `granted`
        (`forget_device`): chave e MAC ficam, e o pedido de permissão seguinte, da pessoa, refaz a
        prova (a TV só mostra o aviso se não confiar na chave). Só com **outro MAC** o registro é
        apagado: era de outra TV, e o app avisa a pessoa (`registration_cleared`). Não conecta a
        nada; só lê a ARP e desfaz um transporte antigo.
        """
        async with self._lock:
            try:
                mac = await self._identity_mac()
            except Exception:
                mac = None
            authorization = self._authorization
            record = authorization.record
            if record.mac and mac and mac != record.mac:
                authorization.clear()
                reason = "registration_cleared"
                detail = "pareamento novo com outro aparelho no endereço: registro apagado"
            elif record.state in (GRANTED, VERIFIED):
                authorization.forget_device()
                reason = "unproven"
                detail = "pareamento novo: a permissão volta a exigir prova"
            else:
                reason = "never"
                detail = "pareamento novo: nada registrado ainda"
            self._connected = False
            await self._disconnect_locked()
            _log.info("registro do ADB depois do pareamento novo: %s", reason)
            self._forget_state_of_the_old_registration(reason, detail)
