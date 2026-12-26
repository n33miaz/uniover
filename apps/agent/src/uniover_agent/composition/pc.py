"""Montagem do controle do PC (mouse, teclado, mídia)."""

import asyncio
import contextlib
import logging
import sys
import time
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field, replace
from functools import partial
from pathlib import Path
from typing import Any

from uniover_agent.adapters import pc_approval_prompt, windows_scheduling
from uniover_agent.adapters.installation import installation_base
from uniover_agent.adapters.local_config import update_config
from uniover_agent.adapters.loop_lag import LagRecorder
from uniover_agent.adapters.pc_audio import WindowsPcAudio
from uniover_agent.adapters.pc_clipboard import WindowsPcClipboard
from uniover_agent.adapters.pc_device_store import JsonDeviceStore
from uniover_agent.adapters.pc_dialog import Dialog, show_dialog, uses_portuguese
from uniover_agent.adapters.pc_direct_aiortc import aiortc_installed, build_peer
from uniover_agent.adapters.pc_files_changes import open_manager
from uniover_agent.adapters.pc_files_store import MANAGER_IDS, Limits
from uniover_agent.adapters.pc_files_worker import (
    FilesProcess,
    open_own_inbox,
    own_folders,
    runs_privileged,
)
from uniover_agent.adapters.pc_hotspot_windows import WindowsHotspotProbe
from uniover_agent.adapters.pc_input_thread import (
    ExceptionHandler,
    PcInputThread,
)
from uniover_agent.adapters.pc_media_session import WindowsPcMediaSession
from uniover_agent.adapters.pc_power_notice import WindowsPowerNotice
from uniover_agent.adapters.pc_screen_presence import keep_screen_stop
from uniover_agent.adapters.pc_screen_process import ScreenProcess
from uniover_agent.adapters.pc_windows import (
    WindowsPcForeground,
    WindowsPcInput,
    WindowsPcLauncher,
    WindowsPcLid,
    WindowsPcPower,
    read_mouse_settings,
)
from uniover_agent.adapters.secure_desktop_client import UnlockSupport
from uniover_agent.adapters.system_clock import SystemClock
from uniover_agent.composition.pc_input_isolation import (
    InputIsolation,
    build_input_isolation,
    hop_to_main,
)
from uniover_agent.composition.system import EXIT_FAILURE, EXIT_OK
from uniover_agent.config import Settings, config_path, require_pc_direct_extra_ranges
from uniover_agent.core import (
    PC_CLICK_V2_CAPABILITY,
    PC_CLIPBOARD_CAPABILITY,
    PC_CONTROL_CAPABILITY,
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
    ClickPacer,
    ClockOffset,
    Command,
    DirectSettings,
    EnvelopeFactory,
    EnvelopeGate,
    HandleCommand,
    Handler,
    PcApp,
    PcDirectService,
    PcUseTracker,
    PcVolumeAnnouncer,
    TvDirectBridge,
    parse_favorites,
    pc_apps_announcer,
    pc_clipboard_query_handler,
    pc_clipboard_set_handler,
    pc_handlers,
    pc_media_query_handler,
    pc_rtc_handlers,
    volume_after_hello,
)
from uniover_agent.core.pc.absolute import (
    ABS_POINTER_TYPE,
    PC_ABS_CAPABILITY,
    PcPointerAbsolute,
)
from uniover_agent.core.pc.devices import DeviceApprovals
from uniover_agent.core.pc.direct import (
    PC_SCREEN_CAPABILITY,
    RECONCILE_CAPABILITY,
    RTC_SILENT_TYPES,
)
from uniover_agent.core.pc.direct_types import ReconcileClaim, TvCounts
from uniover_agent.core.pc.files.changes import Manager
from uniover_agent.core.pc.files.messages import PC_FILES_CAPABILITY, FilesEnvelopes
from uniover_agent.core.pc.files.paths import FileRefusedError
from uniover_agent.core.pc.files.service import FilesSettings, PcFilesService
from uniover_agent.core.pc.files.transfer import INBOX, FileStore
from uniover_agent.core.pc.focus import PC_TARGET_CAPABILITY
from uniover_agent.core.pc.freshness import MAX_POINTER_AGE_SECONDS
from uniover_agent.core.pc.handlers import (
    PC_DEVICE_CAPABILITY,
    PC_OP_CAPABILITY,
    PC_POWER_SCHEDULE_CAPABILITY,
    PC_SILENT_TYPES,
)
from uniover_agent.core.pc.lane import PcLane, PointerSpread
from uniover_agent.core.pc.lid import (
    PC_LID_CAPABILITY,
    PC_LID_TYPE,
    LidEnvelopes,
    LidPresence,
    PcLid,
    pc_lid_handler,
)
from uniover_agent.core.pc.power_outcomes import (
    OUTCOME_LOST,
    PC_POWER_OUTCOME_ACK_FEATURE,
    PendingOutcomes,
    PowerOutcomes,
    outcomes_after_hello,
)
from uniover_agent.core.pc.tv_bridge import Deliver
from uniover_agent.core.pc.unlock_exchange import (
    PC_UNLOCK_CAPABILITY,
    UnlockExchange,
    UnlockSource,
)
from uniover_agent.core.tv.arrival import ArrivalOrder
from uniover_agent.ports import (
    Clock,
    DirectPeerFactory,
    PcAudio,
    PcForeground,
    PcInput,
    PcLauncher,
    PcPower,
    Sender,
    Transport,
    TransportError,
)
from uniover_agent.ports.pc import PcUnsupported, PowerCountdownMarker
from uniover_agent.ports.pc_devices import ApprovalScope
from uniover_agent.ports.pc_hotspot import HotspotProbe
from uniover_agent.ports.pc_media import PcClipboard, PcMediaSession

_log = logging.getLogger("uniover_agent")


# Os avisos de aparelho enviados sem espera, vivos até terminarem (ver `_announce_device`).
_DETACHED: set[asyncio.Future[None]] = set()


