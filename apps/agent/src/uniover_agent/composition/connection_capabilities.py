"""O que o agente declara no `hello`: as capacidades, conforme o que a API lista agora."""

from collections.abc import Callable, Iterable

from uniover_agent.composition.connection_handover import HANDOVER_CAPABILITY
from uniover_agent.composition.diagnostics_delivery import DiagnosticsDelivery
from uniover_agent.composition.pc import PcSetup
from uniover_agent.composition.tv import TvSetup
from uniover_agent.composition.tv_search import TvSearch
from uniover_agent.config import Settings
from uniover_agent.core import (
    ADB_REBIND_CAPABILITY,
    LOGS_CAPABILITY,
    MAINTENANCE_CAPABILITY,
    PC_CLICK_V2_CAPABILITY,
    PC_CLIPBOARD_CAPABILITY,
    PC_HIBERNATE_CAPABILITY,
    PC_KEY_V2_CAPABILITY,
    PC_MEDIA_STATE_CAPABILITY,
    PC_MOUSE_CAPABILITY,
    PC_POWER_CANCEL_CAPABILITY,
    PC_POWER_V2_CAPABILITY,
    PC_RTC_CAPABILITY,
    PC_TEXT_V2_CAPABILITY,
    PC_TEXT_V3_CAPABILITY,
    PC_VOLUME_CAPABILITY,
    PC_ZOOM_CAPABILITY,
    PRESENCE_CAPABILITY,
    RECONCILE_CAPABILITY,
    SETTINGS_OPEN_CAPABILITY,
    TEXT_CAPABILITY,
    TV_RTC_CAPABILITY,
)
from uniover_agent.core.api_features import ApiFeatures
from uniover_agent.core.command_once import ONCE_CAPABILITY
from uniover_agent.core.net_wake import (
    NET_WAKE_CAPABILITY,
    net_wake_capabilities,
)
from uniover_agent.core.pc.absolute import PC_ABS_CAPABILITY
from uniover_agent.core.pc.direct import PC_SCREEN_CAPABILITY
from uniover_agent.core.pc.direct_messages import PC_SCREEN_BLOCKS_CAPABILITY
from uniover_agent.core.pc.files.messages import PC_FILES_ACCESS_CAPABILITY, PC_FILES_CAPABILITY
from uniover_agent.core.pc.focus import PC_TARGET_CAPABILITY
from uniover_agent.core.pc.handlers import (
    PC_DEVICE_CAPABILITY,
    PC_OP_CAPABILITY,
    PC_POWER_SCHEDULE_CAPABILITY,
)
from uniover_agent.core.pc.lid import PC_LID_CAPABILITY
from uniover_agent.core.pc.power_outcomes import PC_POWER_OUTCOME_ACK_FEATURE
from uniover_agent.core.pc.unlock_exchange import PC_UNLOCK_CAPABILITY
from uniover_agent.core.tv.access import ACCESS_CAPABILITY
from uniover_agent.core.tv.discovery import SELECT_CAPABILITY
from uniover_agent.core.tv.inputs import INPUTS_CAPABILITY
from uniover_agent.core.tv.livre import EXTENDED_CAPABILITY as LIVRE_EXTENDED_CAPABILITY
from uniover_agent.core.tv.livre import NOTICE_CAPABILITY as LIVRE_NOTICE_CAPABILITY
from uniover_agent.core.tv.livre import SLEEP_NO_INSTALL_CAPABILITY
from uniover_agent.core.tv.pairing import PAIR_CAPABILITY
from uniover_agent.core.tv.prompt_lease import LEASE_CAPABILITY
from uniover_agent.core.tv.question_target import (
    POWER_OFF_TARGET_CAPABILITY,
    POWER_ON_TARGET_CAPABILITY,
    TARGET_CAPABILITY,
)
from uniover_agent.core.vacuum_keys import VACUUM_CAPABILITY

