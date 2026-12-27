"""Por que o agente parou: o texto para o rastro da execução e o código de saída."""

import logging
import sys

from uniover_agent.adapters.single_instance import EXIT_ALREADY_RUNNING
from uniover_agent.composition.system import (
    EXIT_CREDENTIAL_REJECTED,
    EXIT_DUPLICATE_AGENT,
    EXIT_HANDOVER_UNSUPPORTED,
    EXIT_OK,
    EXIT_TV_MOVED,
)
from uniover_agent.core import ConnectionSupervisor
from uniover_agent.core.connection import (
    STOP_DUPLICATE,
    STOP_HANDOVER,
    STOP_HANDOVER_UNSUPPORTED,
)

_log = logging.getLogger("uniover_agent")


def _stop_reason_text(moved: bool, reason: str | None) -> str:
    """O motivo de parar que fica no rastro da execução (`run-state.json`)."""
    if moved:
        return "tv_mudou_de_endereco"
    return {
        STOP_HANDOVER: "handover",
        STOP_DUPLICATE: "agente_duplicado",
        STOP_HANDOVER_UNSUPPORTED: "passagem_sem_rota",
    }.get(reason or "", "credencial_recusada")


def _exit_code(supervisor: ConnectionSupervisor, *, timed_out: bool, moved: bool) -> int:
    """O código de saída de `_serve`, pelo motivo da parada."""
    if timed_out:
        return EXIT_ALREADY_RUNNING
    if supervisor.stop_reason == STOP_HANDOVER_UNSUPPORTED:
        # A API trocou de instância no meio e a nova não tem a rota da candidata: nada foi aberto.
        return EXIT_HANDOVER_UNSUPPORTED
    if moved:
        return EXIT_TV_MOVED
    if supervisor.stop_reason == STOP_HANDOVER:
        _log.info("uma versão nova assumiu a conexão; saí de forma ordenada")
        return EXIT_OK
    if supervisor.stop_reason == STOP_DUPLICATE:
        return EXIT_DUPLICATE_AGENT
    # `run` só devolve quando a credencial foi recusada; o token continua no cofre.
    print(
        "Token revogado ou inválido. Rode `uniover-agent pair` para parear de novo.",
        file=sys.stderr,
    )
    return EXIT_CREDENTIAL_REJECTED
