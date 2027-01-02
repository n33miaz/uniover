"""TV offline: a espera crescente entre aberturas e o registro sem barulho."""

import logging
from collections.abc import Callable

from uniover_agent.core.tv.session_defaults import COMMAND_RETRY_FLOOR_SECONDS
from uniover_agent.core.tv.session_types import TV_UNREACHABLE, OpeningFailures, TvSessionError
from uniover_agent.ports import Clock

# O nome do registro é o da sessão: é por ele que o diagnóstico agrupa as ocorrências.
_log = logging.getLogger("uniover_agent.core.tv.session")


class OfflineBackoff:
    """Conta as aberturas sem resposta e diz quando tentar de novo, sobre `OpeningFailures`."""

    def __init__(  # noqa: PLR0913 - limites e injeções da espera ficam juntos
        self,
        clock: Clock,
        opening: OpeningFailures,
        *,
        retry_steps: tuple[float, ...],
        jitter: float,
        rng: Callable[[], float],
        offline_summary_seconds: float,
    ) -> None:
        self._clock = clock
        self._opening = opening
        self._retry_steps = retry_steps
        self._jitter = jitter
        self._rng = rng
        self._offline_summary_seconds = offline_summary_seconds

    def raise_if_cooling_down(self, *, interactive: bool) -> None:
        """TV offline e ainda dentro da espera: falha na hora, sem tocar na rede."""
        if self._opening.offline_since is None:
            return
        now = self._clock.monotonic()
        if now >= self._opening.next_attempt_at:
            return
        last = self._opening.last_attempt_at
        if interactive and last is not None and now - last >= COMMAND_RETRY_FLOOR_SECONDS:
            return
        raise TvSessionError(TV_UNREACHABLE, "a TV está offline; tento de novo em instantes")

    def end_wait(self) -> None:
        """A próxima abertura não espera; a TV segue contando como offline até abrir."""
        self._opening.next_attempt_at = 0.0

    def _retry_delay(self) -> float:
        step = self._retry_steps[min(self._opening.count - 1, len(self._retry_steps) - 1)]
        return max(0.0, step * (1 + self._jitter * (2 * self._rng() - 1)))

    def note_unreachable(self, reason: str) -> None:
        now = self._clock.monotonic()
        self._opening.count += 1
        self._opening.next_attempt_at = now + self._retry_delay()
        if self._opening.offline_since is None:
            self._opening.offline_since = now
            self._opening.last_summary = now
            _log.warning("a TV ficou offline (%s); tento de novo com espera crescente", reason)
        elif (
            self._opening.last_summary is not None
            and now - self._opening.last_summary >= self._offline_summary_seconds
        ):
            self._opening.last_summary = now
            _log.info(
                "a TV segue offline há %.0f min (%d tentativas)",
                (now - self._opening.offline_since) / 60,
                self._opening.count,
            )

    def note_online(self) -> None:
        if self._opening.offline_since is not None:
            _log.info(
                "a TV voltou depois de %.0f s offline (%d tentativas)",
                self._clock.monotonic() - self._opening.offline_since,
                self._opening.count,
            )
        self.reset()

    def reset(self) -> None:
        self._opening.offline_since = None
        self._opening.count = 0
        self._opening.next_attempt_at = 0.0
        self._opening.last_summary = None
