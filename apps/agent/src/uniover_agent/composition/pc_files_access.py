"""Whether the files of this PC are on for the phone: the permission given once, and the switch.

The owner accepts the files once, when installing, and every new device of the account that paired
this PC uses them from then on (ADR 0063). A PC that was already installed gets the same on its
first start after the update, once. Turning them off (here, in the tray, with the command or from
the app) takes the permission and the devices it approved away at once, and nothing but this PC
turns them on again.
"""

import asyncio
import logging
import sys
import time
from collections.abc import Callable
from contextlib import suppress
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Final

from uniover_agent.adapters.installation import installation_base
from uniover_agent.adapters.local_config import update_config
from uniover_agent.adapters.maintenance_signals import RuntimeFlagSignals
from uniover_agent.adapters.pc_files_grant import (
    FilesGrant,
    FilesGrantFile,
    GrantSource,
    GrantState,
)
from uniover_agent.composition.pc_files_approval import TurnOnPrompt
from uniover_agent.composition.system import EXIT_FAILURE, EXIT_OK
from uniover_agent.config import Settings, config_path
from uniover_agent.core import Command, CommandResult, Handler, ResultStatus
from uniover_agent.core.pc.devices import DeviceApprovals
from uniover_agent.core.pc.files.messages import ACCESS_OFF, ACCESS_QUERY, FilesEnvelopes
from uniover_agent.ports import Sender

_log = logging.getLogger("uniover_agent")

LOOK_SECONDS: Final = 1.0


def _may_grant(settings: Settings) -> bool:
    """`pc_device_prompt` asks about every device: one permission for all would contradict it."""
    return settings.pc_files_owner_grant and not settings.pc_device_prompt


def _turned_on(settings: Settings) -> GrantState:
    return "on" if _may_grant(settings) and settings.api_url and settings.agent_id else "ask"


def _write(file: FilesGrantFile, settings: Settings, state: GrantState, how: GrantSource) -> None:
    file.write(state, how, api_url=settings.api_url, agent_id=settings.agent_id)


def turn_on(file: FilesGrantFile, settings: Settings) -> None:
    """Only ever from this PC: the command, or the yes in its window."""
    update_config(config_path(), {"pc_files": True})
    current = file.read()
    if (
        _turned_on(settings) == "on"
        and current is not None
        and current.state == "on"
        and current.belongs_to(settings.api_url, settings.agent_id)
    ):
        return  # on already: the date is the one of the first time
    _write(file, settings, _turned_on(settings), "pc")


def turn_off(file: FilesGrantFile, settings: Settings, how: GrantSource) -> None:
    """The record goes first: it alone turns the files off, now and after a restart."""
    _write(file, settings, "off", how)
    update_config(config_path(), {"pc_files": False})


def reset_after_pairing(settings: Settings, api_url: str, agent_id: str) -> None:
    """A new pairing may be of another account: nothing of the permission before it stays. Files
    that were off, or may have been, stay off. `OSError` when it could not be done."""
    file = FilesGrantFile(installation_base())
    before = file.read()
    off = (
        not settings.pc_files
        or (before is None and file.used())
        or (before is not None and before.state == "off")
    )
    file.write("off" if off else "ask", "pairing", api_url=api_url, agent_id=agent_id)
    file.forget_devices()
    file.forget_approved(api_url=api_url, agent_id=agent_id)


def _accepted_at_installation(file: FilesGrantFile, settings: Settings) -> bool:
    """Gives the permission listed by the installer, never over files that were turned off. A
    record that cannot be read may say they were."""
    current = file.read()
    if (
        not settings.pc_files
        or _turned_on(settings) != "on"
        or (current is None and file.used())
        or (current is not None and current.state == "off")
    ):
        return False
    if (
        current is None
        or current.state != "on"
        or not current.belongs_to(settings.api_url, settings.agent_id)
    ):
        _write(file, settings, "on", "installation")
    return True


def _shown(at: float) -> str:
    return datetime.fromtimestamp(at, UTC).astimezone().strftime("%d/%m/%Y às %H:%M")


