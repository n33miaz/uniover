"""Conexão com a API: handler, cuidados remotos, vigia do endereço e laço `run`."""

import asyncio
import json
import logging
import os
import random
import shutil
import sys
import time
import uuid
from collections.abc import Awaitable, Callable, Coroutine, Iterable
from functools import partial
from pathlib import Path
from typing import Any

from uniover_agent.adapters.absence_diary import AbsenceDiary, windows_uptime_seconds
from uniover_agent.adapters.agent_log_file import FileLogSource
from uniover_agent.adapters.cloud_link_thread import CloudLinkThread
from uniover_agent.adapters.connection_marker import ConnectionMarker
from uniover_agent.adapters.crash_trace import loop_exception_handler
from uniover_agent.adapters.housekeeping import tidy
from uniover_agent.adapters.installation import installation_base
from uniover_agent.adapters.local_config import ConfigValue, update_config
from uniover_agent.adapters.local_networks import (
    local_wake_target,
    network_signature,
    same_network,
)
from uniover_agent.adapters.loop_lag import LoopLagMonitor
from uniover_agent.adapters.loop_watchdog import LoopWatchdog
from uniover_agent.adapters.maintenance_signals import HandoverExitSignal, RuntimeFlagSignals
from uniover_agent.adapters.network_change import network_change_watcher
from uniover_agent.adapters.pairing_http import fetch_api_features
from uniover_agent.adapters.pc_approval_prompt import WindowsApprovalPrompt
from uniover_agent.adapters.pc_device_store import JsonDeviceStore
from uniover_agent.adapters.pc_direct_aiortc import warm_up_aiortc
from uniover_agent.adapters.pc_input_thread import MainLoopCaller
from uniover_agent.adapters.power_countdown_file import PowerCountdownFile
from uniover_agent.adapters.power_id_file import PowerIdFile
from uniover_agent.adapters.run_state import RunState
from uniover_agent.adapters.self_care_checks import ConnectionWatch
from uniover_agent.adapters.single_instance import (
    ALREADY_RUNNING_MESSAGE,
    EXIT_ALREADY_RUNNING,
    acquire,
    acquire_slug,
)
from uniover_agent.adapters.startup_trace import mark_session_started
from uniover_agent.adapters.system_clock import SystemClock
from uniover_agent.adapters.transport_ws import (
    POLICY_VIOLATION_CODE,
    WebSocketTransport,
    build_ws_url,
)
from uniover_agent.adapters.tray_status import TrayStatus
from uniover_agent.adapters.tv_discovery import (
    ANDROID_REMOTE_PORT,
    REFUSAL_WAIT_SECONDS,
    PortState,
    tcp_probe,
)
from uniover_agent.adapters.tv_locate import build_locator, probe_roku, probe_samsung
from uniover_agent.adapters.tv_remote_v2 import AndroidTvRemoteV2
from uniover_agent.adapters.tv_state_files import remember_same_tv
from uniover_agent.adapters.tv_use_marker import MARKER_FILE as TV_USE_MARKER_FILE
from uniover_agent.adapters.tv_use_marker import PC_MARKER_FILE as PC_USE_MARKER_FILE
from uniover_agent.adapters.tv_use_marker import TvUseMarker
from uniover_agent.adapters.update_status import FileUpdateStatus, default_status_path
from uniover_agent.adapters.wol import send_wake_to_local_networks
from uniover_agent.care_setup import (
    DiagnosticsKit,
    announce_start,
    build_checks,
    build_diagnostics,
    roll_back_if_in_trial,
)
from uniover_agent.composition.connection_hello import HelloAnnouncer
from uniover_agent.composition.connection_shared_state import SharedStateOpener
from uniover_agent.composition.diagnostics_delivery import DiagnosticsDelivery
from uniover_agent.composition.pairing import StoreFactory
from uniover_agent.composition.pc import PcSetup, build_pc
from uniover_agent.composition.system import (
    _NOT_PAIRED,
    EXIT_CREDENTIAL_REJECTED,
    EXIT_DUPLICATE_AGENT,
    EXIT_HANDOVER_UNSUPPORTED,
    EXIT_NOT_PAIRED,
    EXIT_OK,
    EXIT_TV_MOVED,
    agent_version,
    build_version,
    describe_os,
)
from uniover_agent.composition.tv import TvSetup, build_tv
from uniover_agent.composition.tv_lane import MainLoopTransport, TvLaneHop, build_tv_lane
from uniover_agent.composition.tv_search import TvSearch, build_search
from uniover_agent.config import (
    Settings,
    agent_source_dir,
    config_path,
    require_api_url,
    tv_cert_dir,
)
from uniover_agent.core import (
    ADB_REBIND_CAPABILITY,
    LOGS_CAPABILITY,
    LOGS_REQUEST_TYPE,
    MAINTENANCE_CAPABILITY,
    MAINTENANCE_TYPE,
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
    RTC_TYPES,
    SETTINGS_OPEN_CAPABILITY,
    TEXT_CAPABILITY,
    TV_RTC_CAPABILITY,
    Command,
    ConnectionSupervisor,
    EnvelopeFactory,
    EnvelopeGate,
    HandleCommand,
    Handler,
    ProcessMessage,
    TvKnown,
    TvRelocator,
    TvStatePublisher,
    UpdateStatusWatcher,
    agent_logs_handler,
    agent_maintenance_handler,
    update_body,
)
from uniover_agent.core.api_features import (
    ADB_PERMISSION_FEATURE,
    FEATURES_TIMEOUT_SECONDS,
    HANDOVER_FEATURE,
    KEEPALIVE_LOOP_LAG_FEATURE,
    NOT_PAIRED_FEATURE,
    TV_STATE_HARDWARE_FEATURE,
    TV_STATE_MODE_FEATURE,
    WAKE_HINTS_FEATURE,
    WAKING_FEATURE,
    ApiFeatures,
    LoopLagGate,
)
from uniover_agent.core.connection import (
    STOP_DUPLICATE,
    STOP_HANDOVER,
    STOP_HANDOVER_UNSUPPORTED,
)
from uniover_agent.core.diagnostics import (
    DIAGNOSTICS_CAPABILITY,
    DiagnosticsRecorder,
    DiagnosticsShipper,
)
from uniover_agent.core.disk_alarm import DiskAlarm
from uniover_agent.core.envelope_gate import warm_up_models
from uniover_agent.core.loop_progress import LoopProgress
from uniover_agent.core.net_wake import (
    NET_WAKE_CAPABILITY,
    NET_WAKE_TYPE,
    HourlyLimit,
    net_wake_capabilities,
    net_wake_handler,
)
from uniover_agent.core.pc.absolute import PC_ABS_CAPABILITY
from uniover_agent.core.pc.clock_offset import ClockOffset
from uniover_agent.core.pc.devices import DeviceApprovals
from uniover_agent.core.pc.direct import PC_SCREEN_CAPABILITY
from uniover_agent.core.pc.files.messages import PC_FILES_CAPABILITY
from uniover_agent.core.pc.focus import PC_TARGET_CAPABILITY
from uniover_agent.core.pc.handlers import (
    PC_DEVICE_CAPABILITY,
    PC_OP_CAPABILITY,
    PC_POWER_SCHEDULE_CAPABILITY,
)
from uniover_agent.core.pc.lid import PC_LID_CAPABILITY
from uniover_agent.core.pc.power_outcomes import (
    PC_POWER_OUTCOME_ACK_FEATURE,
    PC_POWER_OUTCOME_ACK_TYPE,
    PC_POWER_OUTCOME_FEATURE,
)
from uniover_agent.core.pc.unlock_exchange import PC_UNLOCK_CAPABILITY, UNLOCK_TYPES
from uniover_agent.core.self_care import SelfCare
from uniover_agent.core.supervision import TaskHealth, keep_running, run_supervised
from uniover_agent.core.tv.arrival import ArrivalOrder
from uniover_agent.core.tv.discovery import SELECT_CAPABILITY
from uniover_agent.core.tv.inputs import INPUTS_CAPABILITY
from uniover_agent.core.tv.livre import EXTENDED_CAPABILITY as LIVRE_EXTENDED_CAPABILITY
from uniover_agent.core.tv.livre import NOTICE_CAPABILITY as LIVRE_NOTICE_CAPABILITY
from uniover_agent.core.tv.livre import SLEEP_NO_INSTALL_CAPABILITY
from uniover_agent.core.tv.pairing import PAIR_CAPABILITY
from uniover_agent.core.tv.presence import TvProbeResult
from uniover_agent.core.tv.prompt_lease import LEASE_CAPABILITY
from uniover_agent.core.tv.relocator import (
    DEFAULT_FAILURES,
    DEFAULT_FAST_WINDOW_SECONDS,
    AgentStart,
    agent_start,
)
from uniover_agent.ports import Clock, SecretStore, Transport, TvNotPaired, TvUnreachable