@dataclass(slots=True)
class PcSetup:
    """O controle do PC, quando ligado: os comandos `pc.*`, a capacidade e o aviso dos favoritos."""

    handlers: dict[str, Handler]
    capabilities: list[str]
    after_hello: list[Callable[[], Awaitable[None]]]
    apps: list[PcApp]
    # Solta os botões do mouse e as teclas que o PC ficou segurando (conexão caída, agente
    # encerrando).
    release_all: Callable[[], None]
    # Referência de idade dos comandos: `ProcessMessage` a alimenta só com o `ts` dos batimentos da
    # API, e os comandos medem a idade por ela.
    clock: ClockOffset
    # Quando o controle foi usado pela última vez (a atualização do agente espera por ele).
    use: PcUseTracker
    # O último clique, para o intervalo do duplo clique; a faixa o liga (uma soltura nunca espera).
    pacer: ClickPacer
    # A faixa do PC: a fila única dos comandos `pc.*`, ligada ao pacer e ao canal direto. Roda no
    # laço de `host` (ou no do agente, sem ele).
    lane: PcLane
    # O aviso do volume de agora (`pc.volume.state.v1`): quem monta o agente liga `enabled` ao que a
    # API listou em `features`; até lá nada é enviado.
    volume: PcVolumeAnnouncer | None = None
    # O canal direto (WebRTC), quando este PC o oferece; `None` sem a biblioteca ou desligado.
    direct: PcDirectService | None = None
    # O laço próprio da entrada do PC (thread dedicada); `None`: tudo roda no laço do agente.
    host: PcInputThread | None = None
    # Conjunto de trabalho mínimo pedido ao Windows (MB; 0 não pede) e quem pede: trocáveis nos
    # testes, que nunca devem mexer na memória do processo de teste.
    working_set_min_mb: int = 0
    protect_memory: Callable[[int], bool] | None = None
    # A aprovação de aparelho novo (a pergunta ao dono no PC); `None` sem ela.
    approvals: DeviceApprovals | None = None
    # Como o aviso do estado do aparelho sai (montado em `build_pc`): envelope, envio sem espera
    # (entre laços) ou o envio comum (no mesmo laço).
    _device_envelope: Callable[[str, str], dict[str, Any]] = lambda device_id, state: {}
    _device_fire: Callable[[dict[str, Any]], None] | None = None
    _device_send: Callable[[dict[str, Any]], Awaitable[None]] = lambda envelope: asyncio.sleep(0)
    # Leva uma chamada do laço da entrada ao laço do agente (`None` sem a thread: é o mesmo laço).
    _main_call: Callable[..., None] | None = None
    # Solta os modificadores e botões que a execução anterior do agente deixou apertados (a que esta
    # substitui numa passagem sem queda); roda no laço da entrada, por `on_lane`.
    release_orphans: Callable[[], None] | None = None
    # As capacidades que dependem do que este PC tem (a hibernação ligada, a tampa): cada uma só vai
    # ao `hello` se a sua pergunta responde sim (ver `present`).
    conditions: dict[str, Callable[[], bool]] = field(default_factory=dict)
    # Os ajustes do mouse do Windows (só lidos), para o `hello` (`pcMouse`); `None` sem leitor.
    mouse_settings: Callable[[], dict[str, Any] | None] | None = None
    # A contagem de energia que não terminou no pedido (`pc.power.outcome.v1`): quem monta o agente
    # liga o envio ao que a API listou em `features`.
    power_outcomes: PowerOutcomes | None = None
    # Se este PC declara a liberação da tela de bloqueio: quem monta o agente liga `on_change` ao
    # reenvio do `hello`.
    unlock: UnlockSupport | None = None
    # A troca de arquivos com o celular; `None` se está desligada ou não há canal direto.
    files: PcFilesSetup | None = None
    # Retoma o desligamento agendado e avisa a contagem perdida do agente anterior. `None` quando
    # isso já foi feito na montagem; na passagem sem queda, a execução o chama ao virar a dona.
    resume_power: Callable[[], None] | None = None

    def bind_files_api(self, lists: Callable[[], bool]) -> None:
        """Liga a capacidade dos arquivos ao que a API lista em `features`. Sem esta ligação ela
        nunca é declarada: uma API anterior recusaria o `hello` inteiro."""
        if self.files is not None:
            self.files.ready.api_lists = lists

    def present(self, capability: str) -> bool:
        """Este PC tem o que a capacidade pede? Quem monta o `hello` só pergunta depois de a API
        listá-la: a pergunta ao sistema não acontece à toa."""
        condition = self.conditions.get(capability)
        return condition is None or condition()

    def start(self) -> None:
        """Sobe o laço da entrada (se há) e pede a proteção da memória. Chamado uma vez, já no laço
        principal e antes de a primeira mensagem chegar."""
        if self.host is None:
            return
        self.host.start()
        if self.working_set_min_mb > 0:
            protect = self.protect_memory or windows_scheduling.protect_working_set
            if protect(self.working_set_min_mb):
                _log.info(
                    "conjunto de trabalho mínimo do agente protegido (%d MB)",
                    self.working_set_min_mb,
                )
            else:
                _log.info("seguindo sem a proteção do conjunto de trabalho do agente")
        # A prioridade sai numa variável: o teste de privacidade dos registros recusa qualquer
        # chamada de log que cite um atributo chamado `host` (endereço de aparelho).
        priority = "acima do normal" if self.host.prioritized else "normal"
        _log.info("entrada do PC em laço próprio (prioridade %s)", priority)

    def bind_device_api(
        self,
        *,
        answered: Callable[[], bool],
        supports: Callable[[], bool],
        refresh: Callable[[], None] | None = None,
    ) -> None:
        """Liga a aprovação de aparelho ao que se sabe da API (que o agente conhece depois):
        `answered` (ela já disse o que aceita) e `supports` (lista `pc.device.v1`). O aviso do
        estado do aparelho sai pelo laço que sabe falar com a API, sem prender o da entrada."""
        approvals = self.approvals
        if approvals is None:
            return
        # O pedido de nova consulta nasce no laço da entrada e a consulta roda no laço do agente.
        hop = self._main_call
        approvals.bind_api(
            answered=answered,
            supports=supports,
            announce=self._announce_device,
            refresh=(lambda: hop(refresh)) if refresh is not None and hop is not None else refresh,
        )

    def _announce_device(self, device_id: str, state: str) -> None:
        envelope = self._device_envelope(device_id, state)
        if self._device_fire is not None:
            self._device_fire(envelope)
        else:
            # Aviso sem espera, mas com referência forte: o asyncio só guarda uma fraca, e o
            # coletor destruiria a tarefa pendente ("Task was destroyed but it is pending!").
            task = asyncio.ensure_future(self._device_send(envelope))
            _DETACHED.add(task)
            task.add_done_callback(_DETACHED.discard)

    def bind_tv_direct(
        self,
        deliver: Deliver,
        *,
        to_tv: Callable[..., None] | None = None,
        order: ArrivalOrder | None = None,
    ) -> bool:
        """Liga as teclas e o texto da TV ao canal direto: `deliver` é o ponto de entrada do laço
        onde a sessão da TV vive (`ProcessMessage.submit_direct_tv` no laço principal, ou
        `TvLane.submit_direct` na faixa da TV). `to_tv` leva até esse laço; sem ele, vale o laço
        principal. `order` põe cada tecla atrás das que chegaram antes pela nuvem. Falso sem canal
        direto neste agente."""
        direct = self.direct
        if direct is None:
            return False
        host, hop = self.host, to_tv or self._main_call

        def to_main(callback: Callable[..., None], *args: Any) -> None:
            if hop is None:
                callback(*args)
            else:
                hop(callback, *args)

        def to_lane(callback: Callable[[], None]) -> None:
            if host is None:
                callback()
            else:
                host.post(callback)

        ordered = to_main if order is None else order.behind(to_main)
        direct.bind_tv(TvDirectBridge(deliver, to_main=ordered, to_lane=to_lane).submit)
        return True

    def on_lane(self, callback: Callable[[], None]) -> None:
        """Roda `callback` no laço da faixa do PC (na ordem das chamadas): agora, sem a thread."""
        if self.host is None:
            callback()
        else:
            self.host.post(callback)

    async def close_direct(self) -> None:
        """Fecha o canal direto e as perguntas ao dono no laço deles (o agente está encerrando)."""
        closings = [] if self.approvals is None else [self.approvals.aclose]
        if self.files is not None:
            closings.append(self.files.approvals.aclose)
            if self.files.manager_approvals is not None:
                closings.append(self.files.manager_approvals.aclose)
            closings.append(self.files.service.aclose)
        for close in closings:
            if self.host is None:
                await close()
            else:
                with contextlib.suppress(TimeoutError, RuntimeError):
                    await self.host.call(close, wait_seconds=5.0)
        if self.direct is None:
            return
        if self.host is None:
            await self.direct.aclose()
            return
        try:
            await self.host.call(self.direct.aclose, wait_seconds=10.0)
        except TimeoutError, RuntimeError:
            _log.warning("o canal direto não fechou a tempo")

    async def stop_input(self) -> None:
        """Para a thread da entrada (depois de fechar o canal e a faixa)."""
        if self.host is not None:
            await asyncio.to_thread(self.host.stop)


