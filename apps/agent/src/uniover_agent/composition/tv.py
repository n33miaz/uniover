"""Montagem da TV (Android TV, Samsung e Roku), pareamento e varredura da rede."""

import asyncio
import logging
import sys
import time
import uuid
from collections.abc import Awaitable, Callable, Collection, Coroutine, Sequence
from dataclasses import dataclass, field
from functools import partial
from pathlib import Path
from typing import Any

from uniover_agent.adapters.adb_authorization import AdbAuthorization, AdbKeys, resolve_tv_mac
from uniover_agent.adapters.android_tools import aapt2_watch, adb_watch
from uniover_agent.adapters.apk_tools import (
    Aapt2Inspector,
    FileIconCache,
    TempApkScratch,
    default_icons_dir,
)
from uniover_agent.adapters.arp import arp_mac
from uniover_agent.adapters.cleanup_day_file import CleanupDayFile
from uniover_agent.adapters.installation import installation_base
from uniover_agent.adapters.known_tvs import (
    TvRecord,
    current_tv,
    load_known_tvs,
    tv_ids,
)
from uniover_agent.adapters.local_config import ConfigValue, update_config
from uniover_agent.adapters.maintenance_signals import RuntimeFlagSignals
from uniover_agent.adapters.tv_adb import AdbTv, locate_adb
from uniover_agent.adapters.tv_discovery import (
    ANDROID_REMOTE_PORT,
    REFUSAL_WAIT_SECONDS,
    DiscoveredTv,
    PortState,
    TvKindName,
    find_tvs,
    tcp_probe,
)
from uniover_agent.adapters.tv_livre_apk import ReleaseApkSource
from uniover_agent.adapters.tv_livre_signer import ApkSignerVerifier
from uniover_agent.adapters.tv_locate import build_liveness
from uniover_agent.adapters.tv_nearby import (
    PendingSwitch,
    SharedSearch,
    build_finder,
    build_selector,
    point_at,
)
from uniover_agent.adapters.tv_pairing import TvPairingError, is_paired, pair_tv
from uniover_agent.adapters.tv_remote_v2 import (
    ANDROID_OPTIONAL_KEYS,
    STANDBY_KEY,
    AndroidTvRemoteV2,
)
from uniover_agent.adapters.tv_roku import (
    ROKU_APP_PREFIX,
    ROKU_BLOCKED_MESSAGE,
    ROKU_OPTIONAL_KEYS,
    RokuDriver,
    fetch_roku_info,
    roku_blocked,
)
from uniover_agent.adapters.tv_samsung import (
    SAMSUNG_CLIENT_NAME,
    SAMSUNG_DRAWN_APP_IDS,
    SAMSUNG_OPTIONAL_KEYS,
    PermissionRecorder,
    SamsungTvDriver,
)
from uniover_agent.adapters.tv_samsung_pairing import pair_samsung_tv
from uniover_agent.adapters.tv_samsung_pin import SamsungPin
from uniover_agent.adapters.tv_samsung_volume import SamsungVolume
from uniover_agent.adapters.tv_state_files import (
    claim_shared_light_file,
    has_shared_light_file,
    light_state_path,
    livre_state_path,
)
from uniover_agent.adapters.tv_volume_check import check_volume
from uniover_agent.adapters.wol import send_wake_on_lan
from uniover_agent.composition.samsung_tokens import (
    SAMSUNG_FIRST_START_KEY,
    SavedToken,
    first_use_allowed,
    keep_samsung_token_names,
    kept_samsung_tokens,
    mark_samsung_permission,
    move_samsung_token,
    record_first_start,
    remember_samsung_certificate,
    samsung_certificate,
    samsung_identity,
    samsung_identity_of,
    samsung_permission_slot,
    samsung_token_name,
    save_samsung_token,
    select_samsung_token,
    set_aside_samsung_token,
)
from uniover_agent.composition.system import (
    EXIT_FAILURE,
    EXIT_OK,
    EXIT_TV_CODE_ON_PHONE,
    EXIT_TV_PERMISSION_ON_PHONE,
    agent_version,
)
from uniover_agent.config import (
    Settings,
    adb_key_backup_dir,
    config_path,
    require_cleanup_keep,
    require_tv_host,
    tv_cert_dir,
)
from uniover_agent.core import (
    ADB_REBIND_CAPABILITY,
    DISCOVERY_CAPABILITY,
    PERMISSION_CAPABILITY,
    POWER_OFF_CAPABILITY,
    PRESENCE_CAPABILITY,
    PRESENCE_TYPE,
    SAMSUNG_MAINTENANCE_CAPABILITY,
    SETTINGS_OPEN_CAPABILITY,
    TEXT_CAPABILITY,
    AppIconPublisher,
    AppsAnnouncer,
    Command,
    CommandResult,
    EnvelopeFactory,
    FocusBackgroundCloser,
    Handler,
    IconResolver,
    ResultStatus,
    SamsungMaintenance,
    SamsungMaintenanceScheduler,
    SamsungTvApps,
    TextReconciler,
    TvApps,
    TvCleanup,
    TvCleanupScheduler,
    TvIdentity,
    TvKnown,
    TvLightSettings,
    TvPermission,
    TvSessionManager,
    TvSettings,
    TvState,
    TvWatchdog,
    UserActivity,
    WatchdogEvents,
    WholeFieldText,
    tv_adb_rebind_handler,
    tv_app_launch_handler,
    tv_apps_refresh_handler,
    tv_cleanup_handler,
    tv_cleanup_skipped_handler,
    tv_discover_handler,
    tv_key_handler,
    tv_power_off_handler,
    tv_presence_handler,
    tv_settings_open_handler,
    tv_text_handler,
    tv_wake_handler,
    unsupported_handler,
    user_initiated,
)
from uniover_agent.core.loop_progress import LeastElapsed, LoopProgress
from uniover_agent.core.tv.adb_permission import AdbPermissionTracker
from uniover_agent.core.tv.discovery import SELECT_CAPABILITY, tv_select_handler
from uniover_agent.core.tv.handlers import LoopElapsed
from uniover_agent.core.tv.key_timing import KeyTimings
from uniover_agent.core.tv.livre import CAPABILITY as LIVRE_CAPABILITY
from uniover_agent.core.tv.livre import EXTENDED_CAPABILITY as LIVRE_EXTENDED_CAPABILITY
from uniover_agent.core.tv.livre import NOTICE_CAPABILITY as LIVRE_NOTICE_CAPABILITY
from uniover_agent.core.tv.livre import (
    PUBLISHED_VERSION_FEATURE as LIVRE_PUBLISHED_VERSION_FEATURE,
)
from uniover_agent.core.tv.livre import (
    SLEEP_NO_INSTALL_CAPABILITY,
    LivreStateFile,
    PhotoStaging,
    TvLivre,
    tv_livre_handler,
    tv_livre_photo_handler,
)
from uniover_agent.core.tv.locator import normalize_id
from uniover_agent.core.tv.pairing import PAIR_CAPABILITY, TvPairing
from uniover_agent.core.tv.prompt_lease import (
    LEASE_CAPABILITY,
    LEASE_TYPE,
    PromptGuard,
    PromptLeases,
    tv_permission_lease_handler,
)
from uniover_agent.core.tv.wake_settings import WakeSettingsCheck
from uniover_agent.ports import (
    AdbPermissionSink,
    AdbUnauthorized,
    Clock,
    SecretStore,
    Transport,
    TransportError,
)

_log = logging.getLogger("uniover_agent")
# Portas do serviço do controle remoto da Android TV: só se dá por de pé com as duas abertas.
REMOTE_SERVICE_PORTS = (ANDROID_REMOTE_PORT, 6467)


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
    # Chamados quando `tv.adb` é declarado fora da partida (autorização dada depois).
    adb_declared: list[Callable[[], None]] = field(default_factory=list)
    # Rodam ao encerrar o agente (cancelam o que ficou agendado).
    closers: list[Callable[[], Awaitable[None]]] = field(default_factory=list)
    # O que a API diz aceitar (preenchido na conexão): campo novo só vai a quem entende.
    api_supports: Callable[[str], bool] = lambda _feature: False
    hardware: Callable[[], tuple[str | None, str | None]] = lambda: (None, None)
    # As concessões da tela de espera do celular (uma por montagem da TV): tudo o que pode fazer a
    # TV mostrar um aviso as consulta. `None` na Roku, que nunca pergunta nada.
    leases: PromptLeases | None = None


