"""O que a montagem da TV entrega (`TvSetup`) e a ligação das concessões de aviso nela."""

from collections.abc import Awaitable, Callable, Coroutine
from dataclasses import dataclass, field
from typing import Any

from uniover_agent.adapters.tv_samsung import PermissionRecorder
from uniover_agent.composition.samsung_phone import SamsungPhone
from uniover_agent.config import Settings
from uniover_agent.core import (
    EnvelopeFactory,
    Handler,
    SamsungMaintenanceScheduler,
    TextReconciler,
    TvCleanupScheduler,
    TvKnown,
    TvLightSettings,
    TvSessionManager,
    TvWatchdog,
    UserActivity,
)
from uniover_agent.core.tv.adb_permission import AdbPermissionTracker
from uniover_agent.core.tv.prompt_lease import (
    LEASE_CAPABILITY,
    LEASE_TYPE,
    PromptLeases,
    tv_permission_lease_handler,
)
from uniover_agent.core.tv.wake_settings import WakeSettingsCheck
from uniover_agent.ports import Clock, Transport


@dataclass(slots=True)
class TvSetup:
    """Tudo o que a TV precisa e os pontos onde as outras entregas se encaixam.

    Cada entrega seguinte (canal ADB, vigia) insere **uma linha** num marcador de `build_tv` e
    estende este objeto: registra handlers, declara capacidades, agenda tarefas de fundo e avisos
    pós-`hello`. Também tem à mão a sessão, o transporte e as mensagens para enviar eventos.
    """

    manager: TvSessionManager
    transport: Transport
    envelopes: EnvelopeFactory
    handlers: dict[str, Handler]
    capabilities: list[str] = field(default_factory=list)
    # Tarefas de fundo (`async def`) que rodam enquanto o agente roda.
    background: list[Callable[[], Coroutine[Any, Any, None]]] = field(default_factory=list)
    # Rodam depois do `hello`, a cada conexão com a API.
    after_hello: list[Callable[[], Awaitable[None]]] = field(default_factory=list)
    # Rodam uma vez, antes do primeiro `hello`: podem ajustar `capabilities`.
    prepare: list[Callable[[], Awaitable[None]]] = field(default_factory=list)
    # A digitação (uma só, ligada ao handler de `tv.text.v1`): o canal ADB se pluga nela.
    text: TextReconciler | None = None
    # Comandos longos, atendidos em tarefa própria para não segurar as teclas atrás deles.
    background_commands: set[str] = field(default_factory=set)
    # Comandos executados sem resposta (a API não a espera: a presença vem a cada toque na tela).
    silent_commands: set[str] = field(default_factory=set)
    # O que se sabe da TV (dica de identificador e MAC): o vigia do endereço e o Wake-on-LAN usam.
    known: TvKnown = field(default_factory=TvKnown)
    # O vigia do serviço do controle (só Android TV com `adb`): quem vê uma porta recusada o avisa.
    watchdog: TvWatchdog | None = None
    cleanup_scheduler: TvCleanupScheduler | SamsungMaintenanceScheduler | None = None
    light_settings: TvLightSettings | None = None
    # Quando alguém usa a TV pelo app (preenchido pelo canal ADB, que é quem precisa saber).
    activity: UserActivity | None = None
    # Chamado quando um sinal de presença é recusado por idade fora da janela (relógio do PC fora de
    # hora, entrega muito atrasada): quem monta a conexão o liga ao diagnóstico.
    on_presence_refused: Callable[[float], None] | None = None
    # O estado da permissão do ADB (preenchido pelo canal ADB): o publicador o conta ao app.
    adb_permission: AdbPermissionTracker | None = None
    # Samsung: liga os eventos da permissão (marcada, recuperada) ao diagnóstico do agente.
    record_permission_with: Callable[[PermissionRecorder], None] | None = None
    # Os ajustes de ligar pela rede (só Android TV com `adb`): o publicador os conta ao app.
    wake_check: WakeSettingsCheck | None = None
    # Rodam depois de um pareamento novo da Android TV (pedido da pessoa): o ADB apaga o registro.
    on_paired: list[Callable[[], Awaitable[None]]] = field(default_factory=list)
    # Chamados quando uma capacidade muda fora da partida (`tv.adb` autorizado depois, as entradas
    # que a Samsung listou): o `hello` sai de novo, na mesma conexão.
    adb_declared: list[Callable[[], None]] = field(default_factory=list)
    # Rodam ao encerrar o agente (cancelam o que ficou agendado).
    closers: list[Callable[[], Awaitable[None]]] = field(default_factory=list)
    # O que a API diz aceitar (preenchido na conexão): campo novo só vai a quem entende.
    api_supports: Callable[[str], bool] = lambda _feature: False
    hardware: Callable[[], tuple[str | None, str | None]] = lambda: (None, None)
    # As concessões da tela de espera do celular (uma por montagem da TV): tudo o que pode fazer a
    # TV mostrar um aviso as consulta. `None` na Roku, que nunca pergunta nada.
    leases: PromptLeases | None = None
    # Samsung: the permission given to the phone, which `tv.access.*` brings.
    phone: SamsungPhone | None = None
    # The connection with the API fell or was replaced.
    connection_lost: Callable[[], None] = lambda: None


def new_leases(settings: Settings, clock: Clock) -> PromptLeases:
    return PromptLeases(clock.monotonic, settings.tv_permission_lease_max_seconds, clock.sleep)


def attach_leases(setup: TvSetup, leases: PromptLeases) -> None:
    """Liga `tv.permission.lease.v1`: o celular na tela de espera avaliza os avisos da TV."""
    setup.leases = leases
    setup.handlers[LEASE_TYPE] = tv_permission_lease_handler(leases)
    setup.silent_commands.add(LEASE_TYPE)
    setup.capabilities.append(LEASE_CAPABILITY)
    setup.background.append(leases.run)