class FilesApprovalPrompt:
    """A pergunta ao dono, na mesma janela das outras permissões, com o texto dos arquivos ou, com
    `manager`, o do gerenciador."""

    def __init__(self, *, manager: bool = False) -> None:
        self._manager = manager
        self._asked = ("", "")
        self._prompt = pc_approval_prompt.WindowsApprovalPrompt(message_box=self._show)

    async def ask(
        self, name: str, scope: ApprovalScope = ApprovalScope.CONTROL, code: str = ""
    ) -> bool | None:
        if sys.platform != "win32":
            return None
        self._asked = (name, code)
        return await self._prompt.ask(name, scope, code)

    async def aclose(self) -> None:
        await self._prompt.aclose()

    def _show(self, _question: str, title: str, _flags: int) -> int:
        return show_dialog(files_dialog(*self._asked, manager=self._manager), title)


def files_dialog(name: str, code: str, *, manager: bool = False) -> Dialog:
    """O aparelho, a sessão, o usuário e os botões são os das outras permissões."""
    deadline = time.monotonic() + pc_approval_prompt.ASK_TIMEOUT_SECONDS
    dialog = pc_approval_prompt.approval_dialog(name, ApprovalScope.CONTROL, deadline, code)
    details = dialog.text.partition("\n\n")[0]
    pt = uses_portuguese()
    if pt and manager:
        heading = f"Permitir que {name} organize os arquivos deste PC?"
        permission = (
            "Ver, abrir, trazer, enviar, renomear, copiar, mover e mandar para a Lixeira os "
            "arquivos da Área de trabalho, Documentos, Downloads, Imagens, Músicas e Vídeos. Nada "
            "é apagado de vez."
        )
    elif manager:
        heading = f"Allow {name} to organize the files on this PC?"
        permission = (
            "View, open, bring, send, rename, copy, move, and send to the Recycle Bin the files in "
            "Desktop, Documents, Downloads, Pictures, Music, and Videos. Nothing is permanently "
            "deleted."
        )
    elif pt:
        heading = f"Permitir que {name} veja e troque arquivos com este PC?"
        permission = (
            "Ver os arquivos da pasta uniover, em Downloads, trazê-los para o celular e enviar "
            "arquivos do celular para ela."
        )
    else:
        heading = f"Allow {name} to see and exchange files with this PC?"
        permission = (
            "See the files in the uniover folder, in Downloads, bring them to the phone, and send "
            "files from the phone to it."
        )
    return replace(dialog, heading=heading, text=f"{details}\n\n{permission}")


class FilesReady:
    """Este PC pode trocar arquivos agora? O `hello` só declara `pc.files.v1` com a API listando a
    capacidade, o agente sem privilégio e a pasta de entrada aberta. O sim fica guardado; o não é
    perguntado de novo no `hello` seguinte."""

    def __init__(self, open_store: Callable[[], FileStore], privileged: Callable[[], bool]) -> None:
        self.api_lists: Callable[[], bool] = lambda: False
        self._open_store = open_store
        self._privileged = privileged
        self._ready = False

    def __call__(self) -> bool:
        if not self.api_lists():
            return False
        if not self._ready:
            self._ready = self._ask()
        return self._ready

    def _ask(self) -> bool:
        reason = "privileged"
        try:
            if not self._privileged():
                self._open_store().clean_parts()
                return True
        except FileRefusedError as refusal:
            reason = refusal.reason
        except OSError as error:
            reason = type(error).__name__
        _log.info("arquivos do PC fora de oferta (%s)", reason)
        return False