def new_leases(settings: Settings, clock: Clock) -> PromptLeases:
    return PromptLeases(clock.monotonic, settings.tv_permission_lease_max_seconds, clock.sleep)


def attach_leases(setup: TvSetup, leases: PromptLeases) -> None:
    """Liga `tv.permission.lease.v1`: o celular na tela de espera avaliza os avisos da TV."""
    setup.leases = leases
    setup.handlers[LEASE_TYPE] = tv_permission_lease_handler(leases)
    setup.silent_commands.add(LEASE_TYPE)
    setup.capabilities.append(LEASE_CAPABILITY)
    setup.background.append(leases.run)


def build_tv(  # noqa: PLR0913 - o relógio da chegada só com a faixa da TV à parte
    settings: Settings,
    clock: Clock,
    transport: Transport,
    envelopes: EnvelopeFactory,
    secrets: SecretStore | None = None,
    *,
    arrival_progress: LoopProgress | None = None,
) -> TvSetup | None:
    """A sessão da TV (veja `build_driver_setup`) e, nela, a procura de TVs na rede do agente.

    `arrival_progress` é o relógio do laço que recebe as teclas, quando ele não é o da TV (a faixa
    da TV num laço próprio): a parada de qualquer um dos dois não envelhece a tecla."""
    if secrets is not None:
        # Whatever the TV is: a Samsung chosen later is not the one configured at the first start.
        try:
            record_first_start(secrets, settings.tv_name, settings.tv_host)
        except Exception as exc:
            _log.warning("não consegui gravar a TV da primeira partida (%s)", type(exc).__name__)
    setup = build_driver_setup(
        settings, clock, transport, envelopes, secrets, arrival_progress=arrival_progress
    )
    if setup is not None:
        attach_discovery(setup, settings)
        if has_shared_light_file(installation_base()):

            async def claim() -> None:
                claim_shared_light_file(installation_base(), settings.tv_name)

            # Whatever the TV is: one chosen later is not the one configured at the first start.
            setup.prepare.insert(0, claim)
    return setup


def attach_discovery(setup: TvSetup, settings: Settings) -> None:
    """Acrescenta `tv.discover.v1`: ao adicionar uma TV, o app mostra as que estão na rede."""
    pending = PendingSwitch()
    search = SharedSearch()
    finder = build_finder(settings.tv_host, setup.known, pending=pending, search=search)
    setup.handlers["tv.discover.v1"] = tv_discover_handler(finder, setup.transport, setup.envelopes)
    setup.background_commands.add("tv.discover.v1")
    setup.capabilities.append(DISCOVERY_CAPABILITY)
    # Any found TV can be chosen from the app: the agent points at it and restarts to use it.
    selector = build_selector(
        settings.tv_host,
        setup.known,
        config_path(),
        RuntimeFlagSignals().request_restart,
        pending=pending,
        search=search,
    )
    setup.handlers["tv.select.v1"] = tv_select_handler(selector)
    setup.background_commands.add("tv.select.v1")
    setup.capabilities.append(SELECT_CAPABILITY)


def build_driver_setup(  # noqa: PLR0913 - idem `build_tv`
    settings: Settings,
    clock: Clock,
    transport: Transport,
    envelopes: EnvelopeFactory,
    secrets: SecretStore | None = None,
    *,
    arrival_progress: LoopProgress | None = None,
) -> TvSetup | None:
    """Sessão pelo driver configurado, ou `None` sem endereço da TV.

    A Android TV com endereço e ainda sem o par certificado/chave (o instalador deixa o código para
    o celular) também é montada: ela nasce `not_paired` e com o `tv.pair.v1`, para a pessoa parear
    pelo app. Até lá o controle só confere se a TV atende na rede: sem o par nenhuma sessão abre e
    o código só aparece na TV quando a pessoa pede.
    """
    if not settings.tv_host:
        return None
    host = require_tv_host(settings.tv_host)
    if settings.tv_kind == "samsung":
        return build_samsung_tv(
            settings, clock, transport, envelopes, secrets, arrival_progress=arrival_progress
        )
    if settings.tv_kind == "roku":
        return build_roku_tv(
            settings, clock, transport, envelopes, arrival_progress=arrival_progress
        )
    cert_dir = tv_cert_dir(settings.tv_name)
    paired = is_paired(cert_dir)
    if not paired:
        _log.warning(
            "TV configurada, mas ainda não pareada. Pareie pelo app ou por `uniover-agent tv-pair`."
        )
    known = TvKnown(settings.tv_id_hint, settings.tv_mac)

    async def learn_android_mac() -> None:
        # A sessão autenticada prova que o ARP deste endereço pertence à TV pareada.
        if known.mac is not None:
            return
        mac = await arp_mac(host)
        if mac is not None:
            update_config(config_path(), {"tv_mac": mac})
            known.mac = mac
            _log.info("MAC da TV guardado a partir da tabela ARP")

    async def wake_on_lan() -> bool:
        # O MAC vem do arquivo ou é aprendido na primeira conexão; sem ele não há pacote mágico.
        return known.mac is not None and await send_wake_on_lan(known.mac, host)

    remote = AndroidTvRemoteV2(
        host,
        settings.tv_client_name,
        cert_dir,
        on_connected=learn_android_mac,
        text_cursor=settings.tv_text_cursor,
        text_trace=settings.tv_text_trace,
        text_counters=settings.tv_text_counters,
    )
    manager = TvSessionManager(
        clock,
        remote,
        hibernate_seconds=settings.tv_hibernate_seconds,
        liveness=build_liveness("android", host),
        wake_on_lan=wake_on_lan,
        standby_key=STANDBY_KEY,
        power_off_read_timeout_seconds=settings.tv_power_off_read_timeout_seconds,
        power_off_confirmation_timeout_seconds=settings.tv_power_off_confirmation_timeout_seconds,
        warm_timeout_seconds=settings.tv_session_warm_timeout_seconds,
        disconnect_timeout_seconds=settings.tv_session_disconnect_timeout_seconds,
        certificate_refusals_needed=settings.tv_certificate_refusals_needed,
        certificate_refusal_gap_seconds=settings.tv_certificate_refusal_gap_seconds,
        paired=paired,
    )
    # `POWER` passa como as outras teclas (agente antigo ou app antigo): o app só o manda depois da
    # folha de confirmação e a API só o aceita pela rota própria de desligar. O desligamento com
    # leitura (`tv.power.off.v1`) só aperta a tecla com a TV lida como ligada e nunca a repete.
    # Os tempos de cada tecla (fila, sessão, envio), resumidos por minuto com uso no registro.
    timings = KeyTimings(version=agent_version(), driver="android-remote")
    # A parada do laço do próprio agente não envelhece a tecla (até o teto da idade inteira).
    loop_progress = LoopProgress()
    keys = tv_key_handler(
        manager,
        timings=timings,
        loop_elapsed=key_elapsed(loop_progress, arrival_progress),
        direct_elapsed=loop_progress.elapsed_since,
    )
    text = TextReconciler(
        manager,
        monotonic=clock.monotonic,
        keys=settings.tv_text_by_keys,
        key_pause_seconds=settings.tv_text_key_pause_ms / 1000,
        remote_settle_seconds=settings.tv_text_remote_settle_ms / 1000,
        adb_group_chars=settings.tv_text_adb_group_chars,
        sleep=clock.sleep,
        remote_connected=lambda: remote.connected,
    )
    # O estado real do campo (quando a TV o manda) semeia o diff da digitação; outro app em foco ou
    # uma sessão nova o tornam velho, e então vale o comportamento de antes.
    remote.on_text_field(text.observe_field)
    remote.on_app(text.observe_app)
    manager.on_session_opening(text.forget_session)
    was_hot = False

    def forget_text_on_loss(state: TvState) -> None:
        nonlocal was_hot
        hot = state.connection == "hot"
        if was_hot and not hot:
            text.forget_session()
        was_hot = hot

    manager.subscribe(forget_text_on_loss)
    _log.info(
        "digitação na TV: teclas do controle remoto %s",
        "ligadas" if settings.tv_text_by_keys else "desligadas",
    )
    setup = TvSetup(
        manager,
        transport,
        envelopes,
        hardware=lambda: remote.hardware,
        handlers={
            "tv.key.v1": keys,
            "tv.key.v2": keys,
            "tv.key.v3": keys,
            "tv.power.off.v1": tv_power_off_handler(manager),
            "tv.text.v1": tv_text_handler(manager, reconciler=text, monotonic=clock.monotonic),
            "tv.wake.v1": tv_wake_handler(manager),
            "tv.app.launch.v1": tv_app_launch_handler(manager),
        },
        capabilities=[
            "tv.remote",
            "tv.kind.android",
            POWER_OFF_CAPABILITY,
            *key_capabilities(ANDROID_OPTIONAL_KEYS),
        ],
        text=text,
        known=known,
        background=[timings.run, loop_progress.run],
        # A janela corrente dos tempos sai no registro ao encerrar (depois do dreno das teclas).
        closers=[timings.aclose],
    )
    leases = new_leases(settings, clock)
    attach_leases(setup, leases)
    attach_pairing(setup, settings, host, cert_dir, remote, leases)
    # Cada tarefa seguinte insere aqui só a linha dela; o gerenciador é o único dono da conexão.
    adb = compose_adb(setup, settings, host, clock)  # [composição: adb]
    if adb is not None:
        manager.set_volume_reader(volume_reader_when_push_is_silent(manager, adb))
    compose_watchdog(setup, settings, host, clock, adb)  # [composição: vigia]
    return setup


