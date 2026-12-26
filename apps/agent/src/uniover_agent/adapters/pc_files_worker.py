"""The process that owns the `files` channel: it moves the bytes of the transfers already accepted.

Modelled on the process of the screen: the agent hands it one offer through the standard input, it
answers with the SDP and ends with the channel, with its time, when nothing comes from the phone or
when the agent closes the pipe. A block of 1 MiB is only written after its SHA-256 matches, and the
last confirmation of a received file only leaves once the file has its final name.

Memory does not grow with the file: at most one block is being put together while another is being
written, and one is being sent. When the disk is slower than the network the loop waits for the
disk, so the phone is held back by the channel itself.
"""

import asyncio
import contextlib
import ctypes
import errno
import hmac
import json
import logging
import os
import sys
from collections import deque
from collections.abc import Callable, Sequence
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import AbstractContextManager
from dataclasses import asdict, dataclass
from pathlib import Path
from threading import Thread
from time import monotonic
from typing import Any, Final, Protocol
from uuid import UUID

from uniover_agent.adapters.installation import installation_base
from uniover_agent.adapters.pc_direct_aiortc import (
    create_local_answer,
    load_aiortc,
    prepare_offer,
    remote_is_lan,
)
from uniover_agent.adapters.pc_files_changes import recycle_file
from uniover_agent.adapters.pc_files_store import Limits, PcFilesStore, open_inbox, open_root
from uniover_agent.adapters.pc_screen_job import ScreenJob
from uniover_agent.adapters.process import exec_hidden
from uniover_agent.config import agent_source_dir
from uniover_agent.core.pc.files.frames import (
    ABORT,
    ACK,
    BLOCK_BYTES,
    END,
    MAX_MESSAGE,
    Block,
    BlockReceiver,
    Frame,
    abort,
    ack,
    block_frames,
    parse,
)
from uniover_agent.core.pc.files.messages import SCOPE_FILES
from uniover_agent.core.pc.files.paths import FileRefusedError
from uniover_agent.core.pc.files.transfer import INBOX, FileStore, Job, OnEnd, finish
from uniover_agent.core.pc.lan import ExtraRanges, parse_extra_range
from uniover_agent.ports.pc_direct import DirectUnavailable

_log = logging.getLogger(__name__)

_BELOW_NORMAL_PRIORITY_CLASS: Final = 0x4000
START_SECONDS: Final = 10.0
MAX_LINE_BYTES: Final = 128 * 1024
MAX_AUTH_CHARS: Final = 4096
# Messages waiting in the channel before the next one, as in the screen.
MAX_BUFFERED: Final = 4 * MAX_MESSAGE
# Blocks sent and not confirmed yet: the phone also has to keep up.
WINDOW_BYTES: Final = 8 * BLOCK_BYTES
# The same block refused this many times in a row ends the transfer.
MAX_REFUSALS: Final = 5
ENDED_REMEMBERED: Final = 16


class OpenedFile(Protocol):
    @property
    def size(self) -> int: ...
    @property
    def stamp(self) -> int: ...

    def block(self, offset: int) -> tuple[bytes, bytes]: ...


class TransferStore(FileStore, Protocol):
    def write(self, transfer: str, size: int, offset: int, data: bytes, digest: bytes) -> int: ...

    def read(self, path: Sequence[str]) -> AbstractContextManager[OpenedFile]: ...


def runs_privileged() -> bool:
    """Whether this process is elevated or the system account: files are never served then."""
    return bool(ctypes.windll.shell32.IsUserAnAdmin())


def open_own_inbox(limits: Limits) -> PcFilesStore:
    """The inbox of this user, with the folders of the agent itself out of reach."""
    return open_inbox(limits, own_folders(), recycle_file)


def own_folders() -> tuple[Path, Path]:
    """Where the agent itself lives: never inside a root."""
    return installation_base(), agent_source_dir()


