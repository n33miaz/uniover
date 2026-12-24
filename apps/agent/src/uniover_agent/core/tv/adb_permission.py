"""Estado da permissão do ADB na TV, contado ao app: `granted`, `missing` ou `pending`.

O adaptador do ADB é quem sabe (ver `AdbPermissionSink`); aqui o estado só é guardado, repassado a
quem ouve (o publicador do `tv.state.v1`, que avisa o celular) e anotado no diagnóstico, para o
administrador ver em Sistema **por que** o agente se recusou a conectar (IP novo, chave trocada,
a TV recusou a chave, nenhum toque provou a permissão).

Nada aqui fala com a TV nem abre aviso nenhum: só repassa o que o adaptador já viu.
"""

import logging
import time
from collections.abc import Callable
from typing import Final, get_args

from uniover_agent.ports import AdbPermissionState
from uniover_agent.ports.diagnostics import Severity

_log = logging.getLogger(__name__)

DIAGNOSTIC_KIND: Final = "adb.permission"
# O motivo com que o adaptador conta que a espera do aceite acabou.
PROMPT_EXPIRED: Final = "prompt_expired"
_STATES: Final = frozenset(get_args(AdbPermissionState))

Recorder = Callable[[str, Severity, str], None]


class AdbPermissionTracker:
    """Guarda o estado atual (`None` até o ADB dizer algo) e avisa quem ouve a cada mudança."""

    def __init__(self, monotonic: Callable[[], float] = time.monotonic) -> None:
        self._monotonic = monotonic
        # Quando o aviso foi à TV; `None` sem aviso à espera.
        self._prompted_at: float | None = None
        self._state: AdbPermissionState | None = None
        self._reason = ""
        self._listeners: list[Callable[[], None]] = []
        self._recorder: Recorder | None = None

    @property
    def state(self) -> AdbPermissionState | None:
        return self._state

    @property
    def reason(self) -> str:
        return self._reason

    def on_change(self, listener: Callable[[], None]) -> None:
        """Chamado (síncrono, dentro do laço de eventos) quando o estado muda."""
        self._listeners.append(listener)

    def record_with(self, recorder: Recorder) -> None:
        """Liga o diagnóstico: cada mudança vira uma ocorrência `adb.permission.<estado>`."""
        self._recorder = recorder

    def report(self, state: AdbPermissionState, reason: str, detail: str = "") -> None:
        """Implementa `AdbPermissionSink`: estado ou motivo novos vão aos ouvintes."""
        if state not in _STATES:
            _log.warning("estado desconhecido da permissão da Android TV; ignorado")
            return
        changed = state != self._state
        if not changed and reason == self._reason:
            return
        self._state, self._reason = state, reason
        self._write(state, reason, detail)
        for listener in self._listeners:
            try:
                listener()
            except Exception:
                _log.exception("falha ao avisar a mudança da permissão do ADB")

    def _write(self, state: AdbPermissionState, reason: str, detail: str) -> None:
        text = f"{state}: {reason}" + (f" ({detail})" if detail else "")
        level = _log.warning if state == "missing" else _log.info
        level("permissão da Android TV: %s%s", text, self._step(state, reason))
        if self._recorder is None:
            return
        severity: Severity = "warn" if state == "missing" else "info"
        try:
            self._recorder(f"{DIAGNOSTIC_KIND}.{state}", severity, text)
        except Exception:
            _log.exception("falha ao anotar a permissão do ADB no diagnóstico")

    def _step(self, state: AdbPermissionState, reason: str) -> str:
        """O passo do pedido da pessoa: o aviso foi à TV ou, depois dele, a resposta e o tempo."""
        if state == "pending":
            if self._prompted_at is None:
                self._prompted_at = self._monotonic()
            return "; aviso enviado"
        prompted_at, self._prompted_at = self._prompted_at, None
        if prompted_at is None:
            return ""
        if state == "granted":
            answer = "aceito"
        else:
            answer = "sem aceite" if reason == PROMPT_EXPIRED else "encerrado"
        return f"; {answer} ({self._monotonic() - prompted_at:.0f} s)"
