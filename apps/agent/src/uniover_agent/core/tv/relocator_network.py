"""Acompanha as redes do PC: troca estável de rede e volta da rede depois de sumir."""

import logging
from collections.abc import Awaitable, Callable, Collection

from uniover_agent.ports import Clock

_log = logging.getLogger(__name__)


class NetworkChangeTracker:
    """O estado que distingue uma troca de rede de verdade de uma placa que oscila."""

    def __init__(  # noqa: PLR0913 - cada argumento é uma injeção ou um limite
        self,
        clock: Clock,
        signature: Callable[[], Awaitable[Collection[str]]] | None,
        *,
        stable_seconds: float,
        burst_interval_seconds: float,
        memory_seconds: float,
        poll_seconds: float,
    ) -> None:
        self._clock = clock
        self._signature = signature
        self.poll_seconds = max(0.1, poll_seconds)
        self._stable_seconds = stable_seconds
        self._burst_interval = burst_interval_seconds
        self._memory = memory_seconds
        self._last_network: frozenset[str] | None = None
        self._candidate: tuple[frozenset[str], float] | None = None
        self._seen: dict[frozenset[str], float] = {}
        self._last_burst: float | None = None
        self.burst_is_new = False
        self._signature_failed = False
        self._changed = False
        # A rede do PC sumiu (nenhuma placa com endereço) e, quando voltar, a TV é conferida já.
        self._lost = False
        self._back = False
        self._last_back: float | None = None

    @property
    def enabled(self) -> bool:
        return self._signature is not None

    def take_back(self) -> bool:
        back = self._back
        self._back = False
        return back

    def _note_back(self, now: float) -> None:
        """A rede voltou depois de sumir: vale uma conferência já, no máximo uma por intervalo.

        Placa que cai e volta a noite toda (TV desligada) não vira uma conferência a cada volta.
        """
        last = self._last_back
        if last is not None and now - last < self._burst_interval:
            return
        self._last_back = now
        self._back = True

    async def poll(self) -> bool:
        """Lê as redes do PC; devolve `True` se houve troca estável ou volta da rede não tratada."""
        if self._signature is None:
            return False
        try:
            current = frozenset(await self._signature())
        except Exception:
            # Uma vez só: a leitura roda a cada poucos segundos e não pode encher o registro.
            if not self._signature_failed:
                _log.exception("falha ao ler a rede do PC")
            self._signature_failed = True
            return self._changed or self._back
        self._signature_failed = False
        # Sem rede nenhuma a placa está caindo ou subindo: espera a rede voltar para comparar.
        if not current:
            self._lost = True
            return self._changed or self._back
        now = self._clock.monotonic()
        if self._lost:
            # O roteador voltou (ou o cabo, ou o Wi-Fi): a TV pode já estar lá.
            self._lost = False
            self._note_back(now)
        if self._last_network is None:
            self._accept(current, now)  # a primeira leitura é só a base
        elif current == self._last_network:
            self._candidate = None  # a oscilação voltou ao que era: não houve troca
            self._seen[current] = now
        elif self._candidate is None or self._candidate[0] != current:
            self._candidate = (current, now)
        elif now - self._candidate[1] >= self._stable_seconds:
            self._settle(current, now)
        return self._changed or self._back

    def _accept(self, current: frozenset[str], now: float) -> None:
        self._last_network = current
        self._candidate = None
        self._seen[current] = now
        for network, seen_at in list(self._seen.items()):
            if now - seen_at > self._memory:
                del self._seen[network]

    def _settle(self, current: frozenset[str], now: float) -> None:
        """A rede nova ficou estável: vale uma rajada, se é nova ou se faz tempo da última."""
        seen_at = self._seen.get(current)
        is_new = seen_at is None or now - seen_at > self._memory
        self._accept(current, now)
        recent = self._last_burst is not None and now - self._last_burst < self._burst_interval
        if is_new or not recent:
            self._changed = True
            self.burst_is_new = is_new
            self._last_burst = now

    async def take_change(self) -> bool:
        await self.poll()
        changed = self._changed  # a volta da mesma rede não é troca (ver `TvRelocator.step`)
        self._changed = False
        if changed:
            _log.info("o PC mudou de rede; procurando a TV já")
        return changed