class OwnRoots:
    """The stores of the allowed roots, each one opened by its id when it is first used. The path
    never comes in a message: only the ids this process may serve do."""

    def __init__(self, allowed: Sequence[str], limits: Limits) -> None:
        self._allowed = frozenset(allowed)
        self._limits = limits
        self._opened: dict[str, TransferStore] = {}

    def __call__(self, identifier: str) -> TransferStore:
        if identifier not in self._allowed:
            raise FileRefusedError("missing")
        if identifier not in self._opened:
            self._opened[identifier] = (
                open_own_inbox(self._limits)
                if identifier == INBOX
                else open_root(identifier, self._limits, own_folders(), recycle_file)
            )
        return self._opened[identifier]


@dataclass(frozen=True, slots=True)
class WorkerOffer:
    sdp: str
    token: str
    token_ttl: float
    lifetime: float
    idle: float
    extra_ranges: tuple[str, ...]
    limits: Limits
    job: Job
    roots: tuple[str, ...] = (INBOX,)

    @classmethod
    def parse(cls, line: bytes) -> WorkerOffer:
        data = json.loads(line)
        limits, job = Limits(**data.pop("limits")), Job.from_wire(data.pop("job"))
        ranges, roots = tuple(data.pop("extra_ranges")), tuple(data.pop("roots"))
        return cls(**data, extra_ranges=ranges, roots=roots, limits=limits, job=job)


def _reason(error: Exception) -> str:
    """The fixed code of a failure; never its text, which may hold a path."""
    if isinstance(error, FileRefusedError):
        return error.reason
    if isinstance(error, OSError) and error.errno == errno.ENOSPC:
        return "no_space"
    return "failed"


