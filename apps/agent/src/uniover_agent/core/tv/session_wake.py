"""Wake-on-LAN no lugar da tecla `POWER`: o pacote, a janela de guarda e a espera pela TV."""

import logging
from collections.abc import Awaitable, Callable
from typing import Final

from uniover_agent.core.tv.session_types import TV_UNREACHABLE, TvSessionError
from uniover_agent.ports import Clock

# O nome do registro é o da sessão: é por ele que o diagnóstico agrupa as ocorrências.
_log = logging.getLogger("uniover_agent.core.tv.session")

# Depois do pacote de Wake-on-LAN, quanto esperar a TV atender e de quanto em quanto tempo olhar.
WAKE_ON_LAN_WAIT_SECONDS: Final = 25.0
WAKE_ON_LAN_POLL_SECONDS: Final = 2.5
# Depois do pacote mágico a TV está ligando: nesta janela `POWER` é recusado (ele a desligaria).
WAKE_ON_LAN_GUARD_SECONDS: Final = 60.0
# Antes de concluir que a TV está fora da rede, o teste de vida é repetido (rede lenta não conta).
WAKE_ON_LAN_LIVENESS_CHECKS: Final = 3
WAKE_ON_LAN_LIVENESS_PAUSE_SECONDS: Final = 1.0


class NetworkWake:
    """Liga a TV pela rede. Não conhece a sessão: `open_session` a abre quando a TV atende."""

    def __init__(self, clock: Clock) -> None:
        self._clock = clock
        # Até quando a TV está ligando por Wake-on-LAN (relógio monotônico).
        self._guard_until: float | None = None
        self._failed: list[Callable[[], None]] = []

    def on_failed(self, callback: Callable[[], None]) -> None:
        self._failed.append(callback)

    def guarding(self, now: float) -> bool:
        """O pacote saiu há pouco: a TV está ligando e uma tecla de energia a desligaria."""
        return self._guard_until is not None and now < self._guard_until

    async def off_the_network(self, liveness: Callable[[], Awaitable[bool]]) -> bool:
        """A TV não atende, depois de repetir o teste de vida (rede lenta não é "fora da rede")."""
        for check in range(WAKE_ON_LAN_LIVENESS_CHECKS):
            if await liveness():
                return False
            if check < WAKE_ON_LAN_LIVENESS_CHECKS - 1:
                await self._clock.sleep(WAKE_ON_LAN_LIVENESS_PAUSE_SECONDS)
        return True

    async def send(self, packet: Callable[[], Awaitable[bool]]) -> None:
        """Manda o pacote mágico e abre a janela de guarda; se ele não sai, nada é marcado."""
        if not await packet():
            raise TvSessionError(TV_UNREACHABLE, "não consegui enviar o sinal de ligar à TV")
        _log.info("TV fora da rede: enviei o Wake-on-LAN em vez da tecla POWER")
        self._guard_until = self._clock.monotonic() + WAKE_ON_LAN_GUARD_SECONDS

    async def follow(
        self,
        liveness: Callable[[], Awaitable[bool]],
        open_session: Callable[[], Awaitable[None]],
    ) -> None:
        """Acompanha a TV acordando: quando ela atende, abre a sessão (sem tecla nenhuma)."""
        waited = 0.0
        while waited < WAKE_ON_LAN_WAIT_SECONDS:
            await self._clock.sleep(WAKE_ON_LAN_POLL_SECONDS)
            waited += WAKE_ON_LAN_POLL_SECONDS
            if await liveness():
                try:
                    await open_session()
                except TvSessionError:
                    # A TV ligou; abrir a sessão fica para o próximo comando.
                    _log.debug("a TV ligou, mas a sessão ainda não abriu")
                return
        _log.warning(
            "enviei o Wake-on-LAN, mas a TV não respondeu; "
            "confira se ela aceita ligar pela rede (ligar com celular)"
        )
        for callback in self._failed:
            try:
                callback()
            except Exception:
                _log.exception("falha ao avisar que a TV não ligou pela rede")