_log = logging.getLogger("uniover_agent")
# De quanto em quanto tempo o vigia olha o ARP atrás do MAC da TV, enquanto não o aprendeu.
ARP_LEARN_SECONDS = 600.0
# Prazo da arrumação da pasta na partida: sem ele, um disco travado impediria o agente de subir.
TIDY_TIMEOUT_SECONDS = 60.0
# Quem entende o fechamento 4411 "reconecte já" (`ServerRestartNow`): a API só o usa com quem
# declarou isto.
RESTART_CAPABILITY = "transport.restart.v1"
# Quem abre a conexão nova antes de a API sair (`api.restart.v1`).
SWAP_CAPABILITY = "transport.swap.v1"
# Quem entende o fechamento 4410 (a passagem de versão): a API só o usa com a sessão que declarou
# isto (senão a antiga sai como substituída).
HANDOVER_CAPABILITY = HANDOVER_FEATURE
# Passagem sem queda (`run --handover`): quanto esta execução espera a API confirmar que a promoveu
# (`agent.handover.accepted.v1`) e quanto tenta saber se a API sabe fazer a passagem. O supervisor
# desiste dela em 60 s contados do início do processo, e passa a ela, por esta variável, o instante
# absoluto (epoch, em segundos) a que o prazo vale (com margem): os prazos daqui são contados do
# começo desta execução e nunca passam dele. Depois da confirmação a antiga já foi mandada sair e
# não reconecta, mas a candidata ainda precisa tomar a trava num prazo finito: se ficar presa, sai
# com o mesmo código de adiamento para o supervisor reiniciar pela versão em uso. Enquanto espera a
# trava, ela avisa no registro a cada `HANDOVER_WAIT_LOG_SECONDS`.
HANDOVER_DEADLINE_ENV = "UNIOVER_HANDOVER_DEADLINE"
HANDOVER_TAKEOVER_SECONDS_ENV = "UNIOVER_HANDOVER_TAKEOVER_SECONDS"
HANDOVER_CONFIRM_SECONDS = 40.0
HANDOVER_TAKEOVER_SECONDS = 30.0
HANDOVER_WAIT_LOG_SECONDS = 30.0
HANDOVER_PROBE_SECONDS = 15.0
HANDOVER_POLL_SECONDS = 0.25
# Comando que chega antes de esta execução ser a dona (a TV e o PC ainda são da antiga): é recusado
# com este código, para quem o mandou saber já.
AGENT_STARTING = "agent_starting"
_STARTING_MESSAGE = "o agente está assumindo o PC; tente de novo em instantes"
_KEEPALIVE_TYPE = "api.keepalive.v1"
# Prazo de cada passo do encerramento: uma TV ou um canal que não fecha não prende a saída (a
# trava da instalação só é solta com o processo morto, e o `uv` e o supervisor esperam por ela).
SHUTDOWN_STEP_SECONDS = 10.0
# O que a execução antiga ainda tem em curso termina em até isto antes de ela fechar tudo.
HANDOVER_DRAIN_SECONDS = 2.0
# De quanto em quanto a execução em uso olha se o supervisor pediu a saída ordenada.
HANDOVER_EXIT_POLL_SECONDS = 0.5
# Prazo próprio do preparo da TV (ADB) de quem acabou de virar a dona: passado ele, a TV e os
# comandos `tv.*` seguem sem esperar, e o preparo termina em segundo plano (as capacidades que ele
# declara vão ao `hello` assim que acabar).
HANDOVER_TV_PREPARE_SECONDS = 20.0
# Capacidades que uma API anterior recusaria no `hello` (ela não as conhece): só vão depois de a API
# listá-las em `features`.
API_LISTED_CAPABILITIES = frozenset(
    {
        RESTART_CAPABILITY,
        SWAP_CAPABILITY,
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
        PC_ABS_CAPABILITY,
        TV_RTC_CAPABILITY,
        RECONCILE_CAPABILITY,
        PC_OP_CAPABILITY,
        PC_DEVICE_CAPABILITY,
        PC_TARGET_CAPABILITY,
        PC_UNLOCK_CAPABILITY,
        PC_FILES_CAPABILITY,
        NET_WAKE_CAPABILITY,
        SELECT_CAPABILITY,
    }
)


def _power_outcome_notices(pc: PcSetup | None) -> dict[str, Callable[[Command], None]]:
    """A confirmação da API de que gravou o desfecho de uma contagem: ele sai da fila (e, num
    `lost`, a marca em disco). Fora da faixa do PC: não é comando de entrada nem vem de aparelho."""
    if pc is None or pc.power_outcomes is None:
        return {}
    outcomes = pc.power_outcomes

    def acked(command: Command) -> None:
        outcomes.acked(str(command.body["countdownId"]), str(command.body["outcome"]))

    return {PC_POWER_OUTCOME_ACK_TYPE: acked}


def _own_power(pc: PcSetup | None) -> None:
    """A execução da passagem sem queda virou a dona: a contagem que a antiga deixou é dela."""
    if pc is not None and pc.resume_power is not None:
        pc.resume_power()


def lane_detached_types(pc: PcSetup | None) -> frozenset[str]:
    """Os `pc.*` que rodam fora da fila da entrada. A liberação da tela de bloqueio nunca entra
    nela, nem com a ponte desligada: aí é recusada como tipo desconhecido, sem fechar o canal
    direto."""
    if pc is None:
        return frozenset()
    return UNLOCK_TYPES if pc.direct is None else UNLOCK_TYPES | RTC_TYPES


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


def build_device_approvals(settings: Settings, base: Path) -> DeviceApprovals | None:
    """A aprovação por aparelho do PC; a pergunta no PC só com `pc_device_prompt` ligado."""
    if not (settings.pc_device_approval and settings.pc_control):
        return None
    return DeviceApprovals(
        JsonDeviceStore(base / "runtime" / "pc-devices.json"),
        WindowsApprovalPrompt(),
        ask_on_pc=settings.pc_device_prompt,
    )


def _call_with(callback: Callable[..., None], *args: Any) -> None:
    """Chama `callback(*args)` (a ponte do canal direto entrega assim, no laço de destino)."""
    callback(*args)


def log_file_path(settings: Settings) -> Path:
    """O registro do próprio agente: o que a configuração local diz, nunca algo vindo da rede."""
    if settings.log_file:
        return Path(settings.log_file)
    return installation_base() / "logs" / "agent.log"


def build_remote_care(
    settings: Settings,
    transport: Transport,
    envelopes: EnvelopeFactory,
    secrets: SecretStore,
    agent_id: str,
) -> dict[str, Handler]:
    """Manutenção remota: registro sem segredos e pedidos de atualizar ou reiniciar; com
    `net_wake`, acordar um vizinho da rede local."""
    source = FileLogSource(
        log_file_path(settings),
        fallback=installation_base() / "agent.log",
        supervisor=installation_base() / "logs" / "supervisor.log",
    )

    def known_secrets() -> list[str]:
        token = secrets.get(agent_id)
        return [token] if token else []

    wake: dict[str, Handler] = {}
    if settings.net_wake:
        limit = HourlyLimit(settings.net_wake_per_hour, time.monotonic)
        wake[NET_WAKE_TYPE] = net_wake_handler(send_wake_to_local_networks, limit)
    return {
        LOGS_REQUEST_TYPE: agent_logs_handler(source, transport, envelopes, known_secrets),
        MAINTENANCE_TYPE: agent_maintenance_handler(RuntimeFlagSignals()),
        **wake,
    }