class FilesSession:
    """The `files` channel of one offer and the transfer that is open in it."""

    def __init__(
        self,
        offer: WorkerOffer,
        store_of: Callable[[str], TransferStore],
        reply: Callable[[dict[str, Any]], None],
    ) -> None:
        started = monotonic()
        # Only called in the thread of the disk.
        self._store_of = store_of
        self._reply = reply
        self._token = offer.token
        self._auth_deadline = started + offer.token_ttl
        self._deadline = started + offer.lifetime
        self._idle = offer.idle
        self._last_rx = started
        # Checked again here, as in the screen: the agent already refused a bad range.
        self._extra_ranges: ExtraRanges = tuple(
            net for net in map(parse_extra_range, offer.extra_ranges) if net is not None
        )
        self._ready = asyncio.Event()  # the phone proved who it is
        self._peer: Any = None
        self._channel: Any = None
        self.closed = asyncio.Event()
        self._buffer_low = asyncio.Event()
        # One thread: what touches the disk happens in order.
        self._disk = ThreadPoolExecutor(max_workers=1, thread_name_prefix="uniover-files")
        self._job: Job | None = offer.job
        self._id = UUID(offer.job.transfer).bytes
        # What may still be on the way of transfers that ended here is ignored.
        self._ended: deque[bytes] = deque(maxlen=ENDED_REMEMBERED)
        self._leaving = False
        self._refusals = 0
        self._receiver: BlockReceiver | None = None
        self._writing: Future[int] | None = None
        self._sending: asyncio.Task[None] | None = None
        self._confirmed = self._sent = 0
        self._rewind = False
        self._progress = asyncio.Event()

    # ---- the channel --------------------------------------------------------------------------

    async def answer(self, sdp: str) -> str:
        prepared = prepare_offer(sdp, self._extra_ranges)
        aiortc = await load_aiortc()
        self._peer = peer = aiortc.RTCPeerConnection(aiortc.RTCConfiguration(iceServers=[]))
        peer.on("connectionstatechange", self._on_state)
        peer.on("datachannel", self.adopt)
        await peer.setRemoteDescription(aiortc.RTCSessionDescription(sdp=prepared, type="offer"))
        return await create_local_answer(peer, self._extra_ranges)

    def _on_state(self) -> None:
        state = self._peer.connectionState
        if state in {"closed", "failed", "disconnected"} or (
            state == "connected" and not remote_is_lan(self._peer, self._extra_ranges)
        ):
            self.closed.set()

    def adopt(self, channel: Any) -> None:
        if (
            self._channel is not None
            or channel.label != SCOPE_FILES
            or not channel.ordered
            or channel.maxRetransmits is not None
            or channel.maxPacketLifeTime is not None
        ):
            channel.close()
            return
        self._channel = channel
        channel.on("message", self.on_message)
        channel.on("close", self.closed.set)
        channel.on("bufferedamountlow", self._buffer_low.set)

    def on_message(self, message: str | bytes) -> None:
        if self.closed.is_set():
            return
        self._last_rx = monotonic()
        try:
            if not self._ready.is_set():
                self._authenticate(message)
            elif isinstance(message, bytes):
                self._on_frame(parse(message))
            else:
                raise ValueError
        except ValueError, RecursionError:
            self.closed.set()

    def _authenticate(self, message: str | bytes) -> None:
        if not isinstance(message, str) or len(message) > MAX_AUTH_CHARS:
            raise ValueError
        data = json.loads(message)
        token = data.get("token") if isinstance(data, dict) and data.get("k") == "auth" else None
        if (
            not isinstance(token, str)
            or not token.isascii()
            or not hmac.compare_digest(self._token, token)
            or monotonic() >= self._auth_deadline
            or not remote_is_lan(self._peer, self._extra_ranges)
        ):
            raise ValueError
        self._ready.set()
        self._token = ""
        self._begin()

    def _on_frame(self, frame: Frame) -> None:
        job = self._job
        if self._leaving:
            return
        if job is None or frame.transfer != self._id:
            if frame.transfer not in self._ended:
                raise ValueError
            return
        if frame.flags == ABORT:
            self._finish(whole=False)
        elif frame.flags == ACK:
            self._on_ack(job, frame.offset)
        else:
            self._on_data(job, frame)

    def _send(self, data: bytes) -> None:
        # The state may change before the event of the closing arrives.
        if self._channel.readyState == "open":
            self._channel.send(data)
        else:
            self.closed.set()

    async def _wait_buffer(self) -> None:
        self._channel.bufferedAmountLowThreshold = MAX_BUFFERED - 1
        while self._channel.bufferedAmount >= MAX_BUFFERED and not self.closed.is_set():
            self._buffer_low.clear()
            await self._buffer_low.wait()

    # ---- the transfer -------------------------------------------------------------------------

    def _begin(self) -> None:
        job = self._job
        if job is None or not self._ready.is_set():
            return
        self._refusals = 0
        if job.kind == "put":
            self._receiver = BlockReceiver(job.size, job.offset)
        else:
            self._confirmed = self._sent = job.offset
            self._rewind = False
            self._sending = asyncio.create_task(self._send_file(job))

    def _finish(self, *, whole: bool) -> None:
        """The transfer leaves the channel, which stays for the next one."""
        job, self._job, self._receiver = self._job, None, None
        if job is None:
            return
        self._ended.append(self._id)
        if self._sending is not None and self._sending is not asyncio.current_task():
            self._sending.cancel()
        self._reply({"k": "end", "transfer": job.transfer, "whole": whole})

    def _abort(self, reason: str) -> None:
        _log.info("troca de arquivo interrompida (%s)", reason)
        self._send(abort(self._id, reason))
        self._finish(whole=False)

    async def open(self, job: Job) -> None:
        await self._leave()
        self._job, self._id = job, UUID(job.transfer).bytes
        # The same transfer may come back through the same channel.
        with contextlib.suppress(ValueError):
            self._ended.remove(self._id)
        self._last_rx = monotonic()
        self._begin()

    async def drop(self, transfer: str) -> None:
        await self._leave()
        self._reply({"k": "dropped", "transfer": transfer})

    async def _leave(self) -> None:
        """Waits for what is still in the disk: after this no file is open here. A last block that
        was being written still counts."""
        self._leaving = True
        if self._sending is not None:
            self._sending.cancel()
            await asyncio.gather(self._sending, return_exceptions=True)
            self._sending = None
        await asyncio.get_running_loop().run_in_executor(self._disk, lambda: None)
        self._settle()
        self._finish(whole=False)
        self._writing, self._leaving = None, False

    def _refused_again(self) -> bool:
        self._refusals += 1
        if self._refusals < MAX_REFUSALS:
            return False
        self._abort("corrupt")
        return True

    # ---- from the phone -----------------------------------------------------------------------

    def _on_data(self, job: Job, frame: Frame) -> None:
        if self._receiver is None:
            raise ValueError
        if frame.flags == END:
            # The block before has to be in the disk: this wait is what holds the phone back.
            self._settle()
            if self._job is not job:
                return
        block = self._receiver.feed(frame)
        if block is None:
            return
        loop = asyncio.get_running_loop()
        self._writing = writing = self._disk.submit(self._write, job, block)

        def written(_: Future[int]) -> None:
            with contextlib.suppress(RuntimeError):  # the loop is gone: nobody waits for it
                loop.call_soon_threadsafe(self._settle, writing)

        writing.add_done_callback(written)

    def _write(self, job: Job, block: Block) -> int:
        store = self._store_of(job.root)
        offset = store.write(job.transfer, job.size, *block)
        if offset == job.size:
            finish(store, job)
        return offset

    def _settle(self, only: Future[int] | None = None) -> None:
        """Tells the phone about the block that was being written."""
        writing, job = self._writing, self._job
        if writing is None or job is None or only not in {None, writing}:
            return
        self._writing = None
        try:
            offset = writing.result()
        except Exception as error:
            reason = _reason(error)
            if reason != "corrupt":
                self._abort(reason)
            elif self._receiver is not None and not self._refused_again():
                self._send(ack(self._id, self._receiver.restart()))
            return
        self._refusals = 0
        if offset == job.size:
            # First the agent: the phone may begin the next one as soon as it hears this.
            self._finish(whole=True)
        self._send(ack(self._id, offset))

    # ---- to the phone -------------------------------------------------------------------------

    def _on_ack(self, job: Job, offset: int) -> None:
        aligned = offset % BLOCK_BYTES == 0 or offset == job.size
        if job.kind != "get" or not aligned or not self._confirmed <= offset <= self._sent:
            raise ValueError
        if offset > self._confirmed:
            self._confirmed, self._refusals = offset, 0
        elif self._refused_again():
            return
        else:
            self._rewind = True
        if offset == job.size:
            self._finish(whole=True)
        self._progress.set()

    async def _send_file(self, job: Job) -> None:
        opened = contextlib.ExitStack()

        def open_file() -> OpenedFile:
            return opened.enter_context(self._store_of(job.root).read(job.path))

        opening = self._disk.submit(open_file)

        def close() -> None:
            # In the same thread, after a reading that was still going on.
            opened.close()

        try:
            file = await asyncio.wrap_future(opening)
            if (file.size, file.stamp) != (job.size, job.stamp):
                raise FileRefusedError("changed")
            await self._send_blocks(job, file)
        except Exception as error:
            self._abort(_reason(error))
        finally:
            self._disk.submit(close)

    async def _send_blocks(self, job: Job, file: OpenedFile) -> None:
        loop = asyncio.get_running_loop()
        position = job.offset
        while self._confirmed < job.size and not self.closed.is_set():
            if self._rewind:
                position, self._rewind = self._confirmed, False
            if position >= job.size or position - self._confirmed >= WINDOW_BYTES:
                self._progress.clear()
                await self._progress.wait()
                continue
            data, digest = await loop.run_in_executor(self._disk, file.block, position)
            for message in block_frames(self._id, Block(position, data, digest)):
                await self._wait_buffer()
                if self._rewind or self.closed.is_set():
                    break
                self._send(message)
            else:
                position += len(data)
                self._sent = max(self._sent, position)

    # ---- the life of the process --------------------------------------------------------------

    async def _watch(self) -> None:
        """Nobody proved to be the phone in time, or nothing comes from it any more."""
        with contextlib.suppress(TimeoutError):
            async with asyncio.timeout_at(min(self._auth_deadline, self._deadline)):
                await self._ready.wait()
        while self._ready.is_set():
            left = min(self._last_rx + self._idle, self._deadline) - monotonic()
            if left <= 0:
                return
            await asyncio.sleep(left)

    async def _obey(self, commands: asyncio.Queue[dict[str, Any]]) -> None:
        while True:
            command = await commands.get()
            if command["k"] == "open":
                await self.open(Job.from_wire(command["job"]))
            elif command["k"] == "drop":
                await self.drop(command["transfer"])

    async def run(
        self, sdp: str, commands: asyncio.Queue[dict[str, Any]], pipe_closed: asyncio.Event
    ) -> None:
        tasks: list[asyncio.Task[Any]] = []
        try:
            self._reply({"sdp": await self.answer(sdp)})
            tasks = [
                asyncio.create_task(coroutine)
                for coroutine in (
                    self._watch(),
                    self._obey(commands),
                    self.closed.wait(),
                    pipe_closed.wait(),
                )
            ]
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        finally:
            self.closed.set()
            if self._sending is not None:
                tasks.append(self._sending)
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            await asyncio.to_thread(self._disk.shutdown)
            if self._peer is not None:
                await self._peer.close()


