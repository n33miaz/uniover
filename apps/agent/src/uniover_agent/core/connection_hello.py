"""Montagem do anúncio (`agent.hello.v1`) da conexão, a partir do que o PC informa no momento."""

import logging
from collections.abc import Callable, Sequence
from typing import Any, Final

from uniover_agent.core.envelopes import EnvelopeFactory

# A capacidade que leva os ajustes do mouse no `hello` (ver `pc.mouse.v1` no contrato).
_PC_MOUSE_CAPABILITY: Final = "pc.mouse.v1"
# O maior `uptimeSeconds` que o contrato do `hello` aceita (10 anos): fora disso o campo não vai.
UPTIME_SECONDS_MAX: Final = 315_360_000
_log = logging.getLogger("uniover_agent.core.connection")


class HelloBuilder:
    """Lê o estado opcional a cada `hello`; o que falhar fica de fora, sem impedir a conexão."""

    def __init__(  # noqa: PLR0913 - dependências injetadas, todas necessárias
        self,
        envelopes: EnvelopeFactory,
        *,
        agent_version: str,
        capabilities: Sequence[str] | Callable[[], Sequence[str]],
        os_description: str | None,
        tv: tuple[str, str] | None,
        pc_mouse: Callable[[], dict[str, Any] | None] | None,
        uptime_seconds: Callable[[], int | None] | None,
        wake_mac: Callable[[], str | None] | None,
        startup_protector: Callable[[], str | None] | None = None,
        update_status: Callable[[], dict[str, Any] | None] | None,
    ) -> None:
        self._envelopes = envelopes
        self._agent_version = agent_version
        # Pode ser uma função: o `hello` (repetido a cada 5 minutos) passa a declarar uma capacidade
        # nova assim que a API disser que a aceita, sem reiniciar o agente.
        self._capabilities = capabilities
        # Opcionais do `hello` (sistema do PC; tipo e endereço da TV): só aparecem na tela do dono.
        self._os_description = os_description
        self._tv = tv
        # Os ajustes do mouse do Windows (lidos a cada `hello`, só com a capacidade declarada).
        self._pc_mouse = pc_mouse
        # Há quanto tempo o PC está ligado, lido a cada `hello` (`None`: o campo não vai, como numa
        # API que não o aceita). A API transforma em "ligado desde" com o relógio dela.
        self._uptime_seconds = uptime_seconds
        # O MAC que outro aparelho da rede mira para acordar este PC, lido a cada `hello` (a placa
        # em uso muda). `None`: o campo não vai.
        self._wake_mac = wake_mac
        self._startup_protector = startup_protector
        # Lido a cada `hello`: o estado da auto-atualização muda com o tempo.
        self._update_status = update_status

    def _declared(self) -> tuple[str, ...]:
        source = self._capabilities
        return tuple(source() if callable(source) else source)

    def _mouse_for(self, declared: Sequence[str]) -> dict[str, Any] | None:
        """`pcMouse` só vai com `pc.mouse.v1` declarada (uma API que não a lista recusaria o campo);
        uma leitura que falha só deixa o `hello` sem ele."""
        if self._pc_mouse is None or _PC_MOUSE_CAPABILITY not in declared:
            return None
        try:
            return self._pc_mouse()
        except Exception:
            _log.exception("não consegui ler os ajustes do mouse")
            return None

    def _uptime_for_hello(self) -> int | None:
        """O tempo ligado, se lido e dentro do contrato; uma leitura que falha ou foge da faixa só
        deixa o `hello` sem ele (o agente nunca deixa de conectar por isso)."""
        if self._uptime_seconds is None:
            return None
        try:
            seconds = self._uptime_seconds()
        except Exception:
            _log.exception("não consegui ler há quanto tempo o PC está ligado")
            return None
        if seconds is None or isinstance(seconds, bool) or not isinstance(seconds, int):
            return None
        if not 0 <= seconds <= UPTIME_SECONDS_MAX:
            _log.warning("tempo ligado fora do contrato (%s s); o hello segue sem ele", seconds)
            return None
        return seconds

    def _wake_mac_for_hello(self) -> str | None:
        """O MAC de acordar este PC; uma leitura que falha só deixa o `hello` sem ele."""
        if self._wake_mac is None:
            return None
        try:
            return self._wake_mac()
        except Exception:
            _log.exception("não consegui ler o MAC para acordar este PC")
            return None

    def build(
        self, *, instance_id: str | None, handover: bool, swap_from: str | None
    ) -> dict[str, Any]:
        declared = self._declared()
        pc_mouse = self._mouse_for(declared)
        uptime_seconds = self._uptime_for_hello()
        wake_mac = self._wake_mac_for_hello()
        protector = self._startup_protector() if self._startup_protector else None
        update: dict[str, Any] | None = None
        if self._update_status is not None:
            try:
                update = self._update_status()
            except Exception:
                _log.exception("não consegui ler o estado da atualização")
        try:
            return self._envelopes.hello(
                self._agent_version,
                declared,
                os_description=self._os_description,
                tv=self._tv,
                update=update,
                instance_id=instance_id,
                handover=handover,
                swap_from=swap_from,
                pc_mouse=pc_mouse,
                uptime_seconds=uptime_seconds,
                wake_mac=wake_mac,
                startup_protector=protector,
            )
        except ValueError:
            if update is None:
                raise
            # Sem o estado da atualização o agente ainda conecta, nunca fica fora do ar por ele.
            _log.warning("estado da atualização fora do contrato; o hello segue sem ele")
            return self._envelopes.hello(
                self._agent_version,
                declared,
                os_description=self._os_description,
                tv=self._tv,
                instance_id=instance_id,
                handover=handover,
                swap_from=swap_from,
                pc_mouse=pc_mouse,
                uptime_seconds=uptime_seconds,
                wake_mac=wake_mac,
                startup_protector=protector,
            )
