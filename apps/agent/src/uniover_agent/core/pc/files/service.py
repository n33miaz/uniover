"""Files between the phone and the PC: what the API asks, one transfer at a time.

The API only carries the questions and the beginnings; the bytes go through the `files` channel,
owned by a process of its own that only starts for an accepted transfer. The channel hangs from the
direct control channel of the same device and closes with it. Every command got here past the
approval of the device for files (see `PcLane`), and the offer of the channel asks for it again,
there also of the key of the phone. A command has no proof of a key: only the API vouches for it.
Changing or replacing files, and any root besides the inbox, needs a second approval of the same
device. No name, path or content of a file reaches the log or an error: only fixed codes.
"""

import asyncio
import contextlib
import logging
import time
from collections.abc import Awaitable, Callable
from dataclasses import replace

from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.handle_command import Handler
from uniover_agent.core.pc.devices import (
    DEVICE_PENDING,
    DeviceApprovals,
    DeviceDecision,
)
from uniover_agent.core.pc.direct import (
    PEER_CLOSE_TIMEOUT_SECONDS,
    REASON_DISCONNECTED,
    REASON_FAILED,
    REASON_IDLE,
    REASON_LIFETIME,
    REASON_REVOKED,
    REFUSED_CLOSED,
    REFUSED_FAILED,
    REFUSED_UNAVAILABLE,
)
from uniover_agent.core.pc.direct_messages import CLOSE_TYPE, OFFER_TYPE, SCOPE_PC
from uniover_agent.core.pc.direct_protocol import scopes_of
from uniover_agent.core.pc.direct_types import DirectRefused
from uniover_agent.core.pc.files import messages
from uniover_agent.core.pc.files.changes import (
    Change,
    Changes,
    Manager,
    Remembered,
    Stopped,
    run_change,
)
from uniover_agent.core.pc.files.frames import BLOCK_BYTES
from uniover_agent.core.pc.files.messages import SCOPE_FILES, FilesEnvelopes
from uniover_agent.core.pc.files.paths import FileRefusedError
from uniover_agent.core.pc.files.service_types import (
    _REFUSED_DEVICE,
    FilesSettings,
    _Current,
    _Open,
    _own_id,
    _Refused,
    _refused,
)
from uniover_agent.core.pc.files.transfer import (
    INBOX,
    INBOX_LABEL,
    ChannelFactory,
    ControlChannel,
    FileStore,
    Job,
    Root,
    SentFiles,
    finish,
)
from uniover_agent.core.pc.peer_proof import proven_peer
from uniover_agent.ports import Sender, TransportError
from uniover_agent.ports.pc_devices import ApprovalScope

__all__ = ["FilesSettings", "PcFilesService"]

_log = logging.getLogger(__name__)


