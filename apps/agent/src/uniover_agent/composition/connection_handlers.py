"""Ligação dos comandos aos executores: o handler, os avisos da API e a faixa do PC."""

from collections.abc import Callable

from uniover_agent.composition.pc import PcSetup
from uniover_agent.composition.tv import TvSetup
from uniover_agent.composition.tv_lane import TvLaneHop
from uniover_agent.composition.tv_search import TvSearch
from uniover_agent.core import RTC_TYPES, Command, HandleCommand, Handler
from uniover_agent.core.pc.power_outcomes import PC_POWER_OUTCOME_ACK_TYPE
from uniover_agent.core.pc.unlock_exchange import UNLOCK_TYPES
from uniover_agent.ports import Clock


def _power_outcome_notices(pc: PcSetup | None) -> dict[str, Callable[[Command], None]]:
    """A confirmação da API de que gravou o desfecho de uma contagem: ele sai da fila (e, num
    `lost`, a marca em disco). Fora da faixa do PC: não é comando de entrada nem vem de aparelho."""
    if pc is None or pc.power_outcomes is None:
        return {}
    outcomes = pc.power_outcomes

    def acked(command: Command) -> None:
        outcomes.acked(str(command.body["countdownId"]), str(command.body["outcome"]))

    return {PC_POWER_OUTCOME_ACK_TYPE: acked}


def lane_detached_types(pc: PcSetup | None) -> frozenset[str]:
    """Os `pc.*` que rodam fora da fila da entrada. A liberação da tela de bloqueio nunca entra
    nela, nem com a ponte desligada: aí é recusada como tipo desconhecido, sem fechar o canal
    direto."""
    if pc is None:
        return frozenset()
    return UNLOCK_TYPES if pc.direct is None else UNLOCK_TYPES | RTC_TYPES


def build_handler(
    clock: Clock,
    tv: TvSetup | TvSearch | None = None,
    care: dict[str, Handler] | None = None,
    pc: PcSetup | None = None,
    tv_hop: TvLaneHop | None = None,
) -> HandleCommand:
    """Comandos que este agente sabe executar. Sem aparelhos habilitados, só os da manutenção
    remota (registro e atualização, que valem sem TV) e os de procurar e escolher uma TV
    (`TvSearch`): todo outro comando é recusado e registrado (nada finge que apertou uma tecla).
    Com `tv_hop`, os da TV rodam no laço dela."""
    tv_handlers = dict(tv.handlers) if tv is not None else {}
    if isinstance(tv, TvSetup) and tv_hop is not None:
        tv_handlers = {
            message_type: tv_hop.handler(handler, silent=message_type in tv.silent_commands)
            for message_type, handler in tv_handlers.items()
        }
    return HandleCommand(
        {
            **tv_handlers,
            **(pc.handlers if pc is not None else {}),
            **(care or {}),
        },
        clock,
    )