def key_elapsed(loop_progress: LoopProgress, arrival_progress: LoopProgress | None) -> LoopElapsed:
    """O relógio da idade das teclas: o do laço da TV e, se for outro, o do laço que as recebe."""
    if arrival_progress is None:
        return loop_progress.elapsed_since
    return LeastElapsed(loop_progress, arrival_progress)


def attach_pairing(  # noqa: PLR0913, PLR0917 - a montagem e o que ela liga
    setup: TvSetup,
    settings: Settings,
    host: str,
    cert_dir: Path,
    remote: AndroidTvRemoteV2,
    leases: PromptLeases,
) -> None:
    """Acrescenta `tv.pair.v1`: o dono pareia a Android TV de novo pelo app (só por toque dele)."""

    async def run(ask_code: Callable[[], Awaitable[str]]) -> None:
        await pair_tv(host, settings.tv_client_name, cert_dir, ask_code, guard=PromptGuard(leases))

    async def paired() -> None:
        # O contexto TLS fica no cliente da biblioteca: um par refeito pede um cliente novo.
        remote.forget_client()
        for hook in setup.on_paired:
            try:
                await hook()
            except Exception:
                _log.exception("falha ao refazer o que depende do pareamento")
        await setup.manager.pairing_done()

    pairing = TvPairing(run, paired, leases=leases)
    setup.handlers["tv.pair.v1"] = pairing.handler()
    # A espera pelo código e pela TV não pode segurar as teclas na fila.
    setup.background_commands.add("tv.pair.v1")
    setup.capabilities.append(PAIR_CAPABILITY)
    setup.closers.append(pairing.aclose)


def volume_reader_when_push_is_silent(
    manager: TvSessionManager, adb: AdbTv
) -> Callable[[], Awaitable[int | None]]:
    """Reserva do volume da Android TV: lê pelo shell se não houve push após a última tecla.

    O canal remoto da Android TV avisa o volume sozinho (de graça); ler pelo `adb` a cada tecla
    seria carga a mais numa TV que já engasgou com ela. Por isso o `adb` só entra enquanto o estado
    não atualizou o nível após a tecla, como em algumas soundbars por HDMI-ARC/CEC.
    """

    async def read() -> int | None:
        if manager.remote_volume_seen:
            return None
        level = await adb.read_volume()
        # Um push durante a consulta é mais recente que a resposta do shell.
        return None if manager.remote_volume_seen else level

    return read


def key_capabilities(keys: Sequence[str]) -> list[str]:
    """Capacidades de teclas: a versão da mensagem e uma por tecla opcional que a TV tem.

    O app usa esta lista para oferecer os botões extras; tecla que a TV não tem não é declarada.
    """
    return ["tv.key.v3", *(f"tv.key.{key}" for key in keys)]


def samsung_client_name_key(tv_name: str) -> str:
    """Onde o cofre guarda o nome com que o UniOver se apresentou à TV (junto do token)."""
    return f"samsung-name:{tv_name}"


def samsung_permission_key(tv_name: str) -> str:
    """Marca no cofre: a TV pediu a permissão de novo e o agente só confere o token guardado de
    tempos em tempos (sobrevive a reiniciar e a atualizar o agente; sai quando o token abre)."""
    return samsung_permission_slot(tv_name)


def resolve_samsung_client_name(secrets: SecretStore, tv_name: str, legacy_name: str) -> str:
    """O nome do cliente na TV, sempre o mesmo depois de escolhido.

    A TV liga a permissão ao nome: trocá-lo faria o aviso "Permitir" voltar. O nome fica no cofre
    (que atualizar ou reinstalar o agente não apaga). Token já guardado sem nome gravado é de
    antes desta regra: foi pareado com `legacy_name` (a configuração), que passa a ser o nome
    gravado. Sem token, vale o nome fixo do UniOver.
    """
    key = samsung_client_name_key(tv_name)
    stored = secrets.get(key)
    if stored:
        return stored
    name = legacy_name if secrets.get(samsung_token_name(tv_name)) else SAMSUNG_CLIENT_NAME
    secrets.set(key, name)
    return name


def samsung_cert_check(settings: Settings) -> bool:
    return bool(getattr(settings, "tv_samsung_cert_check", True))


def samsung_token_usable(settings: Settings, secrets: SecretStore, tv_name: str, host: str) -> bool:
    """Is it known which TV the saved token may be sent to (or is this its one first use)?"""
    return (
        not samsung_cert_check(settings)
        or samsung_certificate(secrets, tv_name) is not None
        or first_use_allowed(secrets, tv_name, host)
    )


def samsung_pin(
    settings: Settings, secrets: SecretStore, host: str, identity: tuple[str, ...]
) -> SamsungPin | None:
    """The certificate the configured TV must show before its token is sent; `None` when off."""
    if not samsung_cert_check(settings):
        return None
    name = settings.tv_name
    record = partial(remember_samsung_certificate, secrets, name, identity)
    allowed = first_use_allowed(secrets, name, host)
    return SamsungPin(samsung_certificate(secrets, name), first_use=record if allowed else None)