class PcFilesService:
    """Runs in the loop of the PC lane; the disk is only touched in other threads."""

    def __init__(  # noqa: PLR0913 - injected dependencies, all needed
        self,
        *,
        open_store: Callable[[], FileStore],
        channel_factory: ChannelFactory,
        control: ControlChannel,
        approvals: DeviceApprovals,
        sender: Sender,
        envelopes: FilesEnvelopes,
        settings: FilesSettings | None = None,
        manager_approvals: DeviceApprovals | None = None,
        open_manager: Callable[[], Manager] | None = None,
        sent: SentFiles | None = None,
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        self._open_store = open_store
        self._factory = channel_factory
        self._control = control
        self._approvals = approvals
        self._sender = sender
        self._envelopes = envelopes
        self._settings = settings or FilesSettings()
        self._monotonic = monotonic
        self._manager_approvals = manager_approvals
        self._open_manager = open_manager
        self._sent = sent
        self._manager: Manager | None = None
        self._changes = Changes()
        self._current: _Current | None = None
        self._channel: _Open | None = None
        # The device of the control channel the API opened last (its session, the device).
        self._controller: tuple[str, str | None] | None = None
        # The whole request of each file received, before any offset, and its device.
        self._received: Remembered[str, tuple[Job, str | None]] = Remembered()
        # The device that first began each sending: its part is only removed for that one.
        self._senders: Remembered[str, str | None] = Remembered()
        self._fetched: Remembered[str, tuple[str, tuple[str, ...], int, int]] = Remembered()
        self._closed: Remembered[str, None] = Remembered()
        self._turn = asyncio.Lock()
        self._tasks: set[asyncio.Task[None]] = set()

    def attach(self, handlers: dict[str, Handler]) -> None:
        """Adds the commands about files and looks at the offers and closings that pass by."""
        handlers.update(
            {
                messages.ROOTS_QUERY: self._guarded(self._roots),
                messages.LIST_QUERY: self._guarded(self._list),
                messages.PUT_BEGIN: self._guarded(self._put_begin),
                messages.GET_BEGIN: self._guarded(self._get_begin),
                messages.CANCEL: self._guarded(self._cancel),
                messages.CHANGE: self._guarded(self._change),
                OFFER_TYPE: self._offers(handlers[OFFER_TYPE]),
                CLOSE_TYPE: self._closings(handlers[CLOSE_TYPE]),
            }
        )

    def start(self) -> None:
        """Once, in the loop of the lane: looks at the copies already downloaded from time to time,
        also at the ones a previous run of the agent left."""
        if self._sent is not None:
            self._spawn(self._expire_sent(self._sent))

    async def aclose(self) -> None:
        """The agent is ending."""
        await self._changes.aclose(PEER_CLOSE_TIMEOUT_SECONDS)
        opened = self._channel
        if opened is not None:
            opened.channel.stop()
            with contextlib.suppress(Exception):
                await asyncio.wait_for(opened.channel.wait(), PEER_CLOSE_TIMEOUT_SECONDS)
        for task in list(self._tasks):
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)

    # ---- commands -----------------------------------------------------------------------------

    def _guarded(self, run: Callable[[Command], Awaitable[None]]) -> Handler:
        """The answer of a command: `ok`, or a fixed code. The text of an error may hold a path."""

        async def handle(command: Command) -> CommandResult:
            try:
                await run(command)
            except FileRefusedError as refusal:
                return _refused(command, refusal.reason)
            except _Refused as refusal:
                return _refused(command, refusal.code)
            except Exception as error:
                _log.warning("pedido de arquivo falhou (%s)", type(error).__name__)
                return CommandResult(
                    command.id, ResultStatus.FAILED, "o pedido de arquivo falhou", "failed"
                )
            return CommandResult(command.id, ResultStatus.OK)

        return handle

    # ---- the roots ----------------------------------------------------------------------------

    def _open(self) -> Manager:
        if self._open_manager is not None:
            return self._open_manager()
        return Manager((Root(INBOX, INBOX_LABEL, self._open_store()),))

    async def _files(self) -> Manager:
        if self._manager is None:
            self._manager = await asyncio.to_thread(self._open)
        return self._manager

    def _allow_manager(self, command: Command) -> None:
        """The second approval: changing, and every root besides the inbox."""
        if self._manager_approvals is None:
            raise _Refused("unsupported")
        decision = self._manager_approvals.check(command.device_id, command.device_name)
        if decision is not DeviceDecision.APPROVED:
            raise _Refused(_REFUSED_DEVICE.get(decision, DEVICE_PENDING))

    def _still_files(self, device: str | None) -> bool:
        """Whether the first approval still holds; only looks, never asks the owner."""
        return self._approvals.approved_name(device) is not None

    def _still_manages(self, device: str | None) -> bool:
        """Whether both approvals still hold: the second is worth nothing without the first."""
        approvals = self._manager_approvals
        return (
            self._still_files(device)
            and approvals is not None
            and approvals.approved_name(device) is not None
        )

    def _demand_replacing(self, device: str | None) -> None:
        """Replacing needs the second approval in every root, the inbox too; only looks."""
        if self._manager_approvals is None:
            raise _Refused("unsupported")
        if not self._still_manages(device):
            raise _Refused(DEVICE_PENDING)

    async def _store(self, root: str, command: Command) -> FileStore:
        """The store of a root this device may use; an id out of the list is `missing`."""
        stores = {root.id: root.store for root in (await self._files()).roots}
        if root not in stores:
            raise FileRefusedError("missing")
        if root != INBOX:
            self._allow_manager(command)
        return stores[root]

    async def _roots(self, command: Command) -> None:
        """The app asks for the second approval by opening one of the other roots, so a device that
        may still ask hears about them; one the owner refused does not."""
        approvals = self._manager_approvals
        others = approvals is not None and not approvals.is_denied(command.device_id)
        roots = [
            (root.id, root.label)
            for root in (await self._files()).roots
            if root.id == INBOX or others
        ]
        await self._sender.send(self._envelopes.files_roots(roots, command.id))

    async def _list(self, command: Command) -> None:
        body, folder = command.body, command.body["folder"]
        after, path = int(body.get("cursor", "0")), tuple(folder["path"])
        if after < 0:
            raise ValueError("cursor")
        store = await self._store(folder["root"], command)
        page = await asyncio.to_thread(
            store.list, path, after, recent=body.get("order") == "recent"
        )
        await self._sender.send(
            self._envelopes.files_list(folder, page.entries, after, page.next, command.id)
        )

    async def _put_begin(self, command: Command) -> None:
        body = command.body
        transfer, size = _own_id(body["transferId"]), int(body["size"])
        path, root = (*body["folder"]["path"], body["name"]), body["folder"]["root"]
        store = await self._store(root, command)
        async with self._turn:
            job = Job(transfer, "put", path, size, 0, body.get("conflict", "rename"), root=root)
            if job.conflict == "replace":
                self._demand_replacing(command.device_id)
            if transfer not in self._received:
                await self._take_turn(transfer, command.device_id)
            # Also if it ended just now: when the phone did not hear that the file arrived, it is
            # not received twice.
            if transfer not in self._received:
                offset = await self._start_put(store, job, command)
            elif self._received[transfer] == (job, command.device_id):
                offset = size
            else:
                raise FileRefusedError("changed")
            await self._sender.send(
                self._envelopes.files_put_ready(body["transferId"], offset, command.id)
            )

    async def _start_put(self, store: FileStore, job: Job, command: Command) -> int:
        await asyncio.to_thread(store.clean_parts, job.transfer)
        if job.conflict == "refuse" and await asyncio.to_thread(store.taken, job.path):
            raise FileRefusedError("exists")
        if job.transfer not in self._senders:
            self._senders.note(job.transfer, command.device_id)
        try:
            offset = await asyncio.to_thread(store.begin, job.transfer, job.size)
        except FileRefusedError as refusal:
            if refusal.missing > 0:
                await self._sender.send(
                    self._envelopes.files_put_ready(
                        command.body["transferId"], 0, command.id, missing=refusal.missing
                    )
                )
            raise
        if offset == job.size:
            replaces = job.conflict == "replace"
            if replaces:
                self._demand_replacing(command.device_id)
            await asyncio.to_thread(finish, store, job, may_replace=replaces)
            self._received.note(job.transfer, (job, command.device_id))
        else:
            await self._start(replace(job, offset=offset), command.device_id)
        return offset

    async def _get_begin(self, command: Command) -> None:
        body = command.body
        transfer, offset = _own_id(body["transferId"]), int(body["offset"])
        path, root = (*body["folder"]["path"], body["name"]), body["folder"]["root"]
        store = await self._store(root, command)
        async with self._turn:
            known, current = self._fetched.get(transfer), self._current
            # The phone has it all: there is nothing to send, so it takes the turn of nobody.
            ended = known is not None and offset == known[2]
            if not ended or (current is not None and current.job.transfer == transfer):
                await self._take_turn(transfer, command.device_id)
            size, stamp = await asyncio.to_thread(store.state, path)
            same = known == (root, path, size, stamp)
            whole = offset == size or (offset < size and offset % BLOCK_BYTES == 0)
            if not (same and whole):
                offset = 0
                if ended:
                    await self._take_turn(transfer, command.device_id)
            elif offset == size:
                await self._downloaded(store, path)
            self._fetched.note(transfer, (root, path, size, stamp))
            if offset < size:
                job = Job(transfer, "get", path, size, offset, stamp=stamp, root=root)
                await self._start(job, command.device_id)
            await self._sender.send(
                self._envelopes.files_get_ready(body["transferId"], size, offset, command.id)
            )

    async def _change(self, command: Command) -> None:
        self._allow_manager(command)
        if self._open_manager is None:
            raise _Refused("unsupported")

        async def work(cancelled: Stopped) -> None:
            def stopped() -> bool:
                return cancelled() or not self._still_manages(command.device_id)

            disk = (await self._files()).disk
            if disk is None:
                raise FileRefusedError("denied")
            await asyncio.to_thread(run_change, change, disk, stopped)

        change = Change.from_body(command.body)
        await self._changes.run(_own_id(command.body["changeId"]), command.device_id, work)

    async def _cancel(self, command: Command) -> None:
        target, device = _own_id(command.body["targetId"]), command.device_id
        if self._changes.cancel(target, device):
            return
        async with self._turn:
            current, reached = self._current, {INBOX}
            if current is not None and current.job.transfer == target:
                if current.device != device:
                    return
                await self._forget_current()
                reached.add(current.job.root)
            if self._senders.get(target, device) != device:
                return
            # Also the part of a transfer that was cut before, or by a restart of the agent.
            for root in (await self._files()).roots:
                if root.id in reached or self._still_manages(device):
                    await asyncio.to_thread(root.store.cancel, target)

    # ---- the turn -----------------------------------------------------------------------------

    async def _take_turn(self, transfer: str, device: str | None) -> None:
        """Frees the only place, or refuses (`busy`) while another transfer is using it."""
        current = self._current
        if current is None:
            return
        if current.job.transfer != transfer or current.device != device:
            if self._moving(current):
                raise FileRefusedError("busy")
        await self._forget_current()

    def _moving(self, current: _Current) -> bool:
        """Whether a transfer uses the channel or may still open it."""
        waiting = self._monotonic() - current.since < self._settings.pick_up_seconds
        return self._channel is not None or waiting

    async def _downloaded(self, store: FileStore, path: tuple[str, ...]) -> None:
        """The phone confirmed the whole file; a record that fails only keeps the copy."""
        if self._sent is None:
            return
        try:
            await asyncio.to_thread(self._sent.downloaded, store, path)
        except (FileRefusedError, OSError) as error:
            _log.warning("confirmação do celular não registrada (%s)", type(error).__name__)

    async def _expire_sent(self, sent: SentFiles) -> None:
        while True:
            try:
                async with self._turn:
                    if self._current is None or not self._moving(self._current):
                        await asyncio.to_thread(sent.expire)
            except Exception as error:
                # Only the type: the text may hold a path.
                _log.warning("limpeza dos arquivos entregues falhou (%s)", type(error).__name__)
            await asyncio.sleep(self._settings.sent_tick_seconds)

    async def _forget_current(self) -> None:
        """The transfer leaves the channel; only then may its part be read or removed here."""
        current, opened = self._current, self._channel
        if current is not None and opened is not None:
            try:
                async with asyncio.timeout(PEER_CLOSE_TIMEOUT_SECONDS):
                    await opened.channel.drop(current.job.transfer)
            except TimeoutError, OSError:
                await self._end_channel(opened)
        self._current = None

    async def _start(self, job: Job, device: str | None) -> None:
        self._current = _Current(job, device, self._monotonic())
        opened = self._channel
        if opened is None:
            return
        unproven = job.root != INBOX and not opened.manager
        if unproven or self._controller != (opened.parent, device):
            # Another device, or a key not yet allowed there: it opens a channel of its own.
            await self._end_channel(opened)
            return
        try:
            await opened.channel.open(job)
        except OSError:
            await self._end_channel(opened)

    def _on_end(self, transfer: str, whole: bool) -> None:
        current = self._current
        if current is None or current.job.transfer != transfer:
            return
        self._current = None
        if whole and current.job.kind == "put":
            self._received.note(transfer, (replace(current.job, offset=0), current.device))
        _log.info("troca de arquivo encerrada (%s)", "inteira" if whole else "interrompida")

    # ---- the channel --------------------------------------------------------------------------

    def _offers(self, control: Handler) -> Handler:
        async def handle(command: Command) -> CommandResult:
            scopes = scopes_of(command.body.get("scopes"))
            if scopes == [SCOPE_FILES]:
                return await self._offer(command)
            result = await control(command)
            if result.status is ResultStatus.OK and (scopes is None or SCOPE_PC in scopes):
                self._controller = (str(command.body["sessionId"]), command.device_id)
            return result

        return handle

    def _closings(self, control: Handler) -> Handler:
        async def handle(command: Command) -> CommandResult:
            session = str(command.body["sessionId"])
            self._closed.note(session, None)
            opened = self._channel
            # At once, without the turn: the API took the permission away.
            if opened is not None and session in {opened.session, opened.parent}:
                opened.channel.stop()
            return await control(command)

        return handle

    async def _offer(self, command: Command) -> CommandResult:
        session = str(command.body["sessionId"])
        async with self._turn:
            try:
                answer = await self._open_channel(command, session)
            except DirectRefused as refusal:
                _log.warning(
                    "canal de arquivos recusado: código %s; motivo %s", refusal.code, refusal.reason
                )
                return CommandResult(
                    command.id, ResultStatus.REJECTED, "canal de arquivos recusado", refusal.code
                )
            try:
                await self._sender.send(self._envelopes.pc_rtc_answer(session, answer, command.id))
            except TransportError:
                if self._channel is not None:
                    await self._end_channel(self._channel)
                return CommandResult(
                    command.id, ResultStatus.FAILED, "resposta não enviada", REFUSED_FAILED
                )
        return CommandResult(command.id, ResultStatus.OK)

    def _parent_alive(self, parent: str) -> bool:
        return (
            self._control.session_id == parent
            and self._control.authenticated
            and parent not in self._closed
        )

    def _check_offer(self, command: Command, session: str, parent: str) -> _Current:
        current, sdp = self._current, str(command.body["sdp"])
        if session in self._closed:
            raise DirectRefused(REFUSED_CLOSED, "session_closed")
        if not self._parent_alive(parent):
            raise DirectRefused(REFUSED_UNAVAILABLE, "parent_missing")
        if command.device_id is None or self._controller != (parent, command.device_id):
            raise DirectRefused(REFUSED_UNAVAILABLE, "device_mismatch")
        self._check_device(self._approvals, command, sdp)
        if current is None or current.device != command.device_id:
            raise DirectRefused(REFUSED_UNAVAILABLE, "no_transfer")
        if current.job.root != INBOX and self._manager_approvals is not None:
            self._check_device(self._manager_approvals, command, sdp)
        return current

    def _check_device(self, approvals: DeviceApprovals, command: Command, sdp: str) -> None:
        device, name, peer = command.device_id, command.device_name, proven_peer(sdp)
        check = (
            approvals.check_peer(device, name, ApprovalScope.CONTROL, peer)
            if self._settings.bind_to_key
            else approvals.check_known_peer(device, name, peer)
        )
        if check is not DeviceDecision.APPROVED:
            raise DirectRefused(_REFUSED_DEVICE.get(check, DEVICE_PENDING))

    async def _open_channel(self, command: Command, session: str) -> str:
        body, settings = command.body, self._settings
        parent = str(body.get("parentSessionId"))
        current = self._check_offer(command, session, parent)
        if self._channel is not None:
            await self._end_channel(self._channel)
        lifetime = min(int(body["maxLifetimeSeconds"]), int(settings.max_lifetime_seconds))
        channel = self._factory(self._on_end)
        deadline = self._monotonic() + lifetime
        managed = current.job.root != INBOX
        opened = _Open(session, parent, channel, deadline, command.device_id, managed)
        self._channel = opened
        try:
            async with asyncio.timeout(settings.accept_timeout_seconds):
                answer = await channel.accept_offer(
                    str(body["sdp"]),
                    str(body["token"]),
                    int(body["tokenTtlSeconds"]),
                    lifetime,
                    current.job,
                )
        except asyncio.CancelledError:
            channel.stop()
            self._channel = None
            raise
        except Exception as error:
            # Only the type: the text may bring what came in the offer.
            await self._end_channel(opened)
            raise DirectRefused(REFUSED_FAILED, type(error).__name__) from None
        if session in self._closed or not self._parent_alive(parent):
            await self._end_channel(opened)
            raise DirectRefused(REFUSED_CLOSED, "closed_during_offer")
        self._spawn(self._watch(opened))
        return answer

    async def _end_channel(self, opened: _Open) -> None:
        """Stops the worker and waits for it; an accepted transfer waits for another channel."""
        if self._channel is opened:
            self._channel = None
        opened.channel.stop()
        with contextlib.suppress(Exception):
            await asyncio.wait_for(opened.channel.wait(), PEER_CLOSE_TIMEOUT_SECONDS)

    def _revoked(self, opened: _Open) -> bool:
        """Whether what the channel carries lost an approval. Everything needs the first one. The
        inbox does not need the second, but without it no other root goes through this channel."""
        if not self._still_files(opened.device):
            return self._channel is opened
        if not opened.manager or self._still_manages(opened.device):
            return False
        opened.manager = False
        current = self._current
        return self._channel is opened and current is not None and current.job.root != INBOX

    async def _watch(self, opened: _Open) -> None:
        """Ends the channel with its parent, its time or the approval of what it carries, and tells
        the API when it ended."""
        ended = asyncio.ensure_future(opened.channel.wait())
        reason = REASON_IDLE
        try:
            while not ended.done():
                await asyncio.wait((ended,), timeout=self._settings.tick_seconds)
                if ended.done():
                    break
                if self._revoked(opened):
                    reason = REASON_REVOKED
                    # Forgotten, not cut: another channel does not take it.
                    self._current = None
                elif self._monotonic() >= opened.deadline:
                    reason = REASON_LIFETIME
                elif self._parent_alive(opened.parent):
                    continue
                opened.channel.stop()
                await ended
            if not self._parent_alive(opened.parent):
                reason = REASON_DISCONNECTED
        except Exception as error:
            _log.warning("processo dos arquivos encerrado com falha (%s)", type(error).__name__)
            reason = REASON_FAILED
        finally:
            ended.cancel()
        if self._channel is not opened:
            return  # replaced on purpose
        self._channel = None
        if self._current is not None:
            # Cut: any other transfer may take the turn, and this one comes back with another
            # beginning, from the last good block.
            self._current.since -= self._settings.pick_up_seconds
        if opened.session not in self._closed:
            with contextlib.suppress(TransportError):
                await self._sender.send(self._envelopes.pc_rtc_closed(opened.session, reason))

    def _spawn(self, coroutine: Awaitable[None]) -> None:
        task = asyncio.ensure_future(coroutine)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
