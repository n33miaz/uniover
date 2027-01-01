"""Wake-on-LAN no lugar da tecla `POWER`: o pacote, a janela de guarda e a espera pela TV."""

import logging
from collections.abc import Awaitable, Callable
from typing import Final

from uniover_agent.core.tv.session_types import TV_UNREACHABLE, TvSessionError
from uniover_agent.ports import Clock

# O nome do registro é o da sessão: é por ele que o diagnóstico agrupa as ocorrências.
_log = logging.getLogger("uniover_agent.core.tv.session")

# Depois do primeiro pacote de Wake-on-LAN, quanto esperar a TV atender. Enquanto ela não atende, o
# pacote é repetido neste intervalo: um pode se perder, e há TV que só obedece algum tempo depois de
# desligada.
WAKE_ON_LAN_WAIT_SECONDS: Final = 40.0
WAKE_ON_LAN_REPEAT_SECONDS: Final = 1.0
# Depois do pacote mágico a TV está ligando: nesta janela `POWER` é recusado (ele a desligaria).
WAKE_ON_LAN_GUARD_SECONDS: Final = 60.0
# Antes de concluir que a TV está fora da rede, o teste de vida é repetido (rede lenta não conta).
WAKE_ON_LAN_LIVENESS_CHECKS: Final = 3
WAKE_ON_LAN_LIVENESS_PAUSE_SECONDS: Final = 1.0


class NetworkWake:
    """Liga a TV pela rede. Não conhece a sessão: `answered` cuida dela quando a TV atende."""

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

    def finished(self) -> None:
        """A TV já subiu e o pedido teve desfecho: a janela de guarda não vale mais."""
        self._guard_until = None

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
        packet: Callable[[], Awaitable[bool]],
        liveness: Callable[[], Awaitable[bool]],
        answered: Callable[[bool], Awaitable[bool]],
        *,
        check_now: bool = False,
    ) -> None:
        """Repete o pacote até a TV atender e `answered` dar o pedido por encerrado.

        `answered` recebe se é a primeira resposta da TV; com `False` (o controle ainda não abriu)
        o pacote segue até o prazo. Um pacote que não sai não encerra a espera: o próximo pode sair.
        `check_now`: o primeiro teste de vida sai junto do pacote, que não esperou por teste nenhum.
        """
        on_network = False
        sent_at = self._clock.monotonic()
        until = sent_at + WAKE_ON_LAN_WAIT_SECONDS
        checking = WAKE_ON_LAN_REPEAT_SECONDS if check_now else 0.0
        while sent_at < until:
            # O teste de vida de uma TV calada demora: o tempo do anterior é descontado da pausa.
            await self._clock.sleep(max(WAKE_ON_LAN_REPEAT_SECONDS - checking, 0.0))
            started = self._clock.monotonic()
            if await liveness():
                first, on_network = not on_network, True
                if await answered(first):
                    return
            now = self._clock.monotonic()
            checking = now - started
            # Um teste mais rápido que o anterior não adianta o pacote: no máximo um por intervalo.
            await self._clock.sleep(max(sent_at + WAKE_ON_LAN_REPEAT_SECONDS - now, 0.0))
            sent_at = self._clock.monotonic()
            if sent_at < until:
                await packet()
        if on_network:
            _log.warning("a TV voltou à rede, mas não abriu o controle; não sei se ela ligou")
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