def build_samsung_tv(  # noqa: PLR0913, PLR0915 - idem `build_tv`
    settings: Settings,
    clock: Clock,
    transport: Transport,
    envelopes: EnvelopeFactory,
    secrets: SecretStore | None,
    *,
    arrival_progress: LoopProgress | None = None,
) -> TvSetup | None:
    """Compõe o que a Samsung Tizen oferece: remoto, apps e a manutenção por REST (sem ADB)."""
    if secrets is None:
        _log.warning("TV Samsung configurada, mas o cofre não foi aberto para ler o pareamento.")
        return None
    # The client name first: it still reads a token saved before names were recorded.
    client_name = resolve_samsung_client_name(secrets, settings.tv_name, settings.tv_client_name)
    identity = samsung_identity(settings)
    token, mine = select_samsung_token(secrets, settings.tv_name, identity)
    mine = mine and bool(identity)  # a TV set by address only has not recorded its token yet
    host = require_tv_host(settings.tv_host)
    if not samsung_token_usable(settings, secrets, settings.tv_name, host):
        # Nothing says which TV the token belongs to: it stays in the vault and is not sent.
        token, mine = None, False
    # Sem token ou com a marca de permissão: a TV precisa do aceite de alguém. A sessão é montada
    # do mesmo jeito (para o app poder pedi-lo), mas nenhuma conexão é tentada antes do pedido.
    mark = secrets.get(samsung_permission_key(settings.tv_name))
    marked = mark is not None
    needs_permission = token is None or marked
    if token is None:
        _log.warning(
            "TV Samsung configurada, mas ainda sem permissão. "
            "Peça pelo app ou rode `uniover-agent tv-pair --kind samsung`."
        )
    known = TvKnown(settings.tv_id_hint, settings.tv_mac)
    leases = new_leases(settings, clock)
    guard = PromptGuard(leases)
    displaced: dict[str, SavedToken | None] = {}
    pin = samsung_pin(settings, secrets, host, identity)

    async def request_token(current: str | None) -> str:
        value = await pair_samsung_tv(host, client_name, token=current, guard=guard, pin=pin)
        if value == current and pin is not None and (seen := pin.confirm()) is not None:
            # The same token, allowed again: the TV may have a new certificate.
            ids = samsung_identity_of(known.hint, known.mac)
            remember_samsung_certificate(secrets, settings.tv_name, ids, seen)
        return value

    def keep_token(value: str) -> None:
        nonlocal token, mine, displaced
        ids = samsung_identity_of(known.hint, known.mac)
        # Without a name yet, the token still has to be recorded once the TV says who it is.
        token, mine = value, bool(ids)
        set_aside_samsung_token(secrets, settings.tv_name, ids)
        displaced = kept_samsung_tokens(secrets, settings.tv_name, ids)
        save_samsung_token(secrets, settings.tv_name, ids, value, pin.confirm() if pin else None)

    def learn_identity(found: TvIdentity) -> None:
        nonlocal displaced
        if token is not None and displaced and known.conflicts(found):
            # The address is of another TV: its token was just saved under the configured TV.
            names = samsung_identity_of(*found.ids, found.mac)
            move_samsung_token(secrets, settings.tv_name, displaced, names, token)
            displaced = {}
            return
        remember_tv_identity(known, found)
        if token is None or not known.matches(found):
            return
        # The TV just opened with this token, so it is that TV's (one saved before tokens
        # recorded their TV, or a TV set by address only): switching TVs keeps it for this one.
        if not mine:
            keep_token(token)
        keep_samsung_token_names(
            secrets, settings.tv_name, samsung_identity_of(*found.ids, found.mac), token
        )

    remote = SamsungTvDriver(
        host,
        token,
        client_name,
        save_token=keep_token,
        permission_needed=needs_permission,
        request_token=request_token,
        app_ids=tuple(settings.tv_samsung_apps),
        on_identity=learn_identity,
        guard=guard,
        pin=pin,
        monotonic=clock.monotonic,
    )

    def remember_permission(needed: bool) -> None:
        ids = samsung_identity_of(known.hint, known.mac)
        mark_samsung_permission(secrets, settings.tv_name, ids, needed)

    remote.on_permission(remember_permission)

    async def wake_on_lan() -> bool:
        # O MAC vem do arquivo ou é aprendido na primeira conexão; sem ele não há pacote mágico.
        return known.mac is not None and await send_wake_on_lan(known.mac, host)

    manager = TvSessionManager(
        clock,
        remote,
        hibernate_seconds=settings.tv_hibernate_seconds,
        liveness=build_liveness("samsung", host),
        wake_on_lan=wake_on_lan,
        volume_reader=remote.read_volume,
        power_reader=remote.read_power,
        power_off_read_timeout_seconds=settings.tv_power_off_read_timeout_seconds,
        power_off_confirmation_timeout_seconds=settings.tv_power_off_confirmation_timeout_seconds,
        warm_timeout_seconds=settings.tv_session_warm_timeout_seconds,
        disconnect_timeout_seconds=settings.tv_session_disconnect_timeout_seconds,
    )
    timings = KeyTimings(version=agent_version(), driver="samsung")
    # A parada do laço do próprio agente não envelhece a tecla (até o teto da idade inteira).
    loop_progress = LoopProgress()
    keys = tv_key_handler(
        manager,
        timings=timings,
        loop_elapsed=key_elapsed(loop_progress, arrival_progress),
        direct_elapsed=loop_progress.elapsed_since,
    )
    apps = SamsungTvApps(manager, remote, transport, envelopes, drawn_app_ids=SAMSUNG_DRAWN_APP_IDS)
    announcer = AppsAnnouncer(
        apps, lambda: manager.snapshot().connection == "hot", monotonic=clock.monotonic
    )
    manager.subscribe(announcer.on_state)
    permission = TvPermission(remote, manager, transport, envelopes, leases=leases)
    reopening: set[asyncio.Task[None]] = set()

    def reopen_when_granted(needed: bool) -> None:
        if needed:
            return
        task = asyncio.get_running_loop().create_task(manager.permission_granted())
        reopening.add(task)
        task.add_done_callback(reopening.discard)

    remote.on_permission(reopen_when_granted)

    async def stop_reopening() -> None:
        pending = list(reopening)
        for task in pending:
            task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)

    # Só leituras e fechamento pelo REST da TV, nunca o canal do controle: a manutenção não pode
    # causar o aviso "Permitir". O foco real é desconhecido, então ela protege o último app aberto
    # pelo UniOver e o que o estado da sessão apontar, além do que a própria TV diz estar visível.
    maintenance = SamsungMaintenance(
        remote,
        clock,
        lambda: {
            app_id
            for app_id in (apps.last_opened_app_id, manager.snapshot().app)
            if app_id is not None
        },
    )
    maintenance_scheduler = SamsungMaintenanceScheduler(
        maintenance,
        clock,
        transport,
        envelopes,
        idle_seconds=settings.tv_samsung_maintenance_idle_seconds,
    )

    async def configure_maintenance(command: Command) -> CommandResult:
        # Só o valor desta TV importa: a API manda o corpo da limpeza do Android junto, e a Samsung
        # o ignora. Sem o campo (API antiga) a manutenção continua sem fazer nada.
        value = command.body.get("maintenanceEnabled")
        if isinstance(value, bool):
            maintenance_scheduler.configure(value)
        return CommandResult(command.id, ResultStatus.OK)

    setup = TvSetup(
        manager,
        transport,
        envelopes,
        hardware=lambda: remote.hardware,
        handlers={
            "tv.key.v1": keys,
            "tv.key.v2": keys,
            "tv.key.v3": keys,
            "tv.power.off.v1": tv_power_off_handler(manager),
            "tv.permission.request.v1": permission.handler(),
            "tv.wake.v1": tv_wake_handler(manager),
            "tv.app.launch.v1": tv_app_launch_handler(
                manager, packages=apps, links_supported=False
            ),
            "tv.apps.refresh.v1": tv_apps_refresh_handler(apps),
            "tv.text.v1": tv_text_handler(
                manager, reconciler=WholeFieldText(manager), monotonic=clock.monotonic
            ),
            "tv.cleanup.v1": tv_cleanup_skipped_handler(
                transport,
                envelopes,
                "automatic-only",
                "a TV Samsung faz a manutenção sozinha, quando fica parada",
            ),
            "tv.cleanup.config.v1": configure_maintenance,
        },
        capabilities=[
            "tv.remote",
            "tv.kind.samsung",
            POWER_OFF_CAPABILITY,
            PERMISSION_CAPABILITY,
            SAMSUNG_MAINTENANCE_CAPABILITY,
            TEXT_CAPABILITY,
            *key_capabilities(SAMSUNG_OPTIONAL_KEYS),
        ],
        background=[announcer.run, maintenance_scheduler.run, timings.run, loop_progress.run],
        after_hello=[permission.announce, announcer.after_hello],
        # O pedido responde em segundos, mas não pode segurar a recepção enquanto a TV é consultada.
        background_commands={"tv.permission.request.v1"},
        known=known,
        cleanup_scheduler=maintenance_scheduler,
        record_permission_with=remote.record_with,
        closers=[timings.aclose, permission.aclose, remote.aclose, stop_reopening],
    )
    attach_leases(setup, leases)
    return setup