@dataclass(frozen=True, slots=True)
class PcFilesSetup:
    service: PcFilesService
    approvals: DeviceApprovals
    ready: FilesReady
    # A segunda permissão, a do gerenciador; `None` com ele desligado.
    manager_approvals: DeviceApprovals | None = None


def _files_approvals(*, manager: bool = False) -> DeviceApprovals:
    """A permissão dos arquivos é outra, num registro próprio, e sempre vem de uma pergunta neste
    PC: a dada na instalação (`pc_device_prompt` desligado) não vale para ela. A do gerenciador é
    ainda outra: a primeira só promete a pasta de entrada."""
    name = "pc-files-manager-devices.json" if manager else "pc-files-devices.json"
    return DeviceApprovals(
        JsonDeviceStore(installation_base() / "runtime" / name),
        FilesApprovalPrompt(manager=manager),
        ask_on_pc=True,
    )


def _open_own_manager(limits: Limits) -> Manager:
    """As raízes do gerenciador, com as pastas do próprio agente fora de alcance."""
    return open_manager(limits, own_folders())


def _attach_files(  # noqa: PLR0913 - dependências da montagem
    *,
    settings: Settings,
    iso: InputIsolation,
    agent_id: str,
    clock_now: Clock,
    direct: PcDirectService | None,
    handlers: dict[str, Handler],
    capabilities: list[str],
    approvals: DeviceApprovals | None,
    manager_approvals: DeviceApprovals | None,
) -> PcFilesSetup | None:
    """Os arquivos entre o celular e o PC: só com o canal direto, que leva os bytes."""
    if direct is None or iso.lane_gate is None or not settings.pc_files:
        return None
    limits = Limits(
        max_bytes=settings.pc_files_max_bytes,
        max_path=settings.pc_files_max_path,
        page=settings.pc_files_page_items,
        keep_free=settings.pc_files_keep_free_bytes,
        part_hours=settings.pc_files_part_hours,
        max_parts=settings.pc_files_max_parts,
    )
    approvals = approvals or _files_approvals()
    if settings.pc_files_manager:
        manager_approvals = manager_approvals or _files_approvals(manager=True)
    else:
        manager_approvals = None
    managed = manager_approvals is not None
    service = PcFilesService(
        open_store=partial(open_own_inbox, limits),
        channel_factory=partial(
            FilesProcess,
            limits=limits,
            idle_seconds=settings.pc_files_idle_seconds,
            extra_ranges=require_pc_direct_extra_ranges(settings),
            roots=MANAGER_IDS if managed else (INBOX,),
        ),
        control=direct,
        approvals=approvals,
        manager_approvals=manager_approvals,
        open_manager=partial(_open_own_manager, limits) if managed else None,
        sender=iso.sender,
        envelopes=FilesEnvelopes(agent_id, iso.lane_gate, clock_now),
        settings=FilesSettings(
            pick_up_seconds=settings.pc_files_pick_up_seconds,
            max_lifetime_seconds=settings.pc_direct_max_lifetime_seconds,
            bind_to_key=settings.pc_device_prompt,
        ),
    )
    service.attach(handlers)
    capabilities.append(PC_FILES_CAPABILITY)
    ready = FilesReady(partial(open_own_inbox, limits), runs_privileged)
    return PcFilesSetup(service, approvals, ready, manager_approvals)


def _hibernation_on(read: Callable[[], bool]) -> bool:
    """A resposta do sistema sobre a hibernação. Sem resposta conta como desligada: melhor esconder
    "Hibernar" que oferecê-lo em vão."""
    try:
        return read()
    except PcUnsupported, OSError:
        _log.info("não deu para saber se a hibernação está ligada; Hibernar fica de fora")
        return False


def _lid_handlers(
    lid: PcLid, iso: InputIsolation, agent_id: str, clock_now: Clock, use: PcUseTracker
) -> dict[str, Handler]:
    """A escolha do que a tampa faz. A resposta com dados precisa do portão da faixa do PC: sem ele
    (montagens parciais) o comando não existe."""
    if iso.lane_gate is None:
        return {}
    envelopes = LidEnvelopes(agent_id, iso.lane_gate, clock_now)
    return {PC_LID_TYPE: use.noting(pc_lid_handler(lid, iso.sender, envelopes))}


class HibernationProbe:
    """A hibernação está ligada neste PC? O `hello` só declara `pc.power.hibernate.v1` com ela, e o
    app só mostra "Hibernar" com a capacidade.

    A pergunta (só leitura: nunca hiberna nem chama nada de energia) sai na primeira vez que um
    `hello` precisa da resposta, e não antes: montar o controle do PC não toca no sistema, e uma API
    que não lista a capacidade nunca a faz perguntar. A resposta fica guardada para os `hello`
    seguintes (reconexões) até o agente reiniciar; ligada ou desligada depois, vale a conferência
    de cada pedido de hibernar (`hibernation_unavailable`), que pergunta de novo na hora."""

    def __init__(self, read: Callable[[], bool]) -> None:
        self._read = read
        self._answer: bool | None = None

    def __call__(self) -> bool:
        if self._answer is None:
            self._answer = _hibernation_on(self._read)
        return self._answer


def _capabilities() -> list[str]:
    """O que este agente sabe fazer no PC. As `v2`, `pc.rtc.v1` e as outras novas aqui são só o que
    ele sabe; o `hello` só as declara depois de a API listá-las (`declarable_capabilities`), e a da
    hibernação, além disso, só com ela ligada no PC (`PcSetup.present`)."""
    return [
        PC_CONTROL_CAPABILITY,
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
        PC_MEDIA_STATE_CAPABILITY,
        PC_CLIPBOARD_CAPABILITY,
        PC_VOLUME_CAPABILITY,
        PC_OP_CAPABILITY,
        PC_TARGET_CAPABILITY,
    ]


