"""Os tempos de cada ligar ou desligar da TV, numa linha do registro: nunca endereço nem nome."""

import logging
from collections.abc import Callable
from typing import Final, Literal

from uniover_agent.core.domain import TvState

# O nome do registro é o da sessão: é por ele que o diagnóstico agrupa as ocorrências.
_log = logging.getLogger("uniover_agent.core.tv.session")

PowerMark = Literal["pacote", "tecla", "rede", "leu_desligada", "leu_ligada", "sessao", "publicado"]
_MARKS: Final[tuple[PowerMark, ...]] = (
    "pacote",
    "tecla",
    "rede",
    "leu_desligada",
    "leu_ligada",
    "sessao",
    "publicado",
)
# A tecla `POWER` comum não espera a TV: a linha dela sai com o estado publicado ou passado isto.
LINGER_SECONDS: Final = 10.0


def published_power(state: TvState) -> bool | None:
    """Ligada ou desligada, como o estado publicado diz; `None` quando ele não diz."""
    if state.power != "unknown":
        return state.power == "on"
    return False if state.mode in {"off", "standby"} else None


class PowerTiming:
    """Uma ação em andamento: o instante do comando e o primeiro de cada passo depois dele."""

    def __init__(self, action: str, started: float, goal: bool | None) -> None:
        self.action = action
        self.started = started
        self.goal = goal
        self.marks: dict[PowerMark, float] = {}
        # O pacote deste pedido saiu: quem espera a TV é que encerra a linha.
        self.following = False
        # A tecla já saiu e a linha só espera o estado publicado.
        self.outcome: str | None = None

    def note(self, mark: PowerMark, now: float) -> None:
        self.marks.setdefault(mark, now - self.started)

    def line(self, outcome: str) -> str:
        steps = (
            f"{mark}={self.marks[mark]:.2f}" if mark in self.marks else f"{mark}=-"
            for mark in _MARKS
        )
        return " ".join((f"desfecho={outcome}", *steps))


class PowerTimings:
    """As ações em andamento (um pedido pode chegar enquanto o anterior ainda liga a TV)."""

    def __init__(self, monotonic: Callable[[], float]) -> None:
        self._monotonic = monotonic
        self._active: list[PowerTiming] = []

    def begin(self, action: str, goal: bool | None) -> PowerTiming:
        timing = PowerTiming(action, self._monotonic(), goal)
        self._active.append(timing)
        return timing

    def mark(self, mark: PowerMark) -> None:
        for timing in self._active:
            timing.note(mark, self._monotonic())

    def published(self, state: TvState) -> None:
        power = published_power(state)
        if power is None:
            return
        for timing in list(self._active):
            sent = "pacote" in timing.marks or "tecla" in timing.marks
            # Sem tecla nem pacote, só conta o estado pedido (a TV já estava assim).
            if power is timing.goal or (timing.goal is None and sent):
                timing.note("publicado", self._monotonic())
                if timing.outcome is not None:
                    self.end(timing, timing.outcome)

    def end(self, timing: PowerTiming, outcome: str) -> None:
        if timing in self._active:
            self._active.remove(timing)
            _log.info("tempos de %s em s: %s", timing.action, timing.line(outcome))

    def end_when_published(self, timing: PowerTiming, outcome: str) -> None:
        timing.outcome = outcome
        if "publicado" in timing.marks:
            self.end(timing, outcome)

    def expire(self) -> None:
        now = self._monotonic()
        for timing in list(self._active):
            if timing.outcome is not None and now - timing.started >= LINGER_SECONDS:
                self.end(timing, timing.outcome)