def build_roku_tv(
    settings: Settings,
    clock: Clock,
    transport: Transport,
    envelopes: EnvelopeFactory,
    *,
    arrival_progress: LoopProgress | None = None,
) -> TvSetup:
    """Roku pelo ECP: teclas, texto e apps. Sem pareamento e sem Wake-on-LAN (o Roku fica ligado);
    energia e volume da TV só passam pelo HDMI-CEC, sem leitura: o app mostra o volume como "--"."""
    host = require_tv_host(settings.tv_host)
    known = TvKnown(settings.tv_id_hint, settings.tv_mac)
    remote = RokuDriver(
        host,
        on_identity=lambda identity: remember_tv_identity(known, identity),
        refuse_volume_without_cec=settings.tv_roku_refuse_volume_without_cec,
    )
    manager = TvSessionManager(
        clock,
        remote,
        hibernate_seconds=settings.tv_hibernate_seconds,
        liveness=build_liveness("roku", host),
        warm_timeout_seconds=settings.tv_session_warm_timeout_seconds,
        disconnect_timeout_seconds=settings.tv_session_disconnect_timeout_seconds,
        # Um toque é uma tecla só: a resposta perdida de um `MUTE` que chegou não vira dois toques.
        retry_uncertain_keys=False,
    )
    timings = KeyTimings(version=agent_version(), driver="roku")
    loop_progress = LoopProgress()
    keys = tv_key_handler(
        manager,
        timings=timings,
        loop_elapsed=key_elapsed(loop_progress, arrival_progress),
        direct_elapsed=loop_progress.elapsed_since,
    )
    apps = SamsungTvApps(
        manager,
        remote,
        transport,
        envelopes,
        prefix=ROKU_APP_PREFIX,
        always_prefix=True,
        vendor="o Roku",
    )
    announcer = AppsAnnouncer(
        apps, lambda: manager.snapshot().connection == "hot", monotonic=clock.monotonic
    )
    manager.subscribe(announcer.on_state)
    # Sem `remote_connected`: o ECP não ecoa o campo de texto, então nada confirmaria um texto
    # "pendente" depois que a sessão fecha, e todo texto seguinte falharia.
    text = TextReconciler(manager, monotonic=clock.monotonic, sleep=clock.sleep)
    return TvSetup(
        manager,
        transport,
        envelopes,
        hardware=lambda: remote.hardware,
        handlers={
            "tv.key.v1": keys,
            "tv.key.v2": keys,
            "tv.key.v3": keys,
            "tv.text.v1": tv_text_handler(manager, reconciler=text, monotonic=clock.monotonic),
            "tv.wake.v1": tv_wake_handler(manager),
            "tv.app.launch.v1": tv_app_launch_handler(
                manager, packages=apps, links_supported=False
            ),
            "tv.apps.refresh.v1": tv_apps_refresh_handler(apps),
            "tv.cleanup.v1": unsupported_handler("o Roku não fecha apps em segundo plano"),
        },
        capabilities=["tv.remote", "tv.kind.roku", *key_capabilities(ROKU_OPTIONAL_KEYS)],
        text=text,
        known=known,
        background=[announcer.run, timings.run, loop_progress.run],
        after_hello=[announcer.after_hello],
        closers=[timings.aclose],
    )


def remember_tv_identity(known: TvKnown, identity: TvIdentity) -> None:
    """Grava o `duid` e o MAC da TV no `agent.toml` na primeira vez que ela se identifica.

    Assim reencontrar a TV nunca depende do IP antigo, nem de ter rodado o `tv-find`.
    """
    if not known.learn(identity):
        return
    values: dict[str, ConfigValue] = {}
    if known.hint is not None:
        values["tv_id_hint"] = known.hint
    if known.mac is not None:
        values["tv_mac"] = known.mac
    try:
        update_config(config_path(), values)
    except OSError as exc:
        _log.warning("não consegui gravar a identidade da TV (%s)", type(exc).__name__)
    else:
        _log.info("identidade da TV guardada para reencontrá-la se o endereço mudar")


def compose_focus_closer(
    setup: TvSetup,
    adb: AdbTv,
    clock: Clock,
    keep: Collection[str],
    is_busy: Callable[[], bool],
) -> FocusBackgroundCloser:
    """Fechamento de apps de fundo do Modo Foco; o relatório entra nas limpezas como `focus`."""

    async def report(packages: tuple[str, ...], duration_ms: int) -> None:
        request_id = str(uuid.uuid4())
        try:
            await setup.transport.send(
                setup.envelopes.tv_cleanup_result(
                    request_id,
                    request_id,
                    closed_apps=len(packages),
                    closed_packages=packages,
                    memory_before_mb=None,
                    memory_after_mb=None,
                    freed_mb=None,
                    failed_steps=(),
                    kind="light",
                    trigger="focus",
                    result="completed",
                    duration_ms=duration_ms,
                )
            )
        except TransportError:
            _log.info("não consegui enviar o relatório do Modo Foco")

    return FocusBackgroundCloser(
        adb, clock, lambda: setup.manager.snapshot().app, report, keep, is_busy
    )


def compose_light_settings(  # noqa: PLR0913, PLR0917 - idem `build_adb`
    setup: TvSetup,
    settings: Settings,
    adb: AdbTv,
    clock: Clock,
    keep: Collection[str],
    is_busy: Callable[[], bool],
) -> tuple[FocusBackgroundCloser, TvLightSettings]:
    """Ajustes leves da TV, já ligados ao fechamento de apps de fundo do Modo Foco."""
    manager = setup.manager
    closer = compose_focus_closer(setup, adb, clock, keep, is_busy)
    light_settings = TvLightSettings(
        adb,
        clock,
        manager.set_keep_hot,
        lambda: manager.snapshot().app,
        wake=manager.wake,
        on_focus=closer.on_focus,
        on_focus_end=closer.reset,
        locate_state=lambda: light_state_path(
            installation_base(),
            tv_cert_dir(settings.tv_name),
            settings.tv_name,
            setup.known.macs,
        ),
        tv_mac=lambda: next(iter(setup.known.macs), None),
    )
    return closer, light_settings


def build_adb(  # noqa: PLR0913 - todos são configuração independente
    path: Path | Callable[[], Path | None],
    host: str,
    settings: Settings,
    user_active: Callable[[], bool],
    *,
    monotonic: Callable[[], float] = time.monotonic,
    permission: AdbPermissionSink | None = None,
    leases: PromptLeases | None = None,
) -> AdbTv:
    """O único lugar que monta um `AdbTv`: sempre com a trava (registro da permissão por TV).

    O registro lembra se a TV já deu e provou a permissão a esta chave; enquanto não, e fora do
    uso da TV pelo app, o agente nunca conecta sozinho (cada conexão faria o aviso aparecer).
    """
    return AdbTv(
        path,
        host,
        settings.tv_adb_port,
        authorization=AdbAuthorization(
            tv_cert_dir(settings.tv_name),
            AdbKeys(adb_key_backup_dir()),
            f"{host}:{settings.tv_adb_port}",
        ),
        mac_resolver=lambda: resolve_tv_mac(host, settings.tv_adb_port),
        user_active=user_active,
        timeout=settings.adb_timeout_seconds,
        kill_server=settings.adb_kill_server,
        kill_server_cooldown=settings.adb_kill_server_cooldown_seconds,
        pull_timeout=settings.adb_pull_timeout_seconds,
        monotonic=monotonic,
        permission=permission,
        leases=leases,
    )