def _reply_handlers(  # noqa: PLR0913 - portas e opção de leitura
    media_session: PcMediaSession,
    clipboard: PcClipboard,
    sender: Sender,
    envelopes: EnvelopeFactory,
    use: PcUseTracker,
    *,
    clipboard_read: bool,
) -> dict[str, Handler]:
    """Os comandos que devolvem dados ("Tocando agora" e área de transferência). A resposta sai
    pela faixa do PC, com o seu próprio remetente e a sua fábrica de envelopes. Só a área de
    transferência é uso de verdade e conta para a atualização do agente; a pergunta periódica do
    que toca não."""
    handlers = {
        "pc.media.query.v1": pc_media_query_handler(media_session, sender, envelopes),
        "pc.clipboard.set.v1": use.noting(pc_clipboard_set_handler(clipboard)),
    }
    if clipboard_read:
        handlers["pc.clipboard.query.v1"] = use.noting(
            pc_clipboard_query_handler(clipboard, sender, envelopes)
        )
    return handlers


class _LatestScreen:
    """O processo da tela mais novo: cada renovação da tela sobe outro, com outras conexões."""

    def __init__(self) -> None:
        self.process: ScreenProcess | None = None

    def keeping(self, build: Callable[[], ScreenProcess]) -> Callable[[], ScreenProcess]:
        def create() -> ScreenProcess:
            self.process = build()
            return self.process

        return create


PinnedKeys = Callable[[], tuple[int, Sequence[str]]]


def _pinned_keys() -> tuple[int, Sequence[str]]:
    """A sessão do Windows e as chaves que o ajudante dela carregou; nenhuma sem trava ou sem
    conexão."""
    from uniover_agent.adapters import secure_desktop_client as bridge  # noqa: PLC0415
    from uniover_agent.adapters import secure_desktop_windows as win  # noqa: PLC0415

    client = bridge.shared_client()
    if client is None:
        return 0, ()
    try:
        session = win.own_session()
    except OSError:
        return 0, ()
    return session, client.key_ids


def _attach_unlock(  # noqa: PLR0913 - dependências da montagem
    iso: InputIsolation,
    screen: _LatestScreen,
    *,
    pinned: PinnedKeys,
    probe: Callable[[], bool] | None,
    handlers: dict[str, Handler],
    capabilities: list[str],
) -> UnlockSupport:
    """A liberação da tela de bloqueio (ADR 0041). Devolve a condição da capacidade: ela só vai ao
    `hello` com a trava ligada e um ajudante que a conhece."""
    from uniover_agent.adapters import secure_desktop_client as bridge  # noqa: PLC0415

    own = bridge.OwnConnection(bridge.shared_client)

    def sources() -> Sequence[UnlockSource]:
        return (own,) if screen.process is None else (own, screen.process)

    exchange = UnlockExchange(sources, pinned, iso.sender, iso.lane_envelopes)
    handlers.update(exchange.handlers())
    capabilities.append(PC_UNLOCK_CAPABILITY)
    support = bridge.UnlockSupport(probe if probe is not None else bridge.helper_supports_unlock)
    client = bridge.shared_client()
    if client is not None:
        client.on_session = support.refresh
    return support


def _attach_direct(  # noqa: PLR0913
    *,
    settings: Settings,
    iso: InputIsolation,
    agent_id: str,
    clock: ClockOffset,
    direct_factory: DirectPeerFactory | None,
    direct_available: Callable[[], bool],
    on_record: Callable[..., None] | None,
    devices: DeviceApprovals | None,
    absolute: bool,
    handlers: dict[str, Handler],
    silent_types: set[str],
    capabilities: list[str],
    screen: _LatestScreen,
) -> PcDirectService | None:
    if not (settings.pc_direct and iso.lane_gate is not None and direct_available()):
        return None
    direct = _build_direct(
        settings,
        iso.sender,
        iso.fire,
        iso.lane_envelopes,
        iso.lane_gate,
        agent_id,
        clock,
        direct_factory,
        on_record,
        devices,
        absolute=absolute,
        screen=screen,
    )
    handlers.update(pc_rtc_handlers(direct, iso.sender, iso.lane_envelopes))
    silent_types |= RTC_SILENT_TYPES
    capabilities.extend((PC_RTC_CAPABILITY, RECONCILE_CAPABILITY))
    if sys.platform == "win32" and devices is not None:
        capabilities.append(PC_SCREEN_CAPABILITY)
        # O toque na imagem da tela: só com a tela, e só pelo canal direto com ela aberta.
        if absolute:
            capabilities.append(PC_ABS_CAPABILITY)
    return direct


def _build_lane(  # noqa: PLR0913
    *,
    settings: Settings,
    handlers: dict[str, Handler],
    clock_now: Clock,
    clock: ClockOffset,
    iso: InputIsolation,
    silent_types: set[str],
    pc_input: PcInput,
    pacer: ClickPacer,
    direct: PcDirectService | None,
    devices: DeviceApprovals | None,
    files_devices: DeviceApprovals | None,
) -> PcLane:
    lane = PcLane(
        HandleCommand(handlers, clock_now),
        iso.lane_envelopes,
        iso.sender,
        silent_types=silent_types,
        release_inputs=pc_input.release_all,
        on_cloud_pc_input=direct.cloud_input if direct is not None else None,
        on_release_queued=pacer.hurry,
        direct_active=(lambda: direct.holds_inputs) if direct is not None else None,
        pointer_stale=lambda command: _older_than(clock, command, MAX_POINTER_AGE_SECONDS),
        devices=devices,
        files_devices=files_devices,
        spread=(
            PointerSpread(
                min_pixels=settings.pc_pointer_spread_min_px,
                total_seconds=settings.pc_pointer_spread_ms / 1000,
            )
            if settings.pc_pointer_spread_ms > 0
            else None
        ),
    )
    pacer.bind(lane.release_waiting)
    if direct is not None:
        # O canal direto usa a mesma faixa do PC e, ao fechar, solta o que ele segurava.
        direct.bind(lane.submit_direct, lane.direct_lost)
    return lane


