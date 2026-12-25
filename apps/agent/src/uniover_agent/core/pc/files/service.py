"""Files between the phone and the PC: what the API asks, one transfer at a time.

The API only carries the questions and the beginnings; the bytes go through the `files` channel,
owned by a process of its own that only starts for an accepted transfer. The channel hangs from the
direct control channel of the same device and closes with it. Every command got here past the
approval of the device for files (see `PcLane`), and the offer of the channel asks for it again. No
name, path or content of a file reaches the log or an error: only fixed codes.
"""

import asyncio
import contextlib
import logging
import time
import uuid
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, replace
from typing import Any, Final

from uniover_agent.core.domain import Command, CommandResult, ResultStatus
from uniover_agent.core.handle_command import Handler
from uniover_agent.core.pc.devices import (
    DEVICE_DENIED,
    DEVICE_PENDING,
    DEVICE_UNKNOWN,
    DeviceApprovals,
    DeviceDecision,
)
from uniover_agent.core.pc.direct import (
    PEER_CLOSE_TIMEOUT_SECONDS,
    REASON_DISCONNECTED,
    REASON_FAILED,
    REASON_IDLE,
    REASON_LIFETIME,
    REFUSED_CLOSED,
    REFUSED_FAILED,
    REFUSED_UNAVAILABLE,
)
from uniover_agent.core.pc.direct_messages import CLOSE_TYPE, OFFER_TYPE, SCOPE_PC
from uniover_agent.core.pc.direct_protocol import scopes_of
from uniover_agent.core.pc.direct_types import DirectRefused
from uniover_agent.core.pc.files import messages
from uniover_agent.core.pc.files.frames import BLOCK_BYTES
from uniover_agent.core.pc.files.messages import SCOPE_FILES, FilesEnvelopes
from uniover_agent.core.pc.files.paths import FileRefusedError
from uniover_agent.core.pc.files.transfer import (
    INBOX,
    INBOX_LABEL,
    ChannelFactory,
    ControlChannel,
    FilesChannel,
    FileStore,
    Job,
    finish,
)
from uniover_agent.core.pc.peer_proof import proven_peer
from uniover_agent.ports import Sender, TransportError
from uniover_agent.ports.pc_devices import ApprovalScope

_log = logging.getLogger(__name__)

# Transfers and sessions remembered after they end.
MAX_REMEMBERED: Final = 64
_REFUSED_DEVICE: Final = {
    DeviceDecision.DENIED: DEVICE_DENIED,
    DeviceDecision.UNKNOWN: DEVICE_UNKNOWN,
}


@dataclass(frozen=True, slots=True)
class FilesSettings:
    # How long an accepted transfer keeps its turn while the phone has not opened the channel.
    pick_up_seconds: float = 30.0
    max_lifetime_seconds: float = 900.0
    accept_timeout_seconds: float = 12.0
    tick_seconds: float = 0.5
    # On: the answer of the owner belongs to the key the phone proves to hold, as in the control.
    bind_to_key: bool = False


@dataclass(slots=True)
class _Current:
    job: Job
    device: str | None
    since: float


@dataclass(slots=True)
class _Open:
    session: str
    parent: str
    channel: FilesChannel
    deadline: float


class _Remembered[T](OrderedDict[str, T]):
    """The newest `MAX_REMEMBERED` entries."""

    def note(self, key: str, value: T) -> None:
        self.pop(key, None)
        self[key] = value
        while len(self) > MAX_REMEMBERED:
            self.popitem(last=False)


def _own_id(value: object) -> str:
    """The id in the one spelling the names of the parts use."""
    return str(uuid.UUID(str(value)))