# ---- the process ------------------------------------------------------------------------------


def _read_lines(loop: asyncio.AbstractEventLoop, take: Callable[[bytes | None], None]) -> None:
    """The lines of the agent, in a daemon thread; `None` when it closed the pipe."""

    def give(line: bytes | None) -> None:
        with contextlib.suppress(RuntimeError):  # the loop is gone
            loop.call_soon_threadsafe(take, line)

    # The raw descriptor: a buffered read would hold the interpreter at the exit.
    buffer = bytearray()
    with contextlib.suppress(OSError):
        while len(buffer) <= MAX_LINE_BYTES and (chunk := os.read(sys.stdin.fileno(), 4096)):
            buffer += chunk
            *lines, rest = buffer.split(b"\n")
            for line in lines:
                give(bytes(line))
            buffer = bytearray(rest)
    give(None)


async def _run_worker(reply: Callable[[dict[str, Any]], None]) -> None:
    loop = asyncio.get_running_loop()
    first: asyncio.Future[bytes | None] = loop.create_future()
    commands: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
    pipe_closed = asyncio.Event()

    def take(line: bytes | None) -> None:
        if not first.done():
            first.set_result(line)
        if line is None:
            pipe_closed.set()
        elif first.result() is not line:
            commands.put_nowait(json.loads(line))

    Thread(target=_read_lines, args=(loop, take), daemon=True).start()
    async with asyncio.timeout(START_SECONDS):
        line = await first
    if line is None:
        return
    if runs_privileged():
        reply({"error": "privileged"})
        return
    offer = WorkerOffer.parse(line)
    store_of = OwnRoots(offer.roots, offer.limits)
    # Before the answer: a root that cannot be served refuses the offer.
    await asyncio.to_thread(store_of, offer.job.root)
    await FilesSession(offer, store_of, reply).run(offer.sdp, commands, pipe_closed)


