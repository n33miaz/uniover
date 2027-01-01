"""O que segue a lista da API (`features`): a aprovação, os arquivos, a TV, a energia e o volume."""

import asyncio
import logging
from collections.abc import Callable
from functools import partial

from uniover_agent.composition.pc import PcSetup
from uniover_agent.composition.tv import TvSetup
from uniover_agent.composition.tv_lane import TvLaneHop
from uniover_agent.core import PC_VOLUME_CAPABILITY, TvStatePublisher
from uniover_agent.core.api_features import ApiFeatures
from uniover_agent.core.pc.files.messages import PC_FILES_CAPABILITY
from uniover_agent.core.pc.handlers import (
    PC_DEVICE_CAPABILITY,
    PC_POWER_SCHEDULE_CAPABILITY,
)
from uniover_agent.core.pc.power_outcomes import (
    PC_POWER_OUTCOME_ACK_FEATURE,
    PC_POWER_OUTCOME_FEATURE,
)

_log = logging.getLogger("uniover_agent")

_DECLARING: set[asyncio.Task[None]] = set()


def _declare_again(features: ApiFeatures) -> None:
    async def declare() -> None:
        if features.on_added is None:
            return
        try:
            await features.on_added()
        except Exception as exc:
            _log.info("hello com os arquivos fica para o periódico (%s)", type(exc).__name__)

    task = asyncio.get_running_loop().create_task(declare())
    _DECLARING.add(task)
    task.add_done_callback(_DECLARING.discard)


def bind_api_features(  # noqa: PLR0913 - composição
    features: ApiFeatures,
    *,
    pc: PcSetup | None,
    tv: TvSetup | None,
    tv_hop: TvLaneHop,
    publisher: TvStatePublisher | None,
    owner: asyncio.Event,
    refresh: Callable[[], None],
) -> None:
    """Liga cada parte ao que a API lista, na ordem em que uma mudança da lista as avisa.

    `refresh` pede uma nova consulta à API, sem esperar por ela."""
    if pc is not None and pc.approvals is not None:
        # A API listou a aprovação: o modo sem aprovação nunca mais volta (fica gravado).
        # (na faixa do PC: é lá que o estado da aprovação vive)
        approvals = pc.approvals

        def note_approval_feature() -> None:
            if owner.is_set():
                pc.on_lane(approvals.note_api)

        features.on_change(note_approval_feature)
    if pc is not None:
        # A aprovação só dispensa o aparelho se a API RESPONDEU e não a oferece; até lá (partida,
        # consulta que falhou) o comando sem aparelho falha fechado.
        pc.bind_device_api(
            answered=lambda: features.answered,
            supports=lambda: features.supports(PC_DEVICE_CAPABILITY),
            # Aparelho aprovado que o agente não identifica por a API (instância antiga no rollout)
            # deixou de listar a capacidade: nova consulta, no máximo a cada 15 s.
            refresh=refresh,
        )
        pc.bind_files_api(lambda: features.supports(PC_FILES_CAPABILITY))
    if pc is not None and pc.files_access is not None:
        # Arquivos ligados ou desligados com o agente rodando: o `hello` sai de novo com o que este
        # PC declara agora, pelo mesmo caminho de quando a API passa a listar algo.
        pc.files_access.on_change = partial(_declare_again, features)
    if tv is not None and publisher is not None:
        # `not_paired` vai como `disconnected` e `waking` (TV ligando) como o estado de antes até a
        # API aceitá-los: depois, o estado sai de novo.
        features.on_change(lambda: publisher.publish(tv.manager.snapshot()))
        # Logo depois de reconectar o estado sai sem os campos opcionais (a API pode ter voltado de
        # versão); a confirmação da lista os traz de volta mesmo sem mudança nela.
        features.on_confirmed(lambda: publisher.publish(tv.manager.snapshot()))
        if tv.adb_permission is not None:
            # Cada mudança da permissão do ADB (pedida, aceita, perdida) chega ao celular na hora.
            tv.adb_permission.on_change(
                tv_hop.to_main(lambda: publisher.publish(tv.manager.snapshot()))
            )
        if tv.wake_check is not None:
            # Um ajuste de ligar pela rede desligado (ou a TV que não ligou) chega ao celular.
            tv.wake_check.on_change(
                tv_hop.to_main(lambda: publisher.publish(tv.manager.snapshot()))
            )
    if pc is not None and pc.power_outcomes is not None:
        outcomes = pc.power_outcomes
        # A contagem recusada (ou perdida) só sobe a uma API que lista o tipo, e sobe assim que
        # ela passa a listá-lo.
        outcomes.bind_enabled(lambda: features.supports(PC_POWER_OUTCOME_FEATURE))
        # Com a API confirmando cada desfecho, ele só é esquecido depois da confirmação.
        outcomes.bind_acks(lambda: features.supports(PC_POWER_OUTCOME_ACK_FEATURE))
        # O desligamento agendado que espera aqui: só a uma API que o conhece.
        outcomes.bind_schedule(lambda: features.supports(PC_POWER_SCHEDULE_CAPABILITY))
        features.on_change(outcomes.soon)
    if pc is not None and pc.volume is not None:
        volume = pc.volume
        # O nível só sobe depois de a API listar a capacidade (uma anterior recusaria o tipo), e
        # sobe assim que ela passa a listá-la: o primeiro `hello` costuma vir antes da resposta.
        volume.bind_enabled(lambda: features.supports(PC_VOLUME_CAPABILITY))
        features.on_change(volume.soon)