def _refused(command: Command, code: str) -> CommandResult:
    return CommandResult(command.id, ResultStatus.REJECTED, "pedido de arquivo recusado", code)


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
        self._store: FileStore | None = None
        self._current: _Current | None = None
        self._channel: _Open | None = None
        # The device of the control channel the API opened last (its session, the device).
        self._controller: tuple[str, str | None] | None = None
        self._received: _Remembered[tuple[int, str | None]] = _Remembered()
        self._fetched: _Remembered[tuple[tuple[str, ...], int, int]] = _Remembered()
        self._closed: _Remembered[None] = _Remembered()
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
                messages.CHANGE: self._change,
                OFFER_TYPE: self._offers(handlers[OFFER_TYPE]),
                CLOSE_TYPE: self._closings(handlers[CLOSE_TYPE]),
            }
        )

    async def aclose(self) -> None:
        """The agent is ending."""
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
            except Exception as error:
                _log.warning("pedido de arquivo falhou (%s)", type(error).__name__)
                return CommandResult(
                    command.id, ResultStatus.FAILED, "o pedido de arquivo falhou", "failed"
                )
            return CommandResult(command.id, ResultStatus.OK)

        return handle

    async def _change(self, command: Command) -> CommandResult:
        return _refused(command, "unsupported")

    async def _files(self) -> FileStore:
        if self._store is None:
            self._store = await asyncio.to_thread(self._open_store)
        return self._store

    @staticmethod
    def _path(folder: dict[str, Any]) -> tuple[str, ...]:
        if folder["root"] != INBOX:
            raise FileRefusedError("missing")
        return tuple(folder["path"])

    async def _roots(self, command: Command) -> None:
        await self._files()
        await self._sender.send(self._envelopes.files_roots([(INBOX, INBOX_LABEL)], command.id))

    async def _list(self, command: Command) -> None:
        body = command.body
        after, path = int(body.get("cursor", "0")), self._path(body["folder"])
        if after < 0:
            raise ValueError("cursor")
        store = await self._files()
        page = await asyncio.to_thread(
            store.list, path, after, recent=body.get("order") == "recent"
        )
        await self._sender.send(
            self._envelopes.files_list(body["folder"], page.entries, after, page.next, command.id)
        )

    async def _put_begin(self, command: Command) -> None:
        body = command.body
        transfer, size = _own_id(body["transferId"]), int(body["size"])
        path = (*self._path(body["folder"]), body["name"])
        async with self._turn:
            whole = (size, command.device_id)
            if self._received.get(transfer) != whole:
                await self._take_turn(transfer, command.device_id)
            # Also if it ended just now: when the phone did not hear that the file arrived, it is
            # not received twice.
            if self._received.get(transfer) == whole:
                offset = size
            else:
                job = Job(transfer, "put", path, size, 0, body.get("conflict", "rename"))
                offset = await self._start_put(job, command)
            await self._sender.send(
                self._envelopes.files_put_ready(body["transferId"], offset, command.id)
            )

    async def _start_put(self, job: Job, command: Command) -> int:
        store = await self._files()
        await asyncio.to_thread(store.clean_parts)
        if job.conflict == "refuse" and await asyncio.to_thread(store.taken, job.path):
            raise FileRefusedError("exists")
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
            await asyncio.to_thread(finish, store, job)
            self._received.note(job.transfer, (job.size, command.device_id))
        else:
            await self._start(replace(job, offset=offset), command.device_id)
        return offset

    async def _get_begin(self, command: Command) -> None:
        body = command.body
        transfer, offset = _own_id(body["transferId"]), int(body["offset"])
        path = (*self._path(body["folder"]), body["name"])
        async with self._turn:
            await self._take_turn(transfer, command.device_id)
            store = await self._files()
            size, stamp = await asyncio.to_thread(store.state, path)
            same = self._fetched.get(transfer) == (path, size, stamp)
            whole = offset == size or (offset < size and offset % BLOCK_BYTES == 0)
            if not (same and whole):
                offset = 0
            self._fetched.note(transfer, (path, size, stamp))
            if offset < size:
                await self._start(
                    Job(transfer, "get", path, size, offset, stamp=stamp), command.device_id
                )
            await self._sender.send(
                self._envelopes.files_get_ready(body["transferId"], size, offset, command.id)
            )

    async def _cancel(self, command: Command) -> None:
        target = _own_id(command.body["targetId"])
        async with self._turn:
            current = self._current
            if current is not None and current.job.transfer == target:
                if current.device != command.device_id:
                    return
                await self._forget_current()
            # Also the part of a transfer that was cut before, or by a restart of the agent.
            store = await self._files()
            await asyncio.to_thread(store.cancel, target)

    # ---- the turn -----------------------------------------------------------------------------

    async def _take_turn(self, transfer: str, device: str | None) -> None:
        """Frees the only place, or refuses (`busy`) while another transfer is using it."""
        current = self._current
        if current is None:
            return
        if current.job.transfer != transfer or current.device != device:
            waiting = self._monotonic() - current.since < self._settings.pick_up_seconds
            if self._channel is not None or waiting:
                raise FileRefusedError("busy")
        await self._forget_current()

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
        if self._controller != (opened.parent, device):
            # Another device: it opens a channel of its own.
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
            self._received.note(transfer, (current.job.size, current.device))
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
        check = (
            self._approvals.check_peer(
                command.device_id, command.device_name, ApprovalScope.CONTROL, proven_peer(sdp)
            )
            if self._settings.bind_to_key
            else self._approvals.check(command.device_id, command.device_name)
        )
        if check is not DeviceDecision.APPROVED:
            raise DirectRefused(_REFUSED_DEVICE.get(check, DEVICE_PENDING))
        if current is None or current.device != command.device_id:
            raise DirectRefused(REFUSED_UNAVAILABLE, "no_transfer")
        return current

    async def _open_channel(self, command: Command, session: str) -> str:
        body, settings = command.body, self._settings
        parent = str(body.get("parentSessionId"))
        current = self._check_offer(command, session, parent)
        if self._channel is not None:
            await self._end_channel(self._channel)
        lifetime = min(int(body["maxLifetimeSeconds"]), int(settings.max_lifetime_seconds))
        channel = self._factory(self._on_end)
        opened = _Open(session, parent, channel, self._monotonic() + lifetime)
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

    async def _watch(self, opened: _Open) -> None:
        """Ends the channel with its parent or its time, and tells the API when it ended."""
        ended = asyncio.ensure_future(opened.channel.wait())
        reason = REASON_IDLE
        try:
            while not ended.done():
                await asyncio.wait((ended,), timeout=self._settings.tick_seconds)
                if ended.done():
                    break
                if self._monotonic() >= opened.deadline:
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