async def main() -> None:
    def reply(data: dict[str, Any]) -> None:
        print(json.dumps(data), flush=True)

    try:
        await _run_worker(reply)
    except Exception as error:
        with contextlib.suppress(OSError):
            reply({"error": type(error).__name__})
        raise SystemExit(1) from None


# ---- the side of the agent ----------------------------------------------------------------------


class FilesProcess:
    """The worker as the agent sees it (`FilesChannel`): one process for each offer."""

    def __init__(
        self,
        on_end: OnEnd,
        *,
        limits: Limits,
        idle_seconds: float,
        extra_ranges: ExtraRanges = (),
        roots: Sequence[str] = (INBOX,),
    ) -> None:
        self._on_end = on_end
        self._limits = limits
        self._idle = idle_seconds
        self._extra_ranges = extra_ranges
        self._roots = tuple(roots)
        self._process: asyncio.subprocess.Process | None = None
        self._life: ScreenJob | None = None
        self._reading: asyncio.Task[None] | None = None
        self._dropped: dict[str, asyncio.Event] = {}
        self._stopped = False

    async def accept_offer(
        self, sdp: str, token: str, ttl_seconds: int, lifetime_seconds: int, job: Job
    ) -> str:
        self._process = process = await exec_hidden(
            sys.executable,
            "-B",
            "-m",
            "uniover_agent.adapters.pc_files_worker",
            creationflags=_BELOW_NORMAL_PRIORITY_CLASS,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        try:
            # The process never outlives the agent, not even when the agent is killed.
            self._life = ScreenJob(process.pid)
            if self._stopped:
                raise DirectUnavailable("files worker stopped")
            await self._tell(
                {
                    "sdp": sdp,
                    "token": token,
                    "token_ttl": ttl_seconds,
                    "lifetime": lifetime_seconds,
                    "idle": self._idle,
                    "extra_ranges": [str(net) for net in self._extra_ranges],
                    "limits": asdict(self._limits),
                    "job": job.to_wire(),
                    "roots": self._roots,
                }
            )
            answer = await self._hear()
            if not isinstance(answer.get("sdp"), str):
                # A fixed code or the name of an exception, never its text.
                _log.warning("processo dos arquivos recusou a oferta (%s)", answer.get("error"))
                raise DirectUnavailable("files worker refused")
        except BaseException:
            self.stop()
            raise
        self._reading = asyncio.create_task(self._listen())
        return str(answer["sdp"])

    async def _tell(self, message: dict[str, Any]) -> None:
        process = self._process
        if self._stopped or process is None or process.stdin is None:
            raise BrokenPipeError
        process.stdin.write(json.dumps(message).encode("ascii") + b"\n")
        await process.stdin.drain()

    async def _hear(self) -> dict[str, Any]:
        """The next line of the worker; empty when it is gone."""
        process = self._process
        line = await process.stdout.readline() if process and process.stdout else b""
        data = json.loads(line) if line else {}
        return data if isinstance(data, dict) else {}

    async def _listen(self) -> None:
        try:
            while data := await self._hear():
                if data.get("k") == "end":
                    self._on_end(str(data["transfer"]), data["whole"] is True)
                elif data.get("k") == "dropped":
                    self._waiter(str(data["transfer"])).set()
                elif "error" in data:
                    _log.warning("processo dos arquivos falhou (%s)", data["error"])
        finally:
            # Gone: nothing in it touches a file any more.
            if self._process is not None:
                await self._process.wait()
            for waiter in self._dropped.values():
                waiter.set()

    def _waiter(self, transfer: str) -> asyncio.Event:
        return self._dropped.setdefault(transfer, asyncio.Event())

    async def open(self, job: Job) -> None:
        await self._tell({"k": "open", "job": job.to_wire()})

    async def drop(self, transfer: str) -> None:
        waiter = self._waiter(transfer)
        waiter.clear()
        await self._tell({"k": "drop", "transfer": transfer})
        await waiter.wait()
        self._dropped.pop(transfer, None)

    def stop(self) -> None:
        self._stopped = True
        if self._life is not None:
            self._life.close()
            self._life = None
        process = self._process
        if process is not None:
            if process.stdin is not None:
                process.stdin.close()
            with contextlib.suppress(ProcessLookupError):
                process.terminate()

    async def wait(self) -> None:
        if self._process is not None:
            await self._process.wait()
        if self._reading is not None:
            await asyncio.wait((self._reading,))


if __name__ == "__main__":
    asyncio.run(main())