def build_pc(  # noqa: PLR0913 - portas trocáveis para os testes, todas com padrão
    settings: Settings,
    transport: Transport,
    envelopes: EnvelopeFactory,
    *,
    platform: str = sys.platform,
    pc_input: PcInput | None = None,
    power: PcPower | None = None,
    launcher: PcLauncher | None = None,
    audio: PcAudio | None = None,
    foreground: PcForeground | None = None,
    media_session: PcMediaSession | None = None,
    clipboard: PcClipboard | None = None,
    hibernation_probe: Callable[[], bool] | None = None,
    mouse_settings: Callable[[], dict[str, Any] | None] | None = None,
    clock_source: Clock | None = None,
    on_clock_skew: Callable[[float], None] | None = None,
    on_expired: Callable[[float], None] | None = None,
    on_clock_unstable: Callable[[int], None] | None = None,
    gate: EnvelopeGate | None = None,
    agent_id: str = "",
    direct_factory: DirectPeerFactory | None = None,
    direct_available: Callable[[], bool] = aiortc_installed,
    record: Callable[[str, str, str], None] | None = None,
    isolate_input: bool = False,
    prioritize: Callable[[], bool] | None = None,
    protect_memory: Callable[[int], bool] | None = None,
    exception_handler: ExceptionHandler | None = None,
    devices: DeviceApprovals | None = None,
    stall_logs: Path | None = None,
    power_marker: PowerCountdownMarker | None = None,
    lag_recorder: LagRecorder | None = None,
    unlock_pinned: PinnedKeys = _pinned_keys,
    unlock_probe: Callable[[], bool] | None = None,
    files_devices: DeviceApprovals | None = None,
    files_manager_devices: DeviceApprovals | None = None,
    lid: PcLid | None = None,
    defer_power: bool = False,
) -> PcSetup | None:
    """O controle do PC só existe quando está ligado neste PC (`pc_control`, ligado por padrão) e o
    sistema é o Windows. Desligado, nenhum comando `pc.*` é aceito e a capacidade não é declarada: a
    API nem oferece o módulo. Quem usa ainda precisa da permissão do módulo na API.

    `isolate_input` (precisa de um laço rodando: o do agente) põe a faixa do PC e o canal direto
    num laço de eventos próprio, numa thread com prioridade acima do normal: quem vem de lá para cá
    (resultados, avisos de diagnóstico, o aviso do volume) volta ao laço do agente sem nunca prender
    a entrada. A thread só sobe em `PcSetup.start()`. `hibernation_probe` responde se a hibernação
    está ligada (só leitura; padrão: a pergunta do adaptador de energia), feita uma vez e só quando
    o `hello` precisa (ver `HibernationProbe`). `unlock_pinned` diz as chaves que o
    ajudante da tela de bloqueio carregou e `unlock_probe` pergunta a ele se há alguma.
    `defer_power` deixa a contagem do agente anterior para `PcSetup.resume_power`."""
    if not settings.pc_control:
        return None
    if platform != "win32":
        _log.warning("controle do PC ligado, mas só o Windows o suporta; nada foi habilitado")
        return None
    apps = parse_favorites(settings.pc_apps)
    pc_input = pc_input or _windows_pc_input(settings)
    clock_now = clock_source or SystemClock()
    iso = build_input_isolation(
        isolate_input=isolate_input,
        transport=transport,
        envelopes=envelopes,
        gate=gate,
        agent_id=agent_id,
        clock_now=clock_now,
        prioritize=prioritize,
        exception_handler=exception_handler,
        lag_recorder=lag_recorder,
        stall_logs=stall_logs,
    )
    clock = ClockOffset(
        on_skew=hop_to_main(iso.main_call, on_clock_skew),
        on_refused=hop_to_main(iso.main_call, on_expired),
        on_unstable=hop_to_main(iso.main_call, on_clock_unstable),
    )
    use = PcUseTracker()
    pacer = ClickPacer()
    audio = audio or WindowsPcAudio()
    volume = PcVolumeAnnouncer(audio, transport, envelopes, clock_now, enabled=lambda: False)
    volume_changed: Callable[[], None] = hop_to_main(iso.main_call, volume.soon) or volume.soon
    outcomes = _power_outcomes(transport, envelopes, clock_now, power_marker)
    # O toque na imagem da tela do PC: o adaptador do Windows sabe; os handlers só são alcançados
    # pelo canal direto com a tela aberta (a faixa recusa os dois tipos pela nuvem).
    absolute = pc_input if isinstance(pc_input, PcPointerAbsolute) else None
    windows_power = (
        WindowsPcPower(
            notice=WindowsPowerNotice(),
            on_outcome=outcomes.report,
            on_schedule=outcomes.schedule,
            marker=power_marker,
        )
        if power is None
        else None
    )
    resume_power = (
        partial(_resume_power, windows_power, outcomes, settings.pc_shutdown_delay_seconds)
        if windows_power is not None
        else None
    )
    if resume_power is not None and not defer_power:
        resume_power()
        resume_power = None
    power_port = power or windows_power
    assert power_port is not None  # noqa: S101 - um dos dois sempre existe
    lid = lid or WindowsPcLid()
    lid_handlers = _lid_handlers(lid, iso, agent_id, clock_now, use)
    handlers = pc_handlers(
        pc_input,
        # O mesmo adaptador responde, mais abaixo, se a hibernação está ligada.
        # O aviso na tela do PC mostra a contagem de desligar ou reiniciar e deixa cancelar ali.
        power_port,
        launcher or WindowsPcLauncher(),
        apps,
        shutdown_delay_seconds=settings.pc_shutdown_delay_seconds,
        clock=clock,
        use=use,
        pacer=pacer,
        audio=audio,
        volume_changed=volume_changed,
        foreground=foreground or WindowsPcForeground(),
        extra=lid_handlers
        | _reply_handlers(
            media_session or WindowsPcMediaSession(),
            clipboard or WindowsPcClipboard(),
            iso.sender,
            iso.lane_envelopes,
            use,
            clipboard_read=settings.pc_clipboard_read,
        ),
        absolute=absolute,
    )
    capabilities = _capabilities()
    if lid_handlers:
        capabilities.append(PC_LID_CAPABILITY)
    if devices is not None:
        capabilities.append(PC_DEVICE_CAPABILITY)
    silent_types = set(PC_SILENT_TYPES) | {ABS_POINTER_TYPE}
    screen = _LatestScreen()
    direct = _attach_direct(
        settings=settings,
        iso=iso,
        agent_id=agent_id,
        clock=clock,
        direct_factory=direct_factory,
        direct_available=direct_available,
        on_record=hop_to_main(iso.main_call, record),
        devices=devices,
        absolute=absolute is not None,
        handlers=handlers,
        silent_types=silent_types,
        capabilities=capabilities,
        screen=screen,
    )
    if direct is not None:
        use.watch_session(lambda: direct.authenticated)
    files = _attach_files(
        settings=settings,
        iso=iso,
        agent_id=agent_id,
        clock_now=clock_now,
        direct=direct,
        handlers=handlers,
        capabilities=capabilities,
        approvals=files_devices,
        manager_approvals=files_manager_devices,
    )
    unlock = (
        _attach_unlock(
            iso,
            screen,
            pinned=unlock_pinned,
            probe=unlock_probe,
            handlers=handlers,
            capabilities=capabilities,
        )
        if settings.secure_desktop_helper
        else None
    )
    lane = _build_lane(
        settings=settings,
        handlers=handlers,
        clock_now=clock_now,
        clock=clock,
        iso=iso,
        silent_types=silent_types,
        pc_input=pc_input,
        pacer=pacer,
        direct=direct,
        devices=devices,
        files_devices=files.approvals if files is not None else None,
    )
    return PcSetup(
        handlers,
        capabilities,
        [
            pc_apps_announcer(apps, transport, envelopes),
            volume_after_hello(volume),
            outcomes_after_hello(outcomes),
        ],
        apps,
        pc_input.release_all,
        clock,
        use,
        pacer,
        lane,
        volume,
        direct,
        iso.host,
        settings.pc_working_set_min_mb if iso.host is not None else 0,
        protect_memory,
        devices,
        iso.lane_envelopes.pc_device_state,
        iso.fire,
        iso.sender.send,
        iso.main_call,
        release_orphans=pc_input.release_orphans,
        conditions={
            PC_HIBERNATE_CAPABILITY: HibernationProbe(
                hibernation_probe or power_port.hibernation_available
            ),
            PC_LID_CAPABILITY: LidPresence(lid.present),
            **({PC_UNLOCK_CAPABILITY: unlock} if unlock is not None else {}),
            **({PC_FILES_CAPABILITY: files.ready} if files is not None else {}),
        },
        mouse_settings=mouse_settings or read_mouse_settings,
        power_outcomes=outcomes,
        unlock=unlock,
        files=files,
        resume_power=resume_power,
    )