def run_command(settings: Settings, state: str) -> int:
    """`pc-files on|off|status`, and `grant` for the installer."""
    file = FilesGrantFile(installation_base())
    if state == "status":
        grant = file.read()
        if not settings.pc_files or (grant is not None and grant.state == "off"):
            print("desligado")
        elif (
            grant is not None
            and grant.state == "on"
            and _may_grant(settings)
            and grant.belongs_to(settings.api_url, settings.agent_id)
        ):
            print(f"ligado desde {_shown(grant.at)}")
        else:
            print("ligado")
        return EXIT_OK
    try:
        if state == "grant":
            given = _accepted_at_installation(file, settings)
            print(
                "Arquivos pelo celular ativos para a conta que pareou este PC."
                if given
                else "Arquivos pelo celular ficaram como estavam."
            )
        elif state == "on":
            turn_on(file, settings)
            print("Arquivos do PC ligados. O agente aplica em instantes.")
        else:
            turn_off(file, settings, "pc")
            file.forget_devices()
            print("Arquivos do PC desligados. O agente aplica em instantes.")
    except OSError as error:
        print(f"Não consegui gravar a mudança ({type(error).__name__}).", file=sys.stderr)
        return EXIT_FAILURE
    return EXIT_OK


class FilesAccess:
    """The running agent's side: the `OwnerGrant` of the two lists of devices, what the app reads
    and turns off, and what the other programs of this PC change in the record.

    The lists belong to the loop of the PC lane; `start` says how to reach it."""

    def __init__(
        self,
        settings: Settings,
        agent_id: str,
        *,
        to_main: Callable[..., None] | None = None,
        look_seconds: float = LOOK_SECONDS,
    ) -> None:
        base = installation_base()
        self.runtime: Path = base / "runtime"
        self._file = FilesGrantFile(base)
        self._settings = settings.model_copy(update={"agent_id": agent_id or None})
        self._to_main = to_main
        self._look_seconds = look_seconds
        self._lists: tuple[DeviceApprovals, ...] = ()
        # Decisions of the past were lost at this moment: only a later yes of the owner counts.
        self._lost_at: float | None = None
        self._seen: tuple[int, int] | None = None
        self._retry_read = False
        self._grant: FilesGrant | None = None
        self.enabled = settings.pc_files
        self.on_change: Callable[[], None] = lambda: None
        self._on_lane: Callable[[Callable[[], None]], None] = lambda callback: callback()
        self._prompt = TurnOnPrompt(manager=settings.pc_files_manager)
        self._tasks: set[asyncio.Task[None]] = set()
        self._asking: asyncio.Task[None] | None = None
        self._restarting = False
        # Until `start` says so, the files of the lists may belong to another process.
        self._owner = False

    # ---- the grant of the lists -----------------------------------------------------------------

    def _in_force(self, grant: FilesGrant | None) -> bool:
        return (
            grant is not None
            and grant.state == "on"
            and _may_grant(self._settings)
            and grant.belongs_to(self._settings.api_url, self._settings.agent_id)
            and (self._lost_at is None or grant.at > self._lost_at)
        )

    def allows(self, device: str) -> bool:
        """A session ID changes at sign-in, so either list's refusal requires local approval."""
        return (
            self.enabled
            and not any(one.has_refusal() for one in self._lists)
            and self._in_force(self._file.read())
        )

    def approved(self, device: str, name: str) -> None:
        try:
            self._file.note_approved(
                device, name, api_url=self._settings.api_url, agent_id=self._settings.agent_id
            )
        except OSError as error:
            _log.warning("aviso de aparelho novo nos arquivos perdido (%s)", type(error).__name__)

    def distrust(self) -> None:
        self._lost_at = time.time()
        grant = self._file.read()
        if grant is None or grant.state != "on":
            return
        _log.warning("decisões sobre os aparelhos perdidas: os arquivos voltam a perguntar no PC")
        with suppress(OSError):
            _write(self._file, self._settings, "ask", "lost")

    def loss_saved(self) -> bool:
        """Whether the record no longer gives what was lost; tries again to save that."""
        grant = self._file.read()
        if grant is None:
            if self._file.used():
                return False  # it may still say "on"
        elif grant.state != "on" or self._in_force(grant):
            return True
        try:
            _write(self._file, self._settings, "ask", "lost")
        except OSError:
            return False
        return True

    def govern(self, *lists: DeviceApprovals | None) -> None:
        self._lists = tuple(one for one in lists if one is not None)
        self._read_record()

    # ---- the record -----------------------------------------------------------------------------

    def _read_record(self) -> None:
        """Brings the lists to what the record says. In the loop of the lane."""
        stamp = self._file.stamp()
        grant = self._file.read()
        known = grant is not None or (stamp is None and not self._file.used())
        self._retry_read = not known
        if grant is not None:
            self.enabled = grant.state != "off"
        in_force = self._in_force(grant)
        self._grant = grant if in_force else None
        for one in self._lists:
            one.suspend(not known or not self.enabled)
            if in_force and grant is not None:
                # What is older came from another yes, maybe of another account.
                one.forget_granted(before=grant.at, save=self._owner)
            elif known:
                one.forget_granted(save=self._owner)
        if known:
            self._seen = stamp

    def _settle(self) -> None:
        """What a start decides once. The record stays from then on, so no later update, nor the
        files turned off, ever leads here again."""
        settings = self._settings
        try:
            if self._file.used():
                grant = self._file.read()
                if grant is not None and grant.state != "off" and not settings.pc_files:
                    _write(self._file, settings, "off", "pc")
            elif not settings.pc_files:
                _write(self._file, settings, "off", "update")
            elif settings.pc_files_owner_grant and settings.api_url and settings.agent_id:
                state = _turned_on(settings) if self._lost_at is None else "ask"
                _write(self._file, settings, state, "update")
        except OSError as error:
            _log.warning("permissão dos arquivos não gravada (%s)", type(error).__name__)

    def _report(self) -> None:
        if not self.enabled:
            _log.info("arquivos pelo celular desligados")
        elif self._grant is not None:
            _log.info(
                "arquivos pelo celular ativos para a conta desde %s (%s)",
                _shown(self._grant.at),
                self._grant.how,
            )

    def start(self, on_lane: Callable[[Callable[[], None]], None], *, owner: bool = True) -> None:
        """In the main loop, before the first message. The lists are still nobody's. Without
        `owner`, another process still decides, until `take_over`."""
        self._on_lane = on_lane
        self._owner = owner
        if owner:
            # What `govern` took back without writing is read and taken back again.
            for one in self._lists:
                one.load_decisions()
        self._settle()
        self._read_record()
        self._report()
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        self._keep(loop.create_task(self._watch()))

    def _keep(self, task: asyncio.Task[None]) -> None:
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _watch(self) -> None:
        """Follows the record, changed by the command, the tray or the installer."""
        while True:
            await asyncio.sleep(self._look_seconds)
            try:
                if self._retry_read or self._file.stamp() != self._seen:
                    self._on_lane(self._follow)
                if self._file.take_ask() and (self._asking is None or self._asking.done()):
                    self._asking = asyncio.create_task(self._ask_to_turn_on())
                    self._keep(self._asking)
            except Exception:
                _log.warning("não consegui conferir a permissão dos arquivos", exc_info=True)

    def take_over(self) -> None:
        """The process before this one let go: what it decided meanwhile, in the lists and in the
        record, counts from the first command. A list that cannot be read ends the grant."""
        self._owner = True
        for one in self._lists:
            one.load_decisions()
        self._follow()

    def _follow(self) -> None:
        before = self.enabled, self._grant
        self._read_record()
        if (self.enabled, self._grant) == before:
            return
        self._report()
        if self.enabled and not self._lists and not self._restarting:
            # This run began with the files off, without the service: another one is needed.
            self._restarting = True
            with suppress(OSError):
                RuntimeFlagSignals().request_restart()
        if self._to_main is None:
            self.on_change()
        else:
            self._to_main(self.on_change)

    async def _ask_to_turn_on(self) -> None:
        if self.enabled and self._grant is not None:
            return
        answer = await self._prompt.ask()
        if answer is not True:
            _log.info("os arquivos pelo celular não foram ligados na janela deste PC")
            return
        try:
            await asyncio.to_thread(turn_on, self._file, self._settings)
        except OSError as error:
            _log.warning("não consegui ligar os arquivos (%s)", type(error).__name__)

    async def aclose(self) -> None:
        tasks = list(self._tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await self._prompt.aclose()

    # ---- what the app asks ----------------------------------------------------------------------

    def handlers(self, sender: Sender, envelopes: FilesEnvelopes) -> dict[str, Handler]:
        def answer(command: Command) -> dict[str, Any]:
            since = self._grant.at if self._grant is not None else None
            return envelopes.files_access(self.enabled, since, command.id)

        async def query(command: Command) -> CommandResult:
            await sender.send(answer(command))
            return CommandResult(command.id, ResultStatus.OK)

        async def off(command: Command) -> CommandResult:
            try:
                await asyncio.to_thread(turn_off, self._file, self._settings, "phone")
            except (OSError, ValueError) as error:
                # The record alone is enough; without it the files would come back.
                grant = self._file.read()
                if grant is None or grant.state != "off":
                    _log.warning("não consegui desligar os arquivos (%s)", type(error).__name__)
                    return CommandResult(
                        command.id, ResultStatus.FAILED, "não deu para desligar", "failed"
                    )
            self._follow()
            await sender.send(answer(command))
            return CommandResult(command.id, ResultStatus.OK)

        return {ACCESS_QUERY: query, ACCESS_OFF: off}