def compose_adb(  # noqa: PLR0915 - uma linha por passo da composição
    setup: TvSetup, settings: Settings, host: str, clock: Clock
) -> AdbTv | None:
    """Liga o canal ADB: lista de apps, abertura por pacote e digitação pelo `input text`.

    Sem o `adb` neste PC nada é registrado e a TV segue só com o controle remoto. O canal entra na
    sessão como opcional (abre e hiberna junto, mas a falta dele não derruba as teclas) e os
    handlers dele são os únicos que o usam. Devolve o adaptador (ou `None`, sem `adb`) para o vigia.
    """
    # Valida a lista do dono antes de qualquer coisa: lista errada para o agente com o motivo.
    keep = require_cleanup_keep(settings)
    watch = adb_watch(
        settings.adb_path, installation_base(), download=settings.android_tools_download
    )
    found = watch.refresh()
    if found is None and not watch.can_provision:
        _log.warning(
            "adb não encontrado (UNIOVER_ADB_PATH, PATH ou Android SDK): "
            "lista de apps e abertura por pacote ficam desligadas"
        )
        return None
    if found is None:
        # O canal é montado já: o `adb` é procurado a cada comando e a capacidade só é declarada
        # quando ele aparece (baixado agora, pelo instalador ou pela pessoa), sem reiniciar.
        _log.warning("adb não encontrado: %s", watch.status_line())
        setup.background.append(watch.run)
    path: Path | Callable[[], Path | None] = found if found is not None else watch.path
    # Quando alguém está diante da tela da TV no app: a única hora em que um caminho automático
    # pode abrir uma conexão ADB nova (ver `AdbTv._may_connect`). O sinal é só `tv.presence.v1`: o
    # tipo de um comando não prova ninguém (o atalho do iPhone e o desligamento agendado mandam
    # teclas sem pessoa na tela).
    if setup.activity is None:
        setup.activity = UserActivity(clock.monotonic)
    setup.handlers[PRESENCE_TYPE] = tv_presence_handler(
        setup.activity,
        on_refused=lambda age: (
            setup.on_presence_refused(age) if setup.on_presence_refused is not None else None
        ),
    )
    setup.silent_commands.add(PRESENCE_TYPE)
    # O estado da permissão do ADB (granted, missing, pending) vai ao app dentro do `tv.state.v1`.
    setup.adb_permission = AdbPermissionTracker()
    adb = build_adb(
        path,
        host,
        settings,
        setup.activity.recent,
        monotonic=clock.monotonic,
        permission=setup.adb_permission,
        leases=setup.leases,
    )
    manager = setup.manager
    # O ADB abre nas funções avançadas. Sua espera não pode atrasar o controle remoto.
    manager.add_channel(adb, connect_on_warm=False)
    setup.closers.append(adb.aclose)

    focus_closer, light_settings = compose_light_settings(
        setup, settings, adb, clock, keep, lambda: cleanup.running
    )
    icons = compose_icons(setup, settings, adb, clock, lambda: light_settings.focus_active)
    if icons is not None:
        light_settings.on_release(icons.resume)
    apps = TvApps(manager, adb, setup.transport, setup.envelopes, icons)
    announcer = AppsAnnouncer(
        apps,
        lambda: manager.snapshot().connection == "hot",
        monotonic=clock.monotonic,
        is_paused=lambda: light_settings.focus_active,
    )
    # O handler de `tv.text.v1` continua sendo um só: ele recebe o ADB, não é substituído.
    if setup.text is not None:
        setup.text.use_adb(adb)
    # "Atualizar lista" é o pedido da pessoa que pode abrir o aviso do ADB na TV (uma vez, com a
    # marca "Sempre permitir"); a lista diária, a limpeza e o resto nunca o abrem.
    setup.handlers["tv.apps.refresh.v1"] = user_initiated(tv_apps_refresh_handler(apps))
    setup.handlers["tv.app.launch.v1"] = tv_app_launch_handler(manager, packages=apps)
    # Rede e Configurações da TV: lista fechada de duas telas, só quando a pessoa toca no botão.
    setup.handlers["tv.settings.open.v1"] = tv_settings_open_handler(TvSettings(manager, adb))
    # A saída do bloqueio "outro aparelho no endereço": só quando a pessoa confirma que é a mesma
    # TV. Um pareamento novo (também pedido por ela) apaga o registro do ADB, e o pedido recomeça.
    setup.handlers["tv.adb.rebind.v1"] = tv_adb_rebind_handler(adb)
    setup.on_paired.append(adb.forget_registration)
    # A limpeza só mexe no ADB (nunca na sessão do controle remoto) e leva vários segundos: roda
    # fora do laço de mensagens, e as teclas seguem enquanto ela trabalha.
    cleanup = TvCleanup(adb, clock, keep=keep, allow_app_closing=False)
    # Os ajustes de ligar pela rede: lidos uma vez por dia, junto da avaliação da limpeza leve.
    wake_check = WakeSettingsCheck(adb)
    setup.wake_check = wake_check
    manager.on_session_opened(wake_check.tv_answered)
    manager.on_wake_failed(wake_check.wake_failed)

    async def read_wake_settings() -> bool:
        # Só com a permissão do ADB já dada: a leitura nunca é o que faz a TV pedir permissão, nem
        # muda o que o app mostra sobre ela.
        permission = setup.adb_permission
        if permission is None or permission.state != "granted":
            return False
        return await wake_check.check()

    scheduler = TvCleanupScheduler(
        cleanup,
        adb,
        clock,
        setup.transport,
        setup.envelopes,
        lambda: setup.manager.snapshot().app,
        lambda: light_settings.focus_active,
        CleanupDayFile(tv_cert_dir(settings.tv_name)),
        wake_check=read_wake_settings,
        adb_connected=lambda: adb.connected,
    )

    async def configure_cleanup(command: Command) -> CommandResult:
        body = command.body
        scheduler.configure(
            bool(body["lightEnabled"]),
            bool(body["deepEnabled"]),
            int(body["deepThresholdMb"]),
            bool(body.get("closeBackgroundApps", False)),
        )
        # Só o `true` explícito e com o Modo Foco ligado nesta TV libera o fechamento.
        focus_closer.configure(
            bool(body.get("focusEnabled", False)) and body.get("focusClosesBackground") is True
        )
        await light_settings.configure(
            bool(body.get("focusEnabled", False)),
            bool(body.get("shortAnimationsEnabled", False)),
            [item for item in body.get("restrictedPackages", []) if isinstance(item, str)],
            body.get("focusPackages"),
        )
        return CommandResult(command.id, ResultStatus.OK)

    setup.handlers["tv.cleanup.v1"] = tv_cleanup_handler(cleanup, setup.transport, setup.envelopes)
    setup.handlers["tv.cleanup.config.v1"] = configure_cleanup
    setup.background_commands.add("tv.cleanup.v1")
    setup.background.append(scheduler.run)
    setup.background.append(light_settings.run)
    setup.cleanup_scheduler = scheduler
    setup.light_settings = light_settings
    light_settings.on_release(announcer.resume)
    light_settings.on_release(scheduler.resume)
    manager.on_session_opened(scheduler.note_session_opened)
    manager.subscribe(announcer.on_state)
    setup.after_hello.append(announcer.after_hello)
    setup.background.append(announcer.run)

    def declare_adb_capabilities() -> None:
        if "tv.adb" in setup.capabilities:
            return
        setup.capabilities.append("tv.adb")
        setup.capabilities.append(PRESENCE_CAPABILITY)
        setup.capabilities.append(SETTINGS_OPEN_CAPABILITY)
        setup.capabilities.append(ADB_REBIND_CAPABILITY)
        # A limpeza automática depende do mesmo ADB (que responde agora ou quando a TV ligar).
        setup.capabilities.append("tv.cleanup.automatic.v1")
        # Os campos novos de `tv.cleanup.config.v1` só vão a quem declara esta capacidade: o schema
        # antigo recusa campo desconhecido e perderia a mensagem inteira.
        setup.capabilities.extend(
            ("tv.light-settings.v1", "tv.focus-closes-background.v1", "tv.focus-catalog.v1")
        )
        for hook in setup.adb_declared:
            hook()

    async def declare_when_usable() -> None:
        if watch.path() is None:
            # Sem `adb` ainda: a capacidade entra quando ele aparecer (vai no `hello` periódico).
            watch.on_found(lambda _path: declare_adb_capabilities())
            return
        # `tv.adb` vai ao `hello` sempre que há `adb` neste PC, mesmo sem a permissão da TV: o app
        # só mostra "Atualizar lista" (o único toque que pede a permissão) a quem tem a
        # capacidade, e sem ela o dono nunca teria como dar o primeiro aceite. Nada fica exposto:
        # toda rota automática por trás dela passa pela trava e só lê o estado. A partida apenas
        # confere: com a permissão provada conecta; sem ela, nunca abre o aviso sozinha.
        try:
            await adb.connect()
        except AdbUnauthorized:
            reason = setup.adb_permission.reason if setup.adb_permission is not None else ""
            _log.warning(
                "o agente não usa o ADB da TV sem a pessoa pedir (motivo: %s): toque em Atualizar "
                "lista no app e aceite o aviso na TV, marcando Sempre permitir neste computador. "
                "Nenhum aviso é aberto sozinho; a lista de apps fica desligada até lá",
                reason or "desconhecido",
            )
        except Exception as exc:
            _log.info("ADB sem resposta agora (%s); será usado quando a TV responder", exc)
        declare_adb_capabilities()

    setup.prepare.append(declare_when_usable)
    compose_livre(setup, settings, adb, host, clock)
    return adb


