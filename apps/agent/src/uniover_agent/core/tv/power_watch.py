"""Vigia da energia da TV: lê de tempos em tempos se ela está ligada, também com a sessão aberta.

Só para a TV que responde à pergunta por uma leitura avulsa (o REST da Samsung) e não avisa sozinha
que alguém a ligou ou desligou pelo controle dela. Cada leitura é um GET: não abre o canal do
controle, não manda tecla e não conta como uso, então a sessão hiberna no prazo de sempre. Quem
decide o que a leitura muda é a sessão (`note_power_read`); aqui só se conta o tempo.
"""

import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Final

from uniover_agent.core.tv.presence import SILENT_PROBES, TvPowerRead
from uniover_agent.ports import Clock

_log = logging.getLogger(__name__)

# Uma TV calada há muito, sem ninguém olhando, é lida no ritmo do vigia do endereço.
SILENT_SECONDS: Final = 60.0


@dataclass(frozen=True, slots=True)
class WatchPace:
    """De quanto em quanto tempo se lê a energia; cada valor vem de `Settings`."""

    watch_seconds: float = 3.0
    # Por quanto tempo vale um `tv.wake.v1` (o controle aberto no app) e um comando de energia.
    watch_ttl_seconds: float = 150.0
    after_tap_seconds: float = 60.0
    idle_seconds: float = 20.0
    silent_limit: int = 20


class PowerWatch:
    def __init__(
        self,
        clock: Clock,
        read: Callable[[], Awaitable[TvPowerRead]],
        note: Callable[[TvPowerRead, int], None],
        *,
        epoch: Callable[[], int],
        pace: WatchPace | None = None,
    ) -> None:
        """`note` recebe a leitura e a época da sessão (`epoch`) de quando ela começou."""
        self._clock = clock
        self._read = read
        self._note = note
        self._epoch = epoch
        self._pace = pace or WatchPace()
        self._watched_until = 0.0
        self._silent = 0

    def control_opened(self) -> None:
        """O app mostra o controle desta TV agora."""
        self._watch_for(self._pace.watch_ttl_seconds)

    def power_commanded(self) -> None:
        """Alguém mandou ligar ou desligar: a mudança vem aí."""
        self._watch_for(self._pace.after_tap_seconds)

    def _watch_for(self, seconds: float) -> None:
        self._watched_until = max(self._watched_until, self._clock.monotonic() + seconds)

    def interval(self) -> float:
        if self._clock.monotonic() < self._watched_until:
            return self._pace.watch_seconds
        if self._silent >= self._pace.silent_limit:
            return max(SILENT_SECONDS, self._pace.idle_seconds)
        return self._pace.idle_seconds

    async def run(self) -> None:
        """Lê até ser cancelado, uma leitura por vez."""
        while True:
            waited = 0.0
            # Em passos curtos: o controle aberto no meio de uma espera longa a encurta.
            while (left := self.interval() - waited) > 0:
                step = min(left, self._pace.watch_seconds)
                await self._clock.sleep(step)
                waited += step
            await self.read_once()

    async def read_once(self) -> None:
        epoch = self._epoch()
        try:
            result = await self._read()
        except Exception as exc:
            # Só o tipo: a mensagem pode trazer o endereço da TV.
            _log.warning("falha ao ler a energia da TV (%s)", type(exc).__name__)
            return
        self._silent = self._silent + 1 if result in SILENT_PROBES else 0
        self._note(result, epoch)