def build_relocator(  # noqa: PLR0913, PLR0915, PLR0917
    settings: Settings,
    clock: Clock,
    is_hot: Callable[[], bool],
    known: TvKnown | None = None,
    on_refused: Callable[[], None] | None = None,
    is_paused: Callable[[], bool] = lambda: False,
    on_recovered: Callable[[], Awaitable[None]] | None = None,
    *,
    on_probe: Callable[[TvProbeResult | None, int], None] | None = None,
    recorder: DiagnosticsRecorder | None = None,
    failures: int = DEFAULT_FAILURES,
    start: AgentStart | None = None,
    session_epoch: Callable[[], int] = lambda: 0,
) -> TvRelocator | None:
    """Vigia do endereço da TV: só existe com `tv_host`.

    `is_hot` diz se a sessão com a TV está aberta (prova de que ela responde). Fora isso, confere
    se **a TV certa** atende no endereço (o IP velho pode ter virado de um celular) e, se não,
    procura-a pelo MAC na tabela ARP, depois SSDP, depois numa varredura lenta do /24 dela.
    Sem identidade Android guardada, confirma os candidatos pela sessão com certificado pareado.
    `known` é compartilhado com o resto do agente, que aprende o MAC na primeira conexão.
    `on_refused` é avisado quando a Android TV está na rede e **recusa** a porta do controle (o
    serviço morreu): a conferência é a mesma de sempre, o vigia do serviço só aproveita o resultado.
    A procura cobre a rede de cada placa real do PC, não só a do endereço velho da TV: com o
    roteador de casa fora e o PC e a TV no ponto de acesso do celular, a TV está em outra faixa.
    A troca de rede do PC dispara a procura na hora. Um candidato só vale confirmado pelo MAC, pelo
    `duid` ou pela sessão com o certificado já pareado: nenhum pareamento novo é pedido à TV.
    `recorder` recebe, sem endereços, a TV achada em outra rede e a TV não achada.
    `start` (a partida do agente) liga a linha "TV de volta em X s depois da partida".
    """
    host = settings.tv_host
    if not host:
        return None
    identity = known if known is not None else TvKnown(settings.tv_id_hint, settings.tv_mac)

    async def authenticate(candidate: str) -> bool:
        remote = AndroidTvRemoteV2(
            candidate, settings.tv_client_name, tv_cert_dir(settings.tv_name)
        )
        try:
            await remote.connect()
            return True
        except TvNotPaired, TvUnreachable:
            return False
        finally:
            await remote.disconnect()

    locator = build_locator(
        settings.tv_kind,
        host,
        identity,
        clock,
        authenticate=authenticate if settings.tv_kind == "android" else None,
        empty_searches_limit=settings.tv_locator_empty_searches,
        slow_search_seconds=settings.tv_locator_slow_search_seconds,
    )

    async def reachable() -> TvProbeResult:
        if settings.tv_kind == "android":
            state = await tcp_probe(host, ANDROID_REMOTE_PORT, wait=REFUSAL_WAIT_SECONDS)
            if state is PortState.REFUSED:
                if on_refused is not None:
                    on_refused()
                return "unresponsive"
            return "reachable" if state is PortState.OPEN else "unreachable"
        return await (probe_roku if settings.tv_kind == "roku" else probe_samsung)(host, identity)

    def keep_state_of(before: tuple[str, ...]) -> None:
        """The confirmed TV may have another MAC now: what was saved for it stays its own."""
        if settings.tv_kind == "android":
            remember_same_tv(tv_cert_dir(settings.tv_name), before, identity.macs)

    async def rescan() -> str | None:
        before = identity.macs
        located = await locator.find(host)
        if located is None or located.host == host:
            return None
        if settings.tv_kind == "android" and identity.mac is None:
            await locator.learn_mac(located.host)
        keep_state_of(before)
        values: dict[str, ConfigValue] = {"tv_host": located.host}
        if identity.mac is not None:
            values["tv_mac"] = identity.mac
        if identity.hint is not None:
            values["tv_id_hint"] = identity.hint
        update_config(config_path(), values)
        if same_network(host, located.host) is False:
            _log.info("a TV foi achada em outra rede")
            if recorder is not None:
                recorder.record(
                    "tv.found_other_network",
                    "info",
                    "TV encontrada em outra rede (o PC e a TV trocaram de rede)",
                    component="tv",
                )
        return located.host

    def not_found(attempts: int, network_changed: bool) -> None:
        _log.warning("a TV não foi achada depois de %d procuras", attempts)
        if recorder is not None:
            recorder.record(
                "tv.not_found",
                "warn" if network_changed else "info",
                "TV não encontrada depois de várias procuras"
                + (
                    " (o PC mudou de rede nesse meio tempo: ela pode estar em uma rede que o PC "
                    "não alcança, ou desligada)"
                    if network_changed
                    else " (desligada, ou em uma rede que o PC não alcança)"
                ),
                component="tv",
            )

    learned_at: list[float] = []

    async def learn_arp_mac() -> None:
        """Com a TV confirmada no endereço, guarda o MAC que o ARP mostra (a TV pode estar no
        cabo). Só olha a tabela de tempos em tempos e para de olhar depois de aprender."""
        if settings.tv_kind == "android" and not is_hot():
            return
        now = clock.monotonic()
        if learned_at and (learned_at[0] < 0 or now - learned_at[0] < ARP_LEARN_SECONDS):
            return
        learned_at[:] = [now]
        before = identity.macs
        mac = await locator.learn_mac(host)
        if mac is not None:
            keep_state_of(before)
            update_config(config_path(), {"tv_mac": mac})
            learned_at[:] = [-1.0]
            _log.info("MAC da TV guardado a partir da tabela ARP")

    return TvRelocator(
        clock,
        is_hot=is_hot,
        reachable=reachable,
        rescan=rescan,
        on_alive=learn_arp_mac,
        on_probe=on_probe,
        on_recovered=on_recovered,
        is_paused=is_paused,
        network_signature=network_signature,
        on_network_change=lambda new: locator.reset_schedule(full=new),
        searched=lambda: locator.searched,
        on_not_found=not_found,
        failures=failures,
        fast_window_seconds=DEFAULT_FAST_WINDOW_SECONDS,
        start=start,
        session_epoch=session_epoch,
    )


class HandoverTimeout(Exception):  # noqa: N818 - nome do domínio
    """A execução anterior não largou a trava da instalação a tempo."""


async def supervise(  # noqa: PLR0913 - o vigia, o relógio e os ganchos da passagem, todos nomeados
    supervisor: ConnectionSupervisor,
    relocator: TvRelocator | None,
    *,
    clock: Clock | None = None,
    kit: DiagnosticsKit | None = None,
    ready: asyncio.Event | None = None,
    takeover: asyncio.Task[None] | None = None,
) -> bool:
    """Mantém a conexão com a API até ela acabar; devolve `True` se a TV mudou de endereço.

    Mudou de endereço: o novo já está gravado no arquivo, e a conexão com a API cai para `main`
    recomeçar com ele. Sem derrubá-la, o canal antigo, aberto, faria a API recusar o novo por
    "substituído" e custaria um minuto de espera.

    Na passagem sem queda, `ready` abre quando esta execução já é a dona da instalação e a TV está
    preparada (o vigia do endereço da TV só começa aí) e `takeover` é a tarefa que espera a anterior
    sair: se ela falhar (`HandoverTimeout`), a falha sobe daqui.
    """
    connection = asyncio.create_task(supervisor.run())

    async def locate() -> None:
        if ready is not None:
            await ready.wait()
        assert relocator is not None  # noqa: S101 - só é agendada quando há vigia
        await relocator.run()

    # Um erro do vigia do endereço não pode passar por "a TV mudou": ele é registrado e recomeça.
    watch = (
        asyncio.create_task(
            run_supervised(
                "tv.endereco",
                locate,
                clock=clock or SystemClock(),
                recorder=kit.recorder if kit is not None else None,
            )
        )
        if relocator is not None
        else None
    )
    tasks = [task for task in (connection, watch, takeover) if task is not None]
    try:
        waiting: set[asyncio.Task[Any]] = set(tasks)
        while True:
            done, waiting = await asyncio.wait(waiting, return_when=asyncio.FIRST_COMPLETED)
            if takeover is not None and takeover in done:
                takeover.result()  # a espera falhou: sobe `HandoverTimeout`
                if connection not in done and watch not in done:
                    continue  # a passagem terminou bem: a conexão e o vigia seguem
            break
        if connection.done():
            connection.result()
            return False
        return True
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


def _acquire_all(agent_id: str) -> bool:
    """As duas travas: a da instalação (uma execução por pasta) e a da identidade (uma por slug)."""
    return acquire() and acquire_slug(agent_id)


def _stop_reason_text(moved: bool, reason: str | None) -> str:
    """O motivo de parar que fica no rastro da execução (`run-state.json`)."""
    if moved:
        return "tv_mudou_de_endereco"
    return {
        STOP_HANDOVER: "handover",
        STOP_DUPLICATE: "agente_duplicado",
        STOP_HANDOVER_UNSUPPORTED: "passagem_sem_rota",
    }.get(reason or "", "credencial_recusada")


def _handover_budget() -> float:
    """Quantos segundos esta execução tem para a API confirmar a passagem, contados de agora (o
    começo dela): o prazo próprio, limitado pelo instante absoluto que o supervisor passou."""
    budget = HANDOVER_CONFIRM_SECONDS
    raw = os.environ.get(HANDOVER_DEADLINE_ENV, "")
    try:
        left = float(raw) - time.time()
    except ValueError:
        return budget
    return min(budget, max(1.0, left))