def _resume_power(power: WindowsPcPower, outcomes: PowerOutcomes, notice_seconds: int) -> None:
    """O que o agente anterior deixou contando: o desligamento agendado com a hora ainda por vir é
    retomado, e a contagem perdida vai à API. Lido na partida (e a cada remontagem, enquanto a API
    não confirmar o aviso das perdidas)."""
    resumed = power.resume_schedule(notice_seconds)
    if resumed is not None:
        _log.warning("o desligamento agendado antes do reinício do agente continua valendo")
    for action, countdown_id in power.take_lost_countdowns():
        if countdown_id == resumed:
            continue  # a marca não pôde ser regravada, mas a contagem está viva aqui
        verb = "reiniciar" if action == "RESTART" else "desligar"
        _log.warning(
            "o agente reiniciou no meio da contagem para %s: o PC não vai %s; avisando o app",
            verb,
            verb,
        )
        outcomes.report(countdown_id, action, OUTCOME_LOST)


# O que ainda espera a confirmação da API: um por processo, como a contagem (`PowerCountdown`). O
# agente remonta a conexão no mesmo processo, e o desfecho guardado não pode sumir com isso.
_PROCESS_OUTCOMES = PendingOutcomes()


def _power_outcomes(
    transport: Transport,
    envelopes: EnvelopeFactory,
    clock: Clock,
    marker: PowerCountdownMarker | None = None,
) -> PowerOutcomes:
    """O desfecho da contagem nasce na thread do temporizador e é enviado no laço do agente (sem
    laço rodando, como em parte dos testes, ele espera o próximo `hello`). A contagem perdida só sai
    da marca em disco depois de a API confirmar o aviso dela."""

    def settled(countdown_id: str, outcome: str) -> None:
        if marker is not None and outcome == OUTCOME_LOST:
            marker.confirm_lost(countdown_id)

    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        loop = None

    def post(callback: Callable[[], None]) -> None:
        if loop is not None:
            loop.call_soon_threadsafe(callback)

    return PowerOutcomes(
        transport,
        envelopes,
        clock,
        post=post if loop is not None else None,
        pending=_PROCESS_OUTCOMES,
        on_settled=settled,
    )


def _older_than(clock: ClockOffset, command: Command, seconds: float) -> bool:
    """O comando passou da validade? Sem referência de relógio (ainda) ele vale como chegou."""
    age = clock.age(command.sent_at)
    return age is not None and age > seconds