def compose_livre(setup: TvSetup, settings: Settings, adb: AdbTv, host: str, clock: Clock) -> None:
    """Liga o TV Livre: só reage a comandos do dono, um passo por vez e sempre reversível.

    A instalação leva vários segundos (baixa o APK e copia para a TV): roda fora do laço de
    mensagens, como a limpeza. O pedaço de foto é rápido e fica no laço.
    """
    if not settings.tv_livre:
        return
    base = installation_base()
    photos = PhotoStaging(clock)
    livre = TvLivre(
        adb,
        ReleaseApkSource(
            settings.tv_livre_apk_url,
            base / "tv-livre-apk",
            # O hash não autentica o APK: a assinatura v2/v3, conferida localmente, sim.
            verifier=ApkSignerVerifier(),
        ),
        LivreStateFile(
            lambda: livre_state_path(base, tv_cert_dir(settings.tv_name), host, setup.known.macs),
            tv_mac=lambda: next(iter(setup.known.macs), None),
        ),
        photos,
        clock,
        remote_guard=setup.manager,
        extended=lambda: setup.api_supports(LIVRE_EXTENDED_CAPABILITY),
        notice=lambda: setup.api_supports(LIVRE_NOTICE_CAPABILITY),
        published=lambda: setup.api_supports(LIVRE_PUBLISHED_VERSION_FEATURE),
    )
    # Ler o estado ao abrir a tela não é pedido de permissão; as ações do TV Livre (instalar,
    # aplicar) são ações da pessoa e podem abrir o aviso do ADB.
    setup.handlers["tv.livre.v1"] = user_initiated(
        tv_livre_handler(livre, setup.transport, setup.envelopes),
        when=lambda command: command.body.get("action") != "status",
    )
    setup.handlers["tv.livre.photo.v1"] = tv_livre_photo_handler(photos)
    setup.background_commands.add("tv.livre.v1")

    def declare() -> None:
        # Sem ADB utilizável não há módulo; o gancho cobre o ADB autorizado só depois da partida.
        if LIVRE_CAPABILITY not in setup.capabilities:
            setup.capabilities.append(LIVRE_CAPABILITY)
            # Só chega ao `hello` depois de a API listá-la (ver `API_LISTED_CAPABILITIES`).
            setup.capabilities.append(LIVRE_EXTENDED_CAPABILITY)
            setup.capabilities.append(SLEEP_NO_INSTALL_CAPABILITY)
            setup.capabilities.append(LIVRE_NOTICE_CAPABILITY)

    async def declare_when_usable() -> None:
        # Depois da declaração do ADB (passo anterior).
        if "tv.adb" in setup.capabilities:
            declare()

    setup.prepare.append(declare_when_usable)
    setup.adb_declared.append(declare)


def compose_watchdog(
    setup: TvSetup, settings: Settings, host: str, clock: Clock, adb: AdbTv | None
) -> None:
    """Liga o vigia que religa o serviço do controle da TV pelo ADB quando as portas fecham.

    Sem o `adb` neste PC não há como religar, e com `tv_watchdog` desligado o dono não o quer:
    nos dois casos nada é registrado. O vigia não tem sondagem própria (ver `core/tv/watchdog.py`).
    """
    if adb is None or not settings.tv_watchdog:
        return

    async def ports_open() -> bool | None:
        for port in REMOTE_SERVICE_PORTS:
            state = await tcp_probe(host, port, wait=REFUSAL_WAIT_SECONDS)
            if state is PortState.SILENT:
                return None
            if state is PortState.REFUSED:
                return False
        return True

    events = WatchdogEvents(setup.transport, setup.envelopes, clock)
    watchdog = TvWatchdog(
        clock,
        setup.manager,
        ports_open,
        adb.restart_remote_service,
        events,
        cooldowns=(
            settings.tv_watchdog_cooldown_first_seconds,
            settings.tv_watchdog_cooldown_second_seconds,
            settings.tv_watchdog_cooldown_third_seconds,
            settings.tv_watchdog_cooldown_max_seconds,
        ),
        adb_cooldown_seconds=settings.tv_watchdog_adb_cooldown_seconds,
        probe_seconds=settings.tv_watchdog_probe_seconds,
        restart_seconds=settings.tv_watchdog_restart_seconds,
        budget_seconds=settings.tv_watchdog_budget_seconds,
    )
    setup.watchdog = watchdog
    setup.background.append(watchdog.run)
    setup.after_hello.append(events.flush)


def compose_icons(
    setup: TvSetup,
    settings: Settings,
    adb: AdbTv,
    clock: Clock,
    is_paused: Callable[[], bool] = lambda: False,
) -> AppIconPublisher | None:
    """Liga os ícones dos apps (extraídos do APK na TV). Sem `aapt2` neste PC, segue sem ícones.

    O publicador roda em tarefa de fundo: a lista sem ícones sai como sempre e os ícones chegam
    depois, um APK por vez, sem passar pela trava dos comandos curtos do ADB.
    """
    watch = aapt2_watch(
        settings.aapt_path, installation_base(), download=settings.android_tools_download
    )
    found = watch.refresh()
    if found is None and not watch.can_provision:
        _log.info("aapt2 não encontrado (UNIOVER_AAPT_PATH ou Android SDK): sem ícones dos apps")
        return None
    scratch = TempApkScratch()
    scratch.purge()
    cache = FileIconCache(Path(settings.icons_dir) if settings.icons_dir else default_icons_dir())
    aapt: Path | Callable[[], Path | None] = found if found is not None else watch.path
    resolver = IconResolver(adb, Aapt2Inspector(aapt), cache, scratch)
    manager = setup.manager

    def paused() -> bool:
        # Sem `aapt2` (ainda baixando) os ícones esperam como no modo foco: nenhum APK é copiado
        # da TV à toa; quando ele aparece, `resume` retoma o que ficou pela metade.
        return is_paused() or (found is None and watch.path() is None)

    publisher = AppIconPublisher(
        resolver,
        adb,
        setup.transport,
        setup.envelopes,
        lambda: manager.snapshot().connection == "hot",
        clock.sleep,
        monotonic=clock.monotonic,
        is_paused=paused,
    )
    manager.subscribe(publisher.on_state)
    setup.background.append(publisher.run)
    if found is None:
        _log.info("aapt2 não encontrado: %s", watch.status_line())
        watch.on_found(lambda _path: publisher.resume())
        setup.background.append(watch.run)
    return publisher


async def _ask_tv_code() -> str:
    print("\nA TV deve estar mostrando um código de 6 caracteres na tela.")
    return await asyncio.to_thread(input, "Digite o código da TV: ")