def _handover_takeover_budget() -> float:
    """Prazo, após o ACK, para a candidata obter a trava da instalação.

    O supervisor o deriva do pedido de saída, da espera ordenada e da margem. Assim a candidata
    só desiste depois de a antiga poder ter sido derrubada e ainda haver tempo para assumir. Uma
    execução manual conserva o padrão seguro.
    """
    raw = os.environ.get(HANDOVER_TAKEOVER_SECONDS_ENV, "")
    try:
        configured = float(raw)
    except ValueError:
        return HANDOVER_TAKEOVER_SECONDS
    return configured if configured > 0 else HANDOVER_TAKEOVER_SECONDS


async def _handover_features(
    api_url: str, clock: Clock, limit: float = HANDOVER_PROBE_SECONDS
) -> frozenset[str] | None:
    """O que a API aceita, se ela diz saber passar a conexão para uma versão nova; senão `None`.

    Pergunta por até alguns segundos, medidos no relógio (cada consulta pode gastar até
    `FEATURES_TIMEOUT_SECONDS`, então contar só as esperas passaria do prazo). Sem resposta (API
    dormindo, rede) também é "não": a passagem sem queda só vale com a API confirmando, e o
    supervisor tem o caminho de reserva (troca com o agente parado)."""
    started = clock.monotonic()
    while True:
        features = await fetch_api_features(api_url, wait_seconds=FEATURES_TIMEOUT_SECONDS)
        if features is not None:
            return features if HANDOVER_FEATURE in features else None
        if clock.monotonic() - started >= limit:
            return None
        await clock.sleep(2.0)


def _command_to_refuse(raw: str | bytes) -> tuple[str, str] | None:
    """O `id` e o tipo do comando da API que espera resposta; `None` para o que não espera (o
    batimento)."""
    try:
        message = json.loads(raw)
    except ValueError:
        return None
    if (
        not isinstance(message, dict)
        or message.get("source") != "api"
        or message.get("type") == _KEEPALIVE_TYPE
    ):
        return None
    identifier = message.get("id")
    if not isinstance(identifier, str):
        return None
    try:
        return str(uuid.UUID(identifier)), str(message.get("type", ""))
    except ValueError:
        return None


async def _close_within(what: str, step: Awaitable[Any]) -> None:
    """Um passo do encerramento com prazo: estourar ou falhar é registrado e o resto segue."""
    try:
        async with asyncio.timeout(SHUTDOWN_STEP_SECONDS):
            await step
    except TimeoutError:
        _log.warning(
            "%s passou de %.0f s ao encerrar; sigo sem esperar", what, SHUTDOWN_STEP_SECONDS
        )
    except asyncio.CancelledError:
        current = asyncio.current_task()
        if current is not None and current.cancelling():
            # Quem encerra foi cancelado: o cancelamento é dele e segue.
            raise
        # Uma tarefa interna foi cancelada por outro (a escrita da fila que o envio periódico
        # esperava, por exemplo): é falha deste passo, e os seguintes ainda soltam o que ficou.
        _log.warning("um passo interno foi cancelado ao encerrar: %s", what)
    except Exception:
        _log.exception("falha ao encerrar: %s", what)


async def run(
    settings: Settings,
    open_store: StoreFactory,
    kit: DiagnosticsKit | None = None,
    *,
    handover: bool = False,
    relocate: bool = True,
) -> int:
    """Conecta e serve até a credencial ser recusada, a TV mudar de endereço ou outra assumir.

    `handover` (`run --handover`): esta execução é a versão nova de uma passagem sem queda. Ela
    conecta enquanto a antiga ainda serve e deixa para depois de a antiga sair tudo o que é
    compartilhado ou físico (a trava da instalação, o rastro da execução, o diário e a fila de
    diagnóstico, a TV, o canal direto do PC): nada disso tem dois donos ao mesmo tempo.

    A thread da faixa da TV pertence a este escopo: para mesmo se a montagem falhar ou for
    cancelada antes de o agente começar a servir (no caminho normal ela já parou; parar de novo
    não faz nada).

    `relocate=False`: o endereço da TV não é vigiado nem procurado."""
    lanes: list[TvLaneHop | CloudLinkThread] = []
    try:
        return await _serve(
            settings, open_store, kit, handover=handover, lanes=lanes, relocate=relocate
        )
    finally:
        for hop in lanes:
            await hop.stop()


async def _admit(  # noqa: PLR0913 - a identidade, a API, o relógio, o prazo e o modo da passagem
    agent_id: str,
    api_url: str,
    clock: SystemClock,
    confirm_deadline: float,
    *,
    handover: bool,
    settings: Settings,
) -> frozenset[str] | int:
    """A admissão de `_serve`: o que a API aceita na partida, ou o código de saída que a recusa.

    O que a API disse aceitar no momento da partida: a passagem sem queda já o perguntou, e o
    primeiro `hello` não pode sair mais pobre que o da execução que ela substitui."""
    if handover and not settings.update_handover:
        # A passagem está desligada nesta instalação (`update_handover`): nada é aberto, o
        # supervisor usa o caminho de reserva.
        _log.warning("a passagem sem queda está desligada (update_handover); uso a reserva")
        return EXIT_HANDOVER_UNSUPPORTED
    if handover:
        probed = await _handover_features(
            api_url, clock, min(HANDOVER_PROBE_SECONDS, confirm_deadline - clock.monotonic())
        )
        if probed is None:
            # Antes de tudo: nada foi aberto nem gravado, o supervisor só troca de caminho.
            _log.warning(
                "a API não sabe passar a conexão para uma versão nova; uso o caminho de reserva"
            )
            return EXIT_HANDOVER_UNSUPPORTED
        return probed
    if not acquire_slug(agent_id):
        # Outra pasta de instalação (ou uma execução manual) já serve esta identidade.
        print(f"Erro: {ALREADY_RUNNING_MESSAGE}", file=sys.stderr)
        _log.error("%s (mesma identidade)", ALREADY_RUNNING_MESSAGE)
        return EXIT_ALREADY_RUNNING
    return frozenset()


async def _shutdown(  # noqa: PLR0913 - tudo o que o encerramento fecha, nomeado
    exit_watch: asyncio.Task[None],
    takeover: asyncio.Task[None] | None,
    handover_tasks: list[asyncio.Task[None]],
    background: list[asyncio.Task[None]],
    refreshing: set[asyncio.Future[None]],
    *,
    supervisor: ConnectionSupervisor,
    process: ProcessMessage,
    pc: PcSetup | None,
    tv: TvSetup | None,
    tv_hop: TvLaneHop,
    publisher: TvStatePublisher | None,
    kit: DiagnosticsKit,
    owner: asyncio.Event,
    run_state: RunState,
    stopped_because: str,
) -> None:
    """O encerramento de `_serve`: fecha tudo na ordem em que foi aberto, cada passo com prazo."""
    # Ao encerrar, fecha a sessão com a TV de forma limpa (não deixa o canal pendurado).
    exit_watch.cancel()
    if takeover is not None:
        takeover.cancel()
    for task in handover_tasks:
        task.cancel()
    await asyncio.gather(
        exit_watch,
        *(task for task in (takeover, *handover_tasks) if task is not None),
        return_exceptions=True,
    )
    for task in background:
        task.cancel()
    await _close_within("as tarefas de fundo", asyncio.gather(*background, return_exceptions=True))
    for refresh in list(refreshing):
        refresh.cancel()
    await _close_within(
        "a consulta do que a API aceita", asyncio.gather(*refreshing, return_exceptions=True)
    )
    if pc is not None:
        await _close_within("o canal direto do PC", pc.close_direct())
    if pc is not None and pc.volume is not None:
        await _close_within("o volume do PC", pc.volume.aclose())
    if supervisor.stop_reason == STOP_HANDOVER:
        # Uma versão nova já é a dona: o que está em curso (na TV e na faixa do PC) termina
        # antes de tudo ser fechado.
        await process.drain(HANDOVER_DRAIN_SECONDS)
    # Fecha a faixa no laço dela (solta as teclas e os botões lá) e depois para a thread.
    await _close_within("os comandos em curso", process.aclose())
    if pc is not None:
        await _close_within("a thread da entrada do PC", pc.stop_input())
    if tv is not None:
        # No laço da TV: primeiro as tarefas de fundo dela, depois a sessão e os recursos, e só
        # então a thread da faixa para (nenhuma thread fica órfã).
        await _close_within("as tarefas de fundo da TV", tv_hop.stop_jobs())
        await _close_within("a sessão com a TV", tv_hop.call(tv.manager.aclose))
        for close in tv.closers:
            await _close_within("um recurso da TV", tv_hop.call(close))
    await _close_within("a thread da faixa da TV", tv_hop.stop())
    if publisher is not None:
        await _close_within("o publicador do estado da TV", publisher.aclose())
    kit.recorder.flush_pending()
    await _close_within("a fila de diagnóstico", kit.store.flush_appends())
    if owner.is_set():
        # Quem nunca chegou a ser a dona (a passagem não completou) não escreve no rastro dela.
        run_state.end(stopped_because)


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