def _build_direct(  # noqa: PLR0913, PLR0917 - dependências da montagem
    settings: Settings,
    sender: Sender,
    fire: Callable[[dict[str, Any]], None] | None,
    envelopes: EnvelopeFactory,
    gate: EnvelopeGate,
    agent_id: str,
    clock: ClockOffset,
    factory: DirectPeerFactory | None,
    record: Callable[[str, str, str], None] | None,
    devices: DeviceApprovals | None = None,
    *,
    absolute: bool = False,
    screen: _LatestScreen | None = None,
) -> PcDirectService:
    async def notify_closed(session_id: str, reason: str, tv: TvCounts | None) -> None:
        envelope = envelopes.pc_rtc_closed(
            session_id,
            reason,
            tv.keys if tv is not None else None,
            tv.texts if tv is not None else None,
        )
        if fire is not None:
            fire(envelope)  # o aviso não prende o laço da entrada se o principal estiver parado
            return
        try:
            await sender.send(envelope)
        except TransportError as exc:
            _log.debug("aviso de canal direto fechado não enviado (%s)", exc)

    async def announce_reconcile(claim: ReconcileClaim) -> None:
        envelope = envelopes.pc_rtc_reconcile(claim.session_id, claim.ticket)
        if fire is not None:
            fire(envelope)  # como o aviso de fechamento: não prende o laço da entrada
            return
        await sender.send(envelope)

    # As faixas extras são validadas uma vez, aqui na montagem; a mesma lista vale para o canal de
    # controle (serviço e par) e para a tela (o processo filho a recebe na mensagem de início).
    extra_ranges = require_pc_direct_extra_ranges(settings)
    screen = screen or _LatestScreen()
    return PcDirectService(
        factory=factory or partial(build_peer, extra_ranges=extra_ranges),
        agent_id=agent_id,
        gate=gate,
        api_clock=clock,
        notify_closed=notify_closed,
        record=record,
        settings=DirectSettings(
            connect_timeout_seconds=settings.pc_direct_connect_timeout_seconds,
            idle_seconds=settings.pc_direct_idle_seconds,
            max_lifetime_seconds=settings.pc_direct_max_lifetime_seconds,
            api_grace_seconds=settings.pc_direct_api_grace_seconds,
            reconcile_seconds=settings.pc_direct_reconcile_seconds,
        ),
        devices=devices,
        announce_reconcile=announce_reconcile,
        screen_factory=(
            screen.keeping(partial(ScreenProcess, record, extra_ranges))
            if sys.platform == "win32" and devices is not None
            else None
        ),
        absolute=absolute,
        extra_ranges=extra_ranges,
        screen_stop_keeper=keep_screen_stop if sys.platform == "win32" else None,
    )


def pc_control(settings: Settings, state: str) -> int:
    """`pc-control on|off|status`: grava no `agent.toml` se este PC aceita o controle pelo app. Vale
    na próxima vez que o agente iniciar."""
    if state == "status":
        print("ligado" if settings.pc_control else "desligado")
        return EXIT_OK
    enabled = state == "on"
    update_config(config_path(), {"pc_control": enabled})
    if enabled:
        print(
            "Controle do PC ligado. Reinicie o agente para valer. Os favoritos ficam em "
            "`pc_apps` no agent.toml (`Nome=destino`)."
        )
    else:
        print("Controle do PC desligado. Reinicie o agente para valer.")
    return EXIT_OK


def pc_files(settings: Settings, state: str) -> int:
    """`pc-files on|off|status`: grava no `agent.toml` se este PC troca arquivos com o celular. Vale
    na próxima vez que o agente iniciar."""
    if state == "status":
        print("ligado" if settings.pc_files else "desligado")
        return EXIT_OK
    enabled = state == "on"
    update_config(config_path(), {"pc_files": enabled})
    print(f"Arquivos do PC {'ligados' if enabled else 'desligados'}. Reinicie o agente para valer.")
    return EXIT_OK


def pc_files_manager(settings: Settings, state: str) -> int:
    """`pc-files manager on|off|status`: o mesmo para o gerenciador, que só vale com os arquivos
    ligados."""
    if state == "status":
        idle = settings.pc_files_manager and not settings.pc_files
        shown = "ligado" if settings.pc_files_manager else "desligado"
        print(f"{shown}, mas sem efeito: os arquivos do PC estão desligados" if idle else shown)
        return EXIT_OK
    enabled = state == "on"
    update_config(config_path(), {"pc_files_manager": enabled})
    shown = "ligado" if enabled else "desligado"
    print(f"Gerenciador de arquivos do PC {shown}. Reinicie o agente para valer.")
    return EXIT_OK


def hotspot_probe(settings: Settings, platform: str = sys.platform) -> HotspotProbe | None:
    """A consulta do hotspot móvel (ADR 0032): só com `pc_hotspot` ligado neste PC (desligado por
    padrão) e no Windows. É só leitura; nenhuma parte do agente liga o hotspot."""
    if not settings.pc_hotspot or platform != "win32":
        return None
    return WindowsHotspotProbe()


def pc_hotspot_status(settings: Settings) -> int:
    """`pc-hotspot status`: lê o que o Windows permite para o hotspot móvel e o estado atual
    (ADR 0032, fatia 2). Só leitura: nada aqui liga, desliga ou configura o hotspot."""
    probe = hotspot_probe(settings)
    if probe is None:
        if sys.platform != "win32":
            print("O hotspot móvel só existe no Windows.")
        else:
            print("Hotspot desligado neste PC (pc_hotspot=false no agent.toml).")
        return EXIT_OK
    try:
        status = probe.read()
    except (PcUnsupported, OSError) as exc:
        print(f"Erro: {exc}", file=sys.stderr)
        return EXIT_FAILURE
    print(f"Capacidade: {status.capability}")
    if status.available:
        print(f"Estado: {status.state}")
        print(f"Saída: {status.uplink}")
        print(f"Tarifada: {'sim' if status.metered else 'não'}")
        print(f"Aparelhos: {status.clients}/{status.max_clients}")
    return EXIT_OK


def _windows_pc_input(settings: Settings) -> WindowsPcInput:
    """O mouse e o teclado do Windows com a ponte do desktop seguro (ADR 0036), se ligada. O
    processo da tela herda a escolha pela variável de ambiente."""
    import os  # noqa: PLC0415

    from uniover_agent.adapters import pc_windows  # noqa: PLC0415
    from uniover_agent.adapters import secure_desktop_client as bridge  # noqa: PLC0415

    if not settings.secure_desktop_helper:
        os.environ[bridge.ENV_FLAG] = "0"
        return WindowsPcInput()
    return WindowsPcInput(
        send=bridge.brokered_sender(pc_windows._send_input, bridge.shared_client),
        elevated_at=bridge.user_desktop_only(
            pc_windows._elevated_at, pc_windows._input_desktop_name
        ),
    )
