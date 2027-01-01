"""Montagem da troca de arquivos entre o celular e o PC."""

from dataclasses import dataclass
from functools import partial

from uniover_agent.adapters.pc_device_store import JsonDeviceStore
from uniover_agent.adapters.pc_files_changes import open_manager
from uniover_agent.adapters.pc_files_grant import DEVICES_FILE, MANAGER_DEVICES_FILE
from uniover_agent.adapters.pc_files_sent import SENT_FOLDER, SentCopies
from uniover_agent.adapters.pc_files_store import MANAGER_IDS, Limits, PcFilesStore
from uniover_agent.adapters.pc_files_worker import (
    FilesProcess,
    open_own_inbox,
    own_folders,
    runs_privileged,
)
from uniover_agent.composition.pc_files_access import FilesAccess
from uniover_agent.composition.pc_files_approval import FilesApprovalPrompt, FilesReady
from uniover_agent.composition.pc_input_isolation import InputIsolation
from uniover_agent.config import Settings, require_pc_direct_extra_ranges
from uniover_agent.core import Handler, PcDirectService
from uniover_agent.core.pc.devices import DeviceApprovals
from uniover_agent.core.pc.files.changes import Manager
from uniover_agent.core.pc.files.messages import (
    PC_FILES_ACCESS_CAPABILITY,
    PC_FILES_CAPABILITY,
    FilesEnvelopes,
)
from uniover_agent.core.pc.files.paths import FileRefusedError
from uniover_agent.core.pc.files.service import FilesSettings, PcFilesService
from uniover_agent.core.pc.files.transfer import INBOX
from uniover_agent.ports import Clock


@dataclass(frozen=True, slots=True)
class PcFilesSetup:
    service: PcFilesService
    approvals: DeviceApprovals
    ready: FilesReady
    # A segunda permissão, a do gerenciador; `None` com ele desligado.
    manager_approvals: DeviceApprovals | None = None


def _files_approvals(access: FilesAccess, *, manager: bool = False) -> DeviceApprovals:
    """A permissão dos arquivos é outra, num registro próprio, e a do controle não vale para ela.
    Um aparelho novo da conta passa pela permissão que o dono deu uma vez (`FilesAccess`); sem ela,
    ou em qualquer outro caso, vem de uma pergunta neste PC. A do gerenciador é ainda outra, com a
    sua pergunta: a primeira só promete a pasta de entrada."""
    return DeviceApprovals(
        JsonDeviceStore(access.runtime / (MANAGER_DEVICES_FILE if manager else DEVICES_FILE)),
        FilesApprovalPrompt(manager=manager),
        ask_on_pc=True,
        grant=access,
    )


def _attach_access(  # noqa: PLR0913 - dependências da montagem
    *,
    settings: Settings,
    iso: InputIsolation,
    agent_id: str,
    clock_now: Clock,
    direct: PcDirectService | None,
    handlers: dict[str, Handler],
    capabilities: list[str],
) -> FilesAccess | None:
    """Se os arquivos estão ativos, e como desligá-los: existe também com eles desligados, mas só
    num PC que poderia tê-los."""
    if direct is None or iso.lane_gate is None:
        return None
    access = FilesAccess(settings, agent_id, to_main=iso.main_call)
    envelopes = FilesEnvelopes(agent_id, iso.lane_gate, clock_now)
    handlers.update(access.handlers(iso.sender, envelopes))
    capabilities.append(PC_FILES_ACCESS_CAPABILITY)
    return access


def _open_own_manager(limits: Limits) -> Manager:
    """As raízes do gerenciador, com as pastas do próprio agente fora de alcance."""
    return open_manager(limits, own_folders())


def _open_unprivileged_inbox(limits: Limits) -> PcFilesStore:
    """A pasta de entrada para a limpeza das cópias: nunca num agente com privilégio, que também não
    troca arquivos."""
    if runs_privileged():
        raise FileRefusedError("denied")
    return open_own_inbox(limits)


def _attach_files(  # noqa: PLR0913 - dependências da montagem
    *,
    settings: Settings,
    iso: InputIsolation,
    agent_id: str,
    clock_now: Clock,
    direct: PcDirectService | None,
    access: FilesAccess | None,
    handlers: dict[str, Handler],
    capabilities: list[str],
    approvals: DeviceApprovals | None,
    manager_approvals: DeviceApprovals | None,
) -> PcFilesSetup | None:
    """Os arquivos entre o celular e o PC: só com o canal direto, que leva os bytes."""
    if direct is None or iso.lane_gate is None or access is None or not settings.pc_files:
        return None
    limits = Limits(
        max_bytes=settings.pc_files_max_bytes,
        max_path=settings.pc_files_max_path,
        page=settings.pc_files_page_items,
        keep_free=settings.pc_files_keep_free_bytes,
        part_hours=settings.pc_files_part_hours,
        max_parts=settings.pc_files_max_parts,
    )
    approvals = approvals or _files_approvals(access)
    # The manager's saved refusals still govern the inbox when the manager is off.
    manager_list = manager_approvals or _files_approvals(access, manager=True)
    managed = settings.pc_files_manager
    manager_approvals = manager_list if managed else None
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
        sent=SentCopies(
            access.runtime / SENT_FOLDER,
            partial(_open_unprivileged_inbox, limits),
            settings.pc_files_sent_hours * 3600,
        ),
        sender=iso.sender,
        envelopes=FilesEnvelopes(agent_id, iso.lane_gate, clock_now),
        settings=FilesSettings(
            pick_up_seconds=settings.pc_files_pick_up_seconds,
            max_lifetime_seconds=settings.pc_direct_max_lifetime_seconds,
            bind_to_key=settings.pc_device_prompt,
        ),
    )
    service.attach(handlers)
    access.govern(approvals, manager_list)
    capabilities.append(PC_FILES_CAPABILITY)
    ready = FilesReady(partial(open_own_inbox, limits), runs_privileged)
    return PcFilesSetup(service, approvals, ready, manager_approvals)