async def tv_pair(  # noqa: PLR0911, PLR0913, PLR0917 - espelha a linha de comando e os testes
    settings: Settings,
    host: str | None,
    name: str | None,
    kind: str | None = None,
    secrets: SecretStore | None = None,
    ask_code: Callable[[], Awaitable[str]] = _ask_tv_code,
    *,
    if_needed: bool = False,
    identify: Callable[[TvKindName, str], Awaitable[TvIdentity | None]] | None = None,
    code_on_phone: bool = False,
) -> int:
    """Pareia a TV escolhida e guarda a credencial no lugar adequado ao driver.

    Com `if_needed`, uma TV que já tem credencial guardada não é pareada de novo (o instalador
    roda de novo para atualizar sem pedir outro aceite na TV). Com `code_on_phone`, uma Android
    TV sem pareamento nem é contatada: o código que ela mostra é digitado no app do celular,
    depois que o agente já está rodando, e não numa janela no PC.
    """
    tv_host = require_tv_host(host or settings.tv_host)
    tv_kind = kind or settings.tv_kind
    tv_name = name or settings.tv_name
    configured = tv_host == settings.tv_host and tv_kind == settings.tv_kind
    if tv_kind == "roku":
        return await _check_roku(settings, tv_host, configured, identify)
    if tv_kind == "samsung":
        if secrets is None:
            print("Não consegui abrir o Cofre de Credenciais para a TV Samsung.", file=sys.stderr)
            return EXIT_FAILURE
        # O mesmo nome de sempre: a TV liga a permissão a ele.
        resolve_samsung_client_name(secrets, tv_name, settings.tv_client_name)
        identity = samsung_identity(settings) if configured else ()
        if configured:
            _, mine = select_samsung_token(secrets, tv_name, identity)
            # Without the record the first start is still to come, and it names this very TV.
            starting = secrets.get(SAMSUNG_FIRST_START_KEY) is None
            mine = mine and (starting or samsung_token_usable(settings, secrets, tv_name, tv_host))
        else:
            # Another TV: the configured TV's token is never sent to it, and stays with that TV.
            set_aside_samsung_token(secrets, tv_name, samsung_identity(settings))
            mine = False
        # With the mark, the TV stopped knowing the token: "already paired" would be false.
        if mine and secrets.get(samsung_permission_key(tv_name)) is None:
            print("A TV Samsung já está pareada.")
            return EXIT_OK
        # O instalador nunca pede nada na TV Samsung: o aviso "Permitir" só aparece com o celular
        # na tela de espera do app, que é quem manda aceitar na TV. Daqui só sai a leitura passiva
        # de quem ela é (REST), que não mostra nada.
        if configured:
            mark_samsung_permission(secrets, tv_name, identity, needed=True)
            await _remember_paired_identity(settings, tv_kind, tv_host, configured, identify)
        print(
            "A TV Samsung será pareada pelo celular: abra a TV no UniOver, toque em Pedir Agora "
            "e aceite o aviso na tela da TV."
        )
        if not configured:
            print(
                f"Agora defina UNIOVER_TV_KIND=samsung e UNIOVER_TV_HOST={tv_host} "
                "(ou no agent.toml)."
            )
        return EXIT_TV_PERMISSION_ON_PHONE if code_on_phone else EXIT_OK
    cert_dir = tv_cert_dir(tv_name)
    if if_needed and is_paired(cert_dir):
        print("A TV já está pareada.")
        return EXIT_OK
    if code_on_phone:
        print("A TV será pareada pelo celular: o app pede o código que aparecer na TV.")
        return EXIT_TV_CODE_ON_PHONE
    print(f"Pareando com a TV em {tv_host}. Deixe a TV ligada e a tela de pareamento aberta.")
    try:
        await pair_tv(
            tv_host, settings.tv_client_name, cert_dir, ask_code, guard=PromptGuard.at_terminal()
        )
    except TvPairingError as exc:
        print(f"Falha no pareamento da TV: {exc}", file=sys.stderr)
        return EXIT_FAILURE
    print(f"TV pareada. Certificado guardado em {cert_dir} (acesso só do seu usuário).")
    await _remember_paired_identity(settings, tv_kind, tv_host, configured, identify)
    if not configured:
        print(f"Agora defina UNIOVER_TV_HOST={tv_host} (ou tv_host no agent.toml) e rode `run`.")
    return EXIT_OK


async def _check_roku(
    settings: Settings,
    host: str,
    configured: bool,
    identify: Callable[[TvKindName, str], Awaitable[TvIdentity | None]] | None,
) -> int:
    """O Roku não pareia: basta o ECP responder e aceitar comandos da rede."""
    info = await fetch_roku_info(host)
    if info is None or roku_blocked(info):
        print(ROKU_BLOCKED_MESSAGE if info else f"O Roku em {host} não respondeu.", file=sys.stderr)
        return EXIT_FAILURE
    print("Roku pronto: ele não pede pareamento.")
    await _remember_paired_identity(settings, "roku", host, configured, identify)
    return EXIT_OK


async def _remember_paired_identity(
    settings: Settings,
    kind: str,
    host: str,
    configured: bool,
    identify: Callable[[TvKindName, str], Awaitable[TvIdentity | None]] | None,
) -> None:
    """Depois de parear, grava o `duid` e o MAC da TV (a TV está ligada e acabou de responder).

    Só quando é a TV já configurada: parear outra por `--host` não mexe no arquivo."""
    if identify is None or not configured or kind not in {"android", "samsung", "roku"}:
        return
    identity = await identify(kind, host)  # type: ignore[arg-type]
    if identity is None:
        return
    known = TvKnown(settings.tv_id_hint, settings.tv_mac)
    remember_tv_identity(known, identity)


async def _ask_line(prompt: str) -> str:
    try:
        return await asyncio.to_thread(input, prompt)
    except EOFError:
        return ""


def _known_among(tvs: Sequence[DiscoveredTv], known: Sequence[TvRecord]) -> DiscoveredTv | None:
    """The first found TV this PC drove before, in `known` order (the current TV comes first)."""
    for record in known:
        ids = tv_ids(record)
        match = next((tv for tv in tvs if ids & {normalize_id(i) for i in tv.ids}), None)
        if match is not None:
            return match
    return None


def _describe(tv: DiscoveredTv) -> str:
    label = {"samsung": "Samsung", "roku": "Roku"}.get(tv.kind, "Android TV")
    return f"{label} {tv.name} em {tv.host}" if tv.name else f"{label} em {tv.host}"


async def tv_volume(settings: Settings) -> int:
    """`tv-volume`: roda os caminhos de leitura do volume da TV configurada e conta o resultado."""
    host = require_tv_host(settings.tv_host)
    if settings.tv_kind == "samsung":
        return await check_volume("samsung", samsung=SamsungVolume(host))
    if settings.tv_kind == "roku":
        return await check_volume("roku")
    path = locate_adb(settings.adb_path)
    # Sem concessão (`leases` ausente) o ADB nunca abre o aviso: só usa a permissão já provada.
    adb = None if path is None else build_adb(path, host, settings, lambda: True)
    return await check_volume("android", adb=adb)


async def tv_find(
    kind: TvKindName | None = None,
    *,
    find: Callable[[TvKindName | None], Awaitable[list[DiscoveredTv]]] | None = None,
    ask: Callable[[str], Awaitable[str]] = _ask_line,
    interactive: bool | None = None,
) -> int:
    """Procura a TV na rede local e grava tipo, endereço e identificador no `agent.toml`.

    Uma TV achada é usada direto; havendo várias, pergunta qual. Sem terminal interativo, fica com
    uma TV que este PC já controlou; sem nenhuma conhecida, falha com a explicação.
    """
    print("Procurando a TV na rede (leva alguns segundos)...")
    tvs = await (find or find_tvs)(kind)
    if not tvs:
        print(
            "Não encontrei nenhuma TV. Confira se ela está ligada e no mesmo Wi-Fi deste PC.",
            file=sys.stderr,
        )
        return EXIT_FAILURE
    config = config_path()
    previous = current_tv(config)
    chosen = tvs[0]
    if len(tvs) > 1:
        if interactive is None:
            interactive = sys.stdin.isatty()
        # Without a terminal, a TV this PC drove before is the answer nobody is there to give.
        mine = None if interactive else _known_among(tvs, [previous, *load_known_tvs(config)])
        if mine is not None:
            chosen = mine
        elif not interactive:
            print(
                "Há mais de uma TV na rede; rode `uniover-agent tv-find` num terminal para "
                "escolher, ou informe o tipo com --kind.",
                file=sys.stderr,
            )
            return EXIT_FAILURE
        else:
            print("Encontrei mais de uma TV:")
            for number, tv in enumerate(tvs, start=1):
                print(f"  {number}) {_describe(tv)}")
            answer = (await ask(f"Qual é a sua? (1-{len(tvs)}): ")).strip()
            if not answer.isdigit() or not 1 <= int(answer) <= len(tvs):
                print("Escolha inválida.", file=sys.stderr)
                return EXIT_FAILURE
            chosen = tvs[int(answer) - 1]
    point_at(config, chosen)
    print(f"TV encontrada: {_describe(chosen)}.")
    if chosen.id_hint is None:
        print(
            "Aviso: esta TV não informa um identificador; se o endereço dela mudar, "
            "rode `uniover-agent tv-find` de novo."
        )
    return EXIT_OK
