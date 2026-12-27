"""Do registro (`logging`) ao diagnóstico: cada erro do agente vira também uma ocorrência."""

import logging
import re
from typing import Final

from uniover_agent.core.diagnostics import COMPONENT_PATTERN, DiagnosticsRecorder

_COMPONENT_UNSAFE = re.compile(r"[^a-z0-9_.]+")
_COMPONENT_PREFIXES: Final = ("uniover_agent.", "core.", "adapters.")


def component_of(logger_name: str) -> str | None:
    """`uniover_agent.core.tv.session` vira `tv.session` (cabe no formato do contrato)."""
    name = logger_name.lower()
    for prefix in _COMPONENT_PREFIXES:
        name = name.removeprefix(prefix)
    name = _COMPONENT_UNSAFE.sub("_", name).strip("._")[-32:].lstrip("._")
    return name if name and COMPONENT_PATTERN.fullmatch(name) else None


class DiagnosticsLogHandler(logging.Handler):
    """Cada registro de erro do agente vira também uma ocorrência de diagnóstico.

    É o caminho que garante que nada que o agente registrou como erro fica só no arquivo: a causa
    de uma falha que ninguém previu também chega à tela do administrador. Registros que quem os
    escreveu já gravou como ocorrência própria (`extra={"recorded": True}`) não duplicam.
    """

    def __init__(self, recorder: DiagnosticsRecorder, level: int = logging.ERROR) -> None:
        super().__init__(level)
        self._recorder = recorder

    def emit(self, record: logging.LogRecord) -> None:
        if getattr(record, "recorded", False) or not record.name.startswith("uniover_agent"):
            return
        error = record.exc_info[1] if record.exc_info else None
        try:
            message = record.getMessage()
        except Exception:
            message = "mensagem de erro ilegível"
        self._recorder.record(
            "error.logged",
            "error",
            message,
            component=component_of(record.name),
            error=error,
        )