# Quem entende o fechamento 4411 "reconecte já" (`ServerRestartNow`): a API só o usa com quem
# declarou isto.
RESTART_CAPABILITY = "transport.restart.v1"
# Quem abre a conexão nova antes de a API sair (`api.restart.v1`).
SWAP_CAPABILITY = "transport.swap.v1"
# Capacidades que uma API anterior recusaria no `hello` (ela não as conhece): só vão depois de a API
# listá-las em `features`.
API_LISTED_CAPABILITIES = frozenset(
    {
        RESTART_CAPABILITY,
        SWAP_CAPABILITY,
        ONCE_CAPABILITY,
        HANDOVER_CAPABILITY,
        PAIR_CAPABILITY,
        PRESENCE_CAPABILITY,
        LEASE_CAPABILITY,
        SETTINGS_OPEN_CAPABILITY,
        INPUTS_CAPABILITY,
        TEXT_CAPABILITY,
        ADB_REBIND_CAPABILITY,
        LIVRE_EXTENDED_CAPABILITY,
        SLEEP_NO_INSTALL_CAPABILITY,
        LIVRE_NOTICE_CAPABILITY,
        PC_KEY_V2_CAPABILITY,
        PC_TEXT_V2_CAPABILITY,
        PC_TEXT_V3_CAPABILITY,
        PC_MOUSE_CAPABILITY,
        PC_CLICK_V2_CAPABILITY,
        PC_ZOOM_CAPABILITY,
        PC_POWER_V2_CAPABILITY,
        PC_POWER_CANCEL_CAPABILITY,
        PC_POWER_OUTCOME_ACK_FEATURE,
        PC_POWER_SCHEDULE_CAPABILITY,
        PC_HIBERNATE_CAPABILITY,
        PC_LID_CAPABILITY,
        PC_MEDIA_STATE_CAPABILITY,
        PC_CLIPBOARD_CAPABILITY,
        PC_VOLUME_CAPABILITY,
        PC_RTC_CAPABILITY,
        PC_SCREEN_CAPABILITY,
        PC_SCREEN_BLOCKS_CAPABILITY,
        PC_ABS_CAPABILITY,
        TV_RTC_CAPABILITY,
        RECONCILE_CAPABILITY,
        PC_OP_CAPABILITY,
        PC_DEVICE_CAPABILITY,
        PC_TARGET_CAPABILITY,
        PC_UNLOCK_CAPABILITY,
        PC_FILES_CAPABILITY,
        PC_FILES_ACCESS_CAPABILITY,
        NET_WAKE_CAPABILITY,
        SELECT_CAPABILITY,
        TARGET_CAPABILITY,
        POWER_ON_TARGET_CAPABILITY,
        POWER_OFF_TARGET_CAPABILITY,
        ACCESS_CAPABILITY,
        VACUUM_CAPABILITY,
    }
)


def declarable_capabilities(
    capabilities: Iterable[str],
    api_supports: Callable[[str], bool],
    present: Callable[[str], bool] | None = None,
) -> tuple[str, ...]:
    """As capacidades da TV e do PC que podem ir ao `hello` agora.

    Uma API anterior recusa o `hello` com capacidade que não conhece: as de
    `API_LISTED_CAPABILITIES` só vão depois de a API listá-las em `features`; as demais vão sempre.
    `present` diz se o aparelho tem o que a capacidade pede (a hibernação ligada no PC); só é
    perguntado depois de a API aceitar a capacidade, para não consultar o sistema à toa.
    """
    return tuple(
        capability
        for capability in capabilities
        if (capability not in API_LISTED_CAPABILITIES or api_supports(capability))
        and (present is None or present(capability))
    )


def hello_capabilities(  # noqa: PLR0913 - composição
    settings: Settings,
    features: ApiFeatures,
    delivery: DiagnosticsDelivery,
    *,
    tv: TvSetup | TvSearch,
    pc: PcSetup | None,
    tv_direct: Iterable[str],
    vacuum: Iterable[str] = (),
) -> tuple[str, ...]:
    """As capacidades do `hello` de agora; montadas de novo a cada `hello`."""
    return (
        "transport.keepalive.v1",
        *declarable_capabilities(
            (
                RESTART_CAPABILITY,
                SWAP_CAPABILITY,
                ONCE_CAPABILITY,
                # Desligada a passagem, a antiga sai como substituída (4409).
                *((HANDOVER_CAPABILITY,) if settings.update_handover else ()),
            ),
            features.supports,
        ),
        LOGS_CAPABILITY,
        MAINTENANCE_CAPABILITY,
        *net_wake_capabilities(enabled=settings.net_wake, api_supports=features.supports),
        *delivery.capabilities(),
        *declarable_capabilities(tv.capabilities, features.supports),
        *(
            declarable_capabilities(pc.capabilities, features.supports, pc.present)
            if pc is not None
            else ()
        ),
        *declarable_capabilities(tv_direct, features.supports),
        *declarable_capabilities(vacuum, features.supports),
    )
