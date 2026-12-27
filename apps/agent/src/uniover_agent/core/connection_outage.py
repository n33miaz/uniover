"""A queda em curso da conexão: o que vai ao registro e o que vira diagnóstico na volta."""

import logging
from dataclasses import dataclass, field
from typing import Final

from uniover_agent.core.diagnostics import DiagnosticsRecorder
from uniover_agent.ports import Clock

# O nome do laço de conexão: as linhas da queda seguem no registro com a mesma origem.
_log = logging.getLogger("uniover_agent.core.connection")

# Numa queda, a primeira falha vai ao registro; as repetidas viram um resumo de tempos em tempos,
# para não empurrar para fora do arquivo rotativo o histórico que explica a falha.
OUTAGE_SUMMARY_SECONDS: Final = 5 * 60.0
# A partir desta duração, a volta da conexão também gera uma ocorrência de diagnóstico.
LONG_OUTAGE_SECONDS: Final = 5 * 60.0


@dataclass(slots=True)
class _Outage:
    """Uma queda em curso: da primeira falha até o próximo `hello` enviado."""

    started: float
    reported_at: float
    last_status: str
    # Tentativas de conectar sem sucesso (a perda de uma conexão que estava de pé não conta).
    attempts: int
    # Falhas inesperadas cuja pilha já foi ao registro nesta queda.
    traced: set[str] = field(default_factory=set)


class OutageLog:
    """Conta as falhas de uma queda, da primeira até a conexão voltar."""

    def __init__(self, clock: Clock, recorder: DiagnosticsRecorder | None) -> None:
        self._clock = clock
        self._recorder = recorder
        self._outage: _Outage | None = None

    @property
    def active(self) -> bool:
        return self._outage is not None

    def note_loss(self, status: str, *, established: bool) -> int:
        """Conta a falha na queda em curso (ou abre uma) e devolve o nível do registro dela:
        `INFO` na primeira; `DEBUG` nas repetidas, que aparecem no resumo periódico."""
        now = self._clock.monotonic()
        outage = self._outage
        if outage is None:
            self._outage = _Outage(now, now, status, attempts=0 if established else 1)
            return logging.INFO
        outage.attempts += 1
        outage.last_status = status
        if now - outage.reported_at >= OUTAGE_SUMMARY_SECONDS:
            outage.reported_at = now
            _log.info(
                "ainda sem conexão há %.0f s (tentativas sem sucesso: %d; último status: %s)",
                now - outage.started,
                outage.attempts,
                status,
            )
        return logging.DEBUG

    def first_trace(self, status: str) -> bool:
        """A pilha de cada falha inesperada diferente vai ao registro uma vez por queda."""
        outage = self._outage
        if outage is None:
            return True
        if status in outage.traced:
            return False
        outage.traced.add(status)
        return True

    def note_recovery(self) -> None:
        """Fecha a queda em curso, se houver: registra a duração e, se foi longa, o diagnóstico."""
        outage = self._outage
        if outage is None:
            return
        self._outage = None
        seconds = self._clock.monotonic() - outage.started
        summary = (
            f"conexão restabelecida após {seconds:.0f} s de queda (tentativas sem sucesso: "
            f"{outage.attempts}; último status: {outage.last_status})"
        )
        _log.info("%s", summary)
        if seconds >= LONG_OUTAGE_SECONDS and self._recorder is not None:
            self._recorder.record(
                "connection.outage_recovered", "warn", summary, component="connection"
            )