async def _serve(  # noqa: PLR0912, PLR0913, PLR0915 - composição
    settings: Settings,
    open_store: StoreFactory,
    kit: DiagnosticsKit | None,
    *,
    handover: bool,
    lanes: list[TvLaneHop | CloudLinkThread],
    relocate: bool,
) -> int:
    """O corpo de `run`; `lanes` recebe a faixa da TV antes de ela subir."""
    agent_id = settings.agent_id
    if not agent_id:
        print(_NOT_PAIRED, file=sys.stderr)
        return EXIT_NOT_PAIRED
    secrets = open_store()
    if secrets.get(agent_id) is None:
        print(_NOT_PAIRED, file=sys.stderr)
        return EXIT_NOT_PAIRED
    api_url = require_api_url(settings)
    clock = SystemClock()
    # O pedido de saída ordenada só vale se for mais novo que a partida desta execução.
    exit_signal = HandoverExitSignal()
    # O prazo da confirmação conta do começo desta execução (a sondagem e a montagem entram nele).
    confirm_deadline = clock.monotonic() + _handover_budget()
    # Quando a candidatura volta (4409 antes da posse) o prazo recomeça: ver `handover_restarted`.
    confirm_until = [confirm_deadline]
    admitted = await _admit(
        agent_id, api_url, clock, confirm_deadline, handover=handover, settings=settings
    )
    if isinstance(admitted, int):
        return admitted
    known_features = admitted
    tray = TrayStatus(settings.tv_name, clock)

    kit = kit or build_diagnostics(clock)
    run_state = RunState(installation_base() / "runtime")
    connection_mark = ConnectionMarker(installation_base() / "runtime")
    # Aberto quando esta execução é a dona da instalação: sempre, salvo na passagem sem queda.
    owner = asyncio.Event()
    if not handover:
        owner.set()
    # Aberto quando a TV desta execução está preparada (ou o preparo passou do prazo próprio dele):
    # sempre, salvo na passagem sem queda. Os comandos `tv.*`, o vigia do endereço da TV e o anúncio
    # da conexão esperam por ele; o PC não.
    tv_ready = asyncio.Event()
    # Aberto quando a API confirma que promoveu esta execução (só na passagem sem queda).
    accepted = asyncio.Event()

    def handover_accepted() -> None:
        connection_mark.connected(refresh=True)
        accepted.set()

    def handover_restarted() -> None:
        # A confirmação que já veio era da conexão anterior: vale só a da candidatura de agora.
        accepted.clear()
        confirm_until[0] = clock.monotonic() + HANDOVER_CONFIRM_SECONDS

    shared_state = SharedStateOpener(
        installation_base,
        kit.recorder,
        announce=lambda: announce_start(run_state, kit, settings, build_version()),
        tidy=tidy,
        tidy_timeout=TIDY_TIMEOUT_SECONDS,
    )
    asyncio.get_running_loop().set_exception_handler(loop_exception_handler(kit.recorder))
    if not handover:
        # Um pedido de saída que sobrou de uma passagem que não terminou não vale para esta.
        exit_signal.clear()
        await shared_state.start()
    gate = EnvelopeGate(agent_id)
    envelopes = EnvelopeFactory(agent_id, gate, clock)
    transport = WebSocketTransport(
        build_ws_url(api_url, agent_id),
        lambda: secrets.get(agent_id),
        user_agent=f"uniover-agent/{agent_version()}",
        # A conexão da passagem se apresenta como candidata: a API só a promove com o hello válido.
        handover_candidate=lambda: supervisor.handover_pending,
    )
    # A sessão com a TV e a fila das teclas: no laço principal ou num laço só delas (a faixa da
    # TV, `tv_lane_thread`). Com a faixa, a TV envia pela conexão com a API levando o envio a este
    # laço, e a idade das teclas desconta as paradas dos dois laços.
    main_loop = asyncio.get_running_loop()
    tv_hop = build_tv_lane(
        main_loop,
        enabled=settings.tv_lane_thread and bool(settings.tv_host),
        exception_handler=loop_exception_handler(kit.recorder),
    )
    arrival_progress = LoopProgress() if tv_hop.host is not None else None
    tv = build_tv(
        settings,
        clock,
        transport if tv_hop.host is None else MainLoopTransport(main_loop, transport),
        envelopes,
        secrets,
        arrival_progress=arrival_progress,
    )
    if tv is None:
        tv_hop = build_tv_lane(main_loop, enabled=False)
        arrival_progress = None
    # Sem TV configurada, este PC ainda procura as da rede e passa a controlar a escolhida no app.
    tv_commands = tv if tv is not None else build_search(None, TvKnown(), transport, envelopes)
    lanes.append(tv_hop)
    tv_hop.start()
    if not handover or tv is None:
        tv_ready.set()
    pc = build_pc(
        settings,
        transport,
        envelopes,
        gate=gate,
        # A contagem de energia marcada aqui sobrevive a um reinício (o próximo agente retoma o
        # agendamento, ou avisa o app da perdida). Na passagem sem queda, só depois da posse: até
        # lá a contagem é da execução antiga, que segue viva.
        power_marker=PowerCountdownFile(installation_base() / "runtime"),
        defer_power=handover,
        agent_id=agent_id,
        clock_source=clock,
        record=lambda kind, severity, detail: kit.recorder.record(
            kind,
            "warn" if severity == "warn" else "info",
            detail,
            component="pc",
        ),
        # Diferença de relógio com a API e comandos recusados por idade vão ao diagnóstico; o
        # registrador junta as repetições, então os textos são fixos.
        on_clock_skew=lambda offset: kit.recorder.record(
            "pc.clock_skew",
            "warn",
            "o relógio do PC difere do da API; os comandos do PC são medidos por essa diferença",
            component="pc",
        ),
        on_expired=lambda age: kit.recorder.record(
            "pc.command_expired",
            "warn",
            "comando do PC recusado por chegar velho demais (rede lenta ou reconexão)",
            component="pc",
        ),
        on_clock_unstable=lambda pairs: kit.recorder.record(
            "pc.clock_unstable",
            "warn",
            "os batimentos da API oscilam demais para medir a idade dos comandos do PC "
            "(enlace instável); eles valem como chegaram",
            component="pc",
        ),
        # A entrada do PC roda num laço próprio (thread dedicada, prioridade acima do normal): o
        # resto do agente não a atrasa. Os avisos dela voltam a este laço sem prendê-la.
        isolate_input=settings.pc_input_thread,
        # A pilha das paradas curtas do laço da entrada vai para `logs\stalls.log`.
        stall_logs=installation_base() / "logs" if settings.stall_dump else None,
        devices=build_device_approvals(settings, installation_base()),
        exception_handler=loop_exception_handler(kit.recorder),
        lag_recorder=kit.recorder,
    )
    if pc is not None:
        pc.start()
    # A diferença entre o relógio da API e o monotônico deste agente, medida pelos batimentos da
    # API: uma só, a do PC quando há PC. As teclas da TV também contam a idade por ela, desde o
    # envio, e não desde a chegada (um agente que volta de uma parada não aperta teclas presas).
    api_clock = pc.clock if pc is not None else ClockOffset()
    if tv is not None:
        # Um sinal de presença recusado por idade (relógio do PC fora de hora) vai ao diagnóstico; o
        # registrador junta as repetições, então o texto é fixo (sem a idade exata).
        tv.on_presence_refused = lambda age: kit.recorder.record(
            "tv.presence_clock_skew",
            "warn",
            "sinal de presença da TV recusado: relógio do PC fora de hora ou entrega atrasada; "
            "o ADB não reconecta sozinho até a hora se acertar",
            component="tv",
        )
        if tv.adb_permission is not None:
            # Por que o ADB não conecta (IP novo, chave trocada, TV recusou, falta a prova) vai ao
            # diagnóstico: o administrador vê em Sistema sem abrir o arquivo de registro.
            tv.adb_permission.record_with(
                lambda kind, severity, detail: kit.recorder.record(
                    kind, severity, detail, component="tv_adb"
                )
            )
        if tv.record_permission_with is not None:
            # Por que a Samsung ficou sem permissão e quando voltou, em cada PC.
            tv.record_permission_with(
                lambda kind, severity, detail: kit.recorder.record(
                    kind, severity, detail, component="tv_samsung"
                )
            )
        if not handover:
            for step in tv.prepare:
                await tv_hop.call(step)
    # O agendador da limpeza conta os comandos: ele é da TV, então anota no laço dela.
    note_tv_message = (
        tv_hop.to_tv(tv.cleanup_scheduler.note_message)
        if tv is not None and tv.cleanup_scheduler is not None
        else None
    )
    process = ProcessMessage(
        agent_id,
        gate,
        build_handler(
            clock,
            tv_commands,
            build_remote_care(settings, transport, envelopes, secrets, agent_id),
            pc,
            tv_hop if tv_hop.host is not None else None,
        ),
        envelopes,
        transport,
        # Os ids de POWER já aceitos sobrevivem a reinício e hibernação (POWER alterna a TV).
        power_store=PowerIdFile(installation_base() / "runtime"),
        background_types=tv_commands.background_commands,
        silent_types=tv.silent_commands if tv is not None else (),
        # Comandos de fundo (limpeza, TV Livre, busca) são longos por natureza: só teclas têm teto.
        command_timeout_seconds=settings.tv_command_timeout_seconds if tv is not None else None,
        uncapped_types=tv_commands.background_commands,
        observe_timestamp=api_clock.observe,
        timestamp_age=api_clock.age,
        # A faixa do PC (e o canal direto) tem o laço dela: o comando de entrada que chega pela
        # nuvem fecha antes o canal direto em uso, e a sinalização do canal corre em tarefa própria
        # (a oferta espera a biblioteca), tudo lá dentro.
        pc_lane=pc.lane if pc is not None else None,
        pc_host=pc.host if pc is not None else None,
        lane_detached_types=lane_detached_types(pc),
        notices=_power_outcome_notices(pc),
        on_command=(
            (lambda command: note_tv_message(command.type)) if note_tv_message is not None else None
        ),
        # A fila das teclas da TV: no laço dela, quando a faixa da TV tem um.
        tv_host=tv_hop.host,
        tv_sender=MainLoopTransport(main_loop, transport) if tv_hop.host is not None else None,
        tv_handle_command=(
            build_handler(clock, tv) if tv is not None and tv_hop.host is not None else None
        ),
    )
    # As teclas e o texto da TV pelo canal direto: só onde há TV, canal direto do PC e a opção
    # ligada.
    # A ponte leva o comando ao MESMO caminho das teclas da nuvem (`ProcessMessage`), no laço
    # principal, sem prender o laço da entrada do PC.
    # Uma tecla direta não passa à frente de uma da nuvem que chegou antes (`ArrivalOrder`).
    order = ArrivalOrder() if settings.cloud_link_thread else None
    tv_direct_capabilities: list[str] = []
    if (
        tv is not None
        and pc is not None
        and settings.tv_direct
        and (
            pc.bind_tv_direct(process.submit_direct_tv, order=order)
            if tv_hop.host is None
            # Com a faixa da TV, a tecla vai do laço do canal direto direto ao laço da TV.
            else pc.bind_tv_direct(
                process.tv_lane.submit_direct, to_tv=tv_hop.to_tv(_call_with), order=order
            )
        )
    ):
        tv_direct_capabilities.append(TV_RTC_CAPABILITY)
        if order is not None:
            link_thread = CloudLinkThread(
                order, exception_handler=loop_exception_handler(kit.recorder)
            )
            lanes.append(link_thread)
            link_thread.start()
            transport.read_on(link_thread)
    publisher: TvStatePublisher | None = None
    after_hello: list[Callable[[], Awaitable[None]]] = []
    if tv is not None:
        publisher = TvStatePublisher(
            transport,
            envelopes,
            reports_not_paired=lambda: features.supports_confirmed(NOT_PAIRED_FEATURE),
            reports_waking=lambda: features.supports_confirmed(WAKING_FEATURE),
            reports_adb_permission=lambda: features.supports_confirmed(ADB_PERMISSION_FEATURE),
            adb_permission=lambda: tv.adb_permission.state if tv.adb_permission else None,
            adb_permission_reason=lambda: tv.adb_permission.reason if tv.adb_permission else None,
            reports_wake_hints=lambda: features.supports_confirmed(WAKE_HINTS_FEATURE),
            wake_hints=lambda: tv.wake_check.hints if tv.wake_check else (),
            reports_mode=lambda: features.supports_confirmed(TV_STATE_MODE_FEATURE),
            hardware=lambda: (
                tv.hardware()
                if features.supports_confirmed(TV_STATE_HARDWARE_FEATURE)
                else (None, None)
            ),
        )
        # O estado nasce na sessão (no laço da TV) e é publicado neste laço.
        tv.manager.subscribe(tv_hop.to_main(publisher.publish))
        tv.manager.subscribe(tv_hop.to_main(tray.tv_state))
        manager, announcer = tv.manager, publisher

        async def announce_tv() -> None:
            # A API recém-conectada não conhece o estado: informa o atual logo depois do `hello`.
            await announcer.announce(manager.snapshot())

        after_hello = [announce_tv, *(tv_hop.awaited(step) for step in tv.after_hello)]
    if pc is not None:
        after_hello = [*after_hello, *pc.after_hello]

    diary = AbsenceDiary(installation_base() / "runtime" / "last-alive", clock)
    if not handover:
        diary.start()
    watch = ConnectionWatch()
    health = TaskHealth(clock)
    # O diagnóstico só é declarado e enviado depois de a API dizer que o aceita (uma API anterior
    # recusaria o `hello`).
    # A consulta roda em segundo plano, com prazo curto: a primeira conexão nunca espera por ela, e
    # o `hello` repetido a cada 5 minutos passa a declarar a capacidade assim que a API a listar.
    features = ApiFeatures(
        lambda: fetch_api_features(api_url, wait_seconds=FEATURES_TIMEOUT_SECONDS),
        clock,
        known=known_features,
    )
    if tv is not None:
        tv.api_supports = features.supports
    refreshing: set[asyncio.Future[None]] = set()

    # Se o atraso do laço pode ir no batimento desta conexão (ver `announce_connected`).
    loop_lag_gate = LoopLagGate()

    def start_refresh(then: Callable[[], None] | None = None) -> None:
        """Consulta o que a API aceita já (prazo curto), sem esperar a consulta de fundo."""

        async def refresh_then() -> None:
            if await features.refresh() and then is not None:
                then()

        refresh = asyncio.ensure_future(refresh_then())
        refreshing.add(refresh)
        refresh.add_done_callback(refreshing.discard)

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
            refresh=start_refresh,
        )
        pc.bind_files_api(lambda: features.supports(PC_FILES_CAPABILITY))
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
    shipper = DiagnosticsShipper(
        kit.store,
        kit.recorder,
        transport,
        envelopes,
        clock,
        enabled=lambda: features.supports(DIAGNOSTICS_CAPABILITY),
    )
    # A falha de partida na fila sai no primeiro `hello`, com ou sem auto-verificação.
    delivery = DiagnosticsDelivery(kit.store, features, shipper, self_care=settings.self_care)
    await delivery.prepare()

    def on_disconnected() -> None:
        features.connection_lost()
        loop_lag_gate.connection_lost(refused=transport.last_close_code == POLICY_VIOLATION_CODE)
        process.connection_lost()
        if pc is not None and pc.direct is not None:
            # O canal direto segue uns segundos sem a API (queda curta) e fecha se ela não volta.
            pc.on_lane(pc.direct.api_disconnected)
        tray.disconnected()
        diary.disconnected()
        watch.disconnected_now()
        # O anúncio que esperava a posse é desta sessão: a próxima conexão faz o dela.
        while deferred_announce:
            deferred_announce.pop().cancel()

    async def announce_connected() -> None:
        if pc is not None and pc.direct is not None:
            # Só quem é a dona do PC cuida do canal direto: ele volta a valer com a API.
            # Reconcilia o canal que ficou aberto só se a API a listou (e o `hello` a declara).
            direct = pc.direct
            reconcile = features.supports(RECONCILE_CAPABILITY)
            pc.on_lane(lambda: direct.api_reconnected(reconcile=reconcile))
        tray.connected()
        diary.connected()
        watch.connected_now()
        # A cada conexão, consulta já o que a API aceita, com prazo curto: na partida sem rede, para
        # não esperar o recuo de até 5 min (sem a capacidade, todo aparelho fica barrado); e porque
        # a API do outro lado pode ter mudado (deploy ou volta de versão): o atraso do laço só vai
        # no batimento depois de esta conexão confirmar que ela ainda o aceita (recusas seguidas do
        # batimento fechariam a conexão).
        start_refresh(then=loop_lag_gate.checking())
        for step in after_hello:
            await step()
        await delivery.after_hello()

    deferred_announce: list[asyncio.Task[None]] = []
    webrtc_warmup: asyncio.Task[None] | None = None

    async def announce_when_owner() -> None:
        await owner.wait()
        await tv_ready.wait()
        try:
            await announce_connected()
        except Exception:
            _log.exception("falha ao anunciar a conexão depois de virar a dona")

    async def on_connected() -> None:
        nonlocal webrtc_warmup
        mark_session_started()  # daqui em diante, o que cair não é falha de partida
        if not handover:
            connection_mark.connected()
        # O primeiro hello já saiu. A oferta pode reutilizar a importação sem esperar neste laço.
        if webrtc_warmup is None and pc is not None and pc.direct is not None:
            webrtc_warmup = asyncio.create_task(warm_up_aiortc())
            background.append(webrtc_warmup)
        if owner.is_set():
            await announce_connected()
            return
        # Na passagem sem queda, anunciar a TV e enviar a fila de diagnóstico esperam esta execução
        # ser a dona (a antiga ainda os tem). A conexão não espera junto: a leitura precisa
        # rodar para receber a confirmação da API (ela marca "conectou") e o fechamento.
        deferred_announce.append(asyncio.create_task(announce_when_owner(), name="announce"))

    update_source = FileUpdateStatus(default_status_path(), agent_source_dir())

    async def process_when_owner(raw: str | bytes) -> None:
        if owner.is_set() and tv_ready.is_set():
            await process(raw)
            return
        refusal = _command_to_refuse(raw)
        if owner.is_set() and (refusal is None or not refusal[1].startswith("tv.")):
            # Dona do PC, com a TV ainda sendo preparada: só os comandos da TV esperam.
            await process(raw)
            return
        # A TV (e, antes da posse, o PC) ainda são da antiga ou estão sendo preparados: o comando é
        # recusado na hora, sem prender a leitura do canal (que precisa seguir para ver a
        # confirmação da API, o fechamento e os batimentos).
        if refusal is not None:
            await transport.send(
                envelopes.result(
                    refusal[0], ok=False, code=AGENT_STARTING, message=_STARTING_MESSAGE
                )
            )

    # Atrasos menores que a parada do vigia também explicam lentidão do controle. O piso do
    # conjunto de trabalho é metade do mínimo pedido ao Windows: medido no PC do dono, o agente
    # fica em 38-48 MB sem nada o tirar da memória e caiu a 3-20 MB nas paradas de 12/11. O maior
    # atraso entre dois batimentos vai neles, para a API que o aceita.
    main_loop_lag = LoopLagMonitor(
        working_set_floor=settings.pc_working_set_min_mb * 1024 * 1024 // 2,
        recorder=kit.recorder,
    )

    def keepalive_lag_ms() -> int | None:
        if not loop_lag_gate.allows() or not features.supports(KEEPALIVE_LOOP_LAG_FEATURE):
            return None
        loop_lag_gate.sent()
        return main_loop_lag.take_keepalive_lag_ms()

    async def resend_hello() -> None:
        # O supervisor nasce logo abaixo e, por sua vez, lê o tempo ligado de `greeting`.
        await supervisor.hello_now()

    greeting = HelloAnnouncer(features, windows_uptime_seconds, local_wake_target, resend_hello)
    supervisor = ConnectionSupervisor(
        transport,
        process_when_owner if handover else process,
        envelopes,
        clock,
        random.SystemRandom().random,
        agent_version=build_version(),
        capabilities=lambda: (
            "transport.keepalive.v1",
            *declarable_capabilities(
                (
                    RESTART_CAPABILITY,
                    SWAP_CAPABILITY,
                    # Desligada a passagem, a antiga sai como substituída (4409).
                    *((HANDOVER_CAPABILITY,) if settings.update_handover else ()),
                ),
                features.supports,
            ),
            LOGS_CAPABILITY,
            MAINTENANCE_CAPABILITY,
            *net_wake_capabilities(enabled=settings.net_wake, api_supports=features.supports),
            *delivery.capabilities(),
            *declarable_capabilities(tv_commands.capabilities, features.supports),
            *(
                declarable_capabilities(pc.capabilities, features.supports, pc.present)
                if pc is not None
                else ()
            ),
            *declarable_capabilities(tv_direct_capabilities, features.supports),
        ),
        on_connected=on_connected,
        on_disconnected=on_disconnected,
        os_description=describe_os(),
        pc_mouse=pc.mouse_settings if pc is not None else None,
        uptime_seconds=greeting.hello_uptime_seconds,
        wake_mac=greeting.hello_wake_mac,
        tv=(settings.tv_kind, settings.tv_host) if tv is not None and settings.tv_host else None,
        update_status=lambda: update_body(update_source.read()),
        on_startup_failure=delivery.connection_failed,
        handover=handover,
        # "Conectou" na passagem é a confirmação da API: o que o supervisor lê em `connected.json`.
        on_handover_accepted=handover_accepted,
        # Tirada do lugar antes de ser a dona, a candidata volta já (sem os 60 s do `replaced`).
        is_owner=owner.is_set,
        on_handover_restarted=handover_restarted,
        keepalive_lag_ms=keepalive_lag_ms,
        # Windows: a reconexão acorda quando a rede muda; nos outros sistemas, nada muda.
        network_watcher=network_change_watcher,
        # Com o canal aberto, a troca de rede confere se ele segue de pé (um ping curto).
        liveness=transport.check_alive,
        recorder=kit.recorder,
    )
    # A API passou a listar uma capacidade nova (ex.: depois de um deploy dela): declara já, sem
    # esperar o `hello` de 5 minutos.
    features.on_added = supervisor.hello_now
    features.on_change(greeting.on_api_answered)
    features.on_confirmed(greeting.on_api_answered)

    if pc is not None and pc.unlock is not None:
        # A resposta do ajudante chega na thread da pergunta. Uma que chegue sem sessão aberta não
        # reenvia o `hello`: a lista confirmada depois do da conexão nova pergunta de novo.
        pc.unlock.on_change = partial(
            MainLoopCaller(asyncio.get_running_loop()), greeting.hello_soon
        )
        features.on_confirmed(pc.unlock.refresh)
        features.on_change(pc.unlock.refresh)
    if tv is not None:
        # O `adb` apareceu depois da partida (baixado em segundo plano).
        tv.adb_declared.append(tv_hop.to_main(greeting.hello_soon))
    # O sinal de vida do agente reflete o laço de conexão: preso, ele deixa de ser dado.
    diary.require_healthy(lambda: not supervisor.is_stalled())
    _log.info("agente %s iniciando (api %s)", agent_id, api_url)
    # As tarefas de fundo da TV quando ela tem laço próprio (sobem nele, em `start_background`).
    tv_jobs: list[Callable[[], Coroutine[Any, Any, None]]] = []
    jobs: list[Callable[[], Coroutine[Any, Any, None]]] = [
        UpdateStatusWatcher(update_source, transport, envelopes, clock).run,
        diary.run,
        tray.run,
        # Se o laço de eventos parar, a pilha de todas as threads vai para `crash.log`.
        LoopWatchdog(installation_base() / "logs").run,
        main_loop_lag.run,
    ]
    # O disco da instalação: um diagnóstico quando o espaço piora de nível e outro quando volta.
    root = installation_base()
    jobs = [
        *jobs,
        DiskAlarm(
            lambda: shutil.disk_usage(root).free,
            kit.recorder,
            clock,
            warn_bytes=settings.disk_warn_mb * 1024 * 1024,
            critical_bytes=settings.disk_critical_mb * 1024 * 1024,
        ).run,
    ]
    if tv is not None:
        # A atualização do agente espera a TV ficar parada: a marca de último uso é o que ela lê.
        marker = TvUseMarker(
            root / "runtime" / TV_USE_MARKER_FILE, tv.manager.seconds_since_use, clock
        )
        jobs = [*jobs, marker.run]
        if tv_hop.host is None:
            jobs = [*jobs, tv.manager.watch, *tv.background]
        else:
            # A sessão e as tarefas da TV rodam no laço da faixa; aqui fica só o relógio das
            # paradas deste laço, que a idade das teclas da nuvem também desconta.
            tv_jobs = [tv.manager.watch, *tv.background]
            if arrival_progress is not None:
                jobs = [*jobs, arrival_progress.run]
    if pc is not None:
        # Uma sessão do touchpad também adia a atualização: reiniciar o agente a cortaria no meio.
        pc_marker = TvUseMarker(
            root / "runtime" / PC_USE_MARKER_FILE, pc.use.seconds_since_use, clock
        )
        jobs = [*jobs, pc_marker.run]
        if pc.volume is not None:
            # A leitura periódica: o volume que mudou por fora (o teclado do PC) chega à API.
            jobs = [*jobs, pc.volume.run]
    if settings.self_care:
        care = SelfCare(
            build_checks(
                settings,
                api_url=api_url,
                watch=watch,
                health=health,
                signals=RuntimeFlagSignals(),
            ),
            kit.recorder,
            clock,
            on_critical=lambda outcome: roll_back_if_in_trial(outcome, kit),
        )
        jobs = [*jobs, care.run, shipper.run]
    if settings.self_care or tv is not None or pc is not None:
        # O pareamento pelo app e o estado "não pareada" também dependem do que a API aceita.
        jobs = [*jobs, features.run]
    # Já com a conexão a caminho: a primeira tecla encontra o modelo dela carregado.
    models_warmup = asyncio.create_task(asyncio.to_thread(warm_up_models))
    # Cada tarefa de fundo é supervisionada: erro vira registro e ocorrência, e ela recomeça.
    background: list[asyncio.Task[None]] = [models_warmup]

    def start_background() -> None:
        background.extend(
            asyncio.create_task(
                keep_running(
                    job.__qualname__, job, clock=clock, recorder=kit.recorder, health=health
                )
            )
            for job in jobs
        )
        if tv_jobs:
            tv_health = tv_hop.health(health)
            tv_hop.start_jobs(
                partial(
                    keep_running,
                    job.__qualname__,
                    job,
                    clock=clock,
                    recorder=kit.recorder,
                    health=tv_health,
                )
                for job in tv_jobs
            )

    async def prepare_tv() -> None:
        """Preparo da TV (o ADB) de quem acabou de virar a dona, e o `hello` com o que ele declarou.

        Roda como tarefa própria: passado `HANDOVER_TV_PREPARE_SECONDS` a passagem segue sem ele, e
        ele termina quando terminar (cancelá-lo no meio deixaria a capacidade sem ser declarada).
        Uma falha é registrada e nunca derruba a execução que já é a dona do PC."""
        assert tv is not None  # noqa: S101 - só é agendada com TV
        try:
            for step in tv.prepare:
                await tv_hop.call(step)
        except Exception:
            _log.exception("falha no preparo da TV depois da passagem; sigo sem ele")
        # Antes do `hello`, que é o que diz à API que a TV pode ser comandada: um comando pode vir
        # antes de o envio dele devolver, e não pode ser recusado.
        tv_ready.set()
        # As capacidades do preparo não estavam no `hello` da candidata: sem o reenvio, a API só as
        # leria no `hello` periódico, até 5 minutos depois.
        try:
            await supervisor.hello_now()
        except Exception:
            _log.warning("não consegui reenviar o hello depois do preparo da TV", exc_info=True)

    handover_tasks: list[asyncio.Task[None]] = []

    async def take_over() -> None:
        """Passagem sem queda: espera a execução antiga largar a trava e só então abre o dela.

        Sem a confirmação da API da candidatura de agora, a antiga não foi mandada sair: passado o
        prazo (contado do começo desta execução, `HANDOVER_CONFIRM_SECONDS`, e recomeçado se a
        candidatura voltou) ela desiste (nada mudou para ninguém) e a trava nem é tentada. Com a
        confirmação, ela espera o prazo de tomada da trava (a antiga sai ao receber o 4410, ou o
        supervisor a derruba)."""
        logged = clock.monotonic()
        accepted_at: float | None = None
        takeover_budget = _handover_takeover_budget()
        while True:
            now = clock.monotonic()
            if accepted.is_set():
                if accepted_at is None:
                    accepted_at = now
                if await asyncio.to_thread(_acquire_all, agent_id):
                    break
                if now >= accepted_at + takeover_budget:
                    _log.error(
                        "a API me promoveu, mas a execução anterior não largou a trava em %.0f s",
                        takeover_budget,
                    )
                    raise HandoverTimeout
                if now - logged >= HANDOVER_WAIT_LOG_SECONDS:
                    logged = now
                    _log.warning(
                        "a API me promoveu, mas a execução anterior ainda não largou a trava"
                    )
            else:
                # Sem a confirmação de agora (ou ela foi desfeita por um 4409): o prazo da trava
                # só começa a contar da confirmação seguinte.
                accepted_at = None
                if now >= confirm_until[0]:
                    _log.error("a API não confirmou a passagem a tempo")
                    raise HandoverTimeout
            await clock.sleep(HANDOVER_POLL_SECONDS)
        # Sob a trava, antes de virar dona: a antiga ainda gravou POWER depois que esta nascer.
        await process.refresh_power_ids()
        previous = shared_state.begin()
        if (
            pc is not None
            and pc.release_orphans is not None
            and previous is not None
            and previous.outcome != "clean"
        ):
            # A antiga NÃO saiu de forma ordenada (foi derrubada ou morreu): ela não soltou o que
            # apertou. Numa saída ordenada ela mesma solta tudo, e o que está apertado agora pode
            # ser de uma pessoa de verdade. Solto no laço da entrada, antes do primeiro comando.
            pc.on_lane(pc.release_orphans)
        _own_power(pc)
        diary.start()
        if pc is not None and pc.approvals is not None:
            pc.on_lane(pc.approvals.load_decisions)
            pc.on_lane(pc.approvals.note_api)
        # Dona logo depois da trava: o PC já atende. A arrumação da pasta e o preparo da TV (que
        # podem levar dezenas de segundos) não seguram mais a recusa `agent_starting`.
        owner.set()
        connection_mark.ready()
        _log.info("passagem concluída: esta execução é a dona do PC")
        handover_tasks.append(asyncio.create_task(shared_state.tidy_folder(), name="tidy"))
        if tv is not None:
            preparing = asyncio.create_task(prepare_tv(), name="tv-prepare")
            handover_tasks.append(preparing)
            done, _ = await asyncio.wait({preparing}, timeout=HANDOVER_TV_PREPARE_SECONDS)
            if not done:
                _log.warning(
                    "o preparo da TV passou de %.0f s; sigo sem esperar por ele",
                    HANDOVER_TV_PREPARE_SECONDS,
                )
        tv_ready.set()  # o preparo que passou do prazo ainda não a liberou
        start_background()

    if not handover:
        start_background()
    takeover = asyncio.create_task(take_over(), name="takeover") if handover else None
    relocator = (
        build_relocator(
            settings,
            clock,
            lambda: tv.manager.snapshot().connection == "hot",
            tv.known,
            tv_hop.to_tv(tv.watchdog.request) if tv.watchdog is not None else None,
            lambda: tv.light_settings.focus_active if tv.light_settings is not None else False,
            tv_hop.awaited(tv.manager.reopen_unattended),
            on_probe=tv_hop.to_tv(tv.manager.note_probe),
            recorder=kit.recorder,
            start=agent_start(),
            session_epoch=lambda: tv.manager.epoch,
        )
        if tv is not None and relocate
        else None
    )
    if tv is not None and relocator is not None:
        # Alguém pediu a TV pelo app e ela não atendeu: o vigia confere e procura já.
        tv.manager.on_wanted_unreachable(tv_hop.to_main(relocator.nudge))

    async def watch_exit_request() -> None:
        """A execução em uso sai de forma ordenada quando o supervisor pede (numa passagem sem
        queda em que ela já foi substituída e não saiu sozinha). A execução da passagem só começa a
        olhar depois de virar a dona (e ignora o pedido que leva o código dela)."""
        await owner.wait()
        while not exit_signal.requested():
            await clock.sleep(HANDOVER_EXIT_POLL_SECONDS)
        _log.info("o supervisor pediu a saída ordenada (passagem sem queda); encerro")
        supervisor.request_stop(STOP_HANDOVER)

    exit_watch = asyncio.create_task(watch_exit_request(), name="handover-exit")
    moved = False
    timed_out = False
    stopped_because = "erro"
    try:
        moved = await supervise(
            supervisor, relocator, clock=clock, kit=kit, ready=tv_ready, takeover=takeover
        )
        stopped_because = _stop_reason_text(moved, supervisor.stop_reason)
        if supervisor.stop_reason == STOP_DUPLICATE:
            kit.recorder.record(
                "agent.duplicate",
                "error",
                "outro agente com a mesma identidade tomou a conexão duas vezes em poucos minutos; "
                "este encerrou em vez de disputar",
                component="main",
            )
    except HandoverTimeout:
        stopped_because = "passagem_sem_dona"
        timed_out = True
    except asyncio.CancelledError:
        stopped_because = "cancelado"
        raise
    finally:
        await _shutdown(
            exit_watch,
            takeover,
            handover_tasks,
            background,
            refreshing,
            supervisor=supervisor,
            process=process,
            pc=pc,
            tv=tv,
            tv_hop=tv_hop,
            publisher=publisher,
            kit=kit,
            owner=owner,
            run_state=run_state,
            stopped_because=stopped_because,
        )
    return _exit_code(supervisor, timed_out=timed_out, moved=moved)
