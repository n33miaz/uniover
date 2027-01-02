"""Both ends of the files channel for the worker tests, with the real `aiortc` only on loopback."""

import asyncio
import contextlib
import hashlib
import json
import uuid
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import pc_direct_aiortc
from uniover_agent.adapters.pc_files_store import BLOCK_BYTES, Limits
from uniover_agent.adapters.pc_files_worker import FilesSession, WorkerOffer
from uniover_agent.core.pc import lan
from uniover_agent.core.pc.files.frames import (
    Block,
    BlockReceiver,
    Frame,
    ack,
    block_frames,
    parse,
)
from uniover_agent.core.pc.files.transfer import Job

from .support_files import FolderStore

TOKEN = "bilhete-de-teste"
WAIT = 20
FIRST, SECOND = str(uuid.uuid4()), str(uuid.uuid4())


@pytest.fixture(autouse=True)
def loopback_only(monkeypatch: pytest.MonkeyPatch) -> None:
    if "aiortc" not in pc_direct_aiortc._loaded:
        pc_direct_aiortc._loaded["aiortc"] = pc_direct_aiortc._import_aiortc()
    monkeypatch.setattr("aioice.ice.get_host_addresses", lambda **_: ["127.0.0.1"])
    monkeypatch.setattr(lan, "ALLOW_LOOPBACK", True)


@pytest.fixture
def store(tmp_path: Path) -> FolderStore:
    root = tmp_path / "inbox"
    root.mkdir()
    return FolderStore(root)


def raw_id(transfer: str) -> bytes:
    return uuid.UUID(transfer).bytes


def put_job(
    data: bytes,
    offset: int = 0,
    *,
    transfer: str = FIRST,
    name: str = "a.bin",
    size: int | None = None,
) -> Job:
    return Job(transfer, "put", (name,), len(data) if size is None else size, offset)


def get_job(store: FolderStore, name: str = "a.bin", offset: int = 0) -> Job:
    size, stamp = store.state([name])
    return Job(FIRST, "get", (name,), size, offset, stamp=stamp)


def worker_offer(job: Job, sdp: str = "", **changes: Any) -> WorkerOffer:
    fields: dict[str, Any] = {
        "token_ttl": 30,
        "lifetime": 60,
        "idle": 30,
        "extra_ranges": (),
        "limits": Limits(),
    }
    return WorkerOffer(sdp=sdp, token=TOKEN, job=job, **(fields | changes))


class Phone:
    """The other end of the channel."""

    def __init__(self, label: str = "files") -> None:
        aiortc = pc_direct_aiortc._loaded["aiortc"]
        self.aiortc = aiortc
        self.connection = aiortc.RTCPeerConnection(aiortc.RTCConfiguration(iceServers=[]))
        self.channel = self.connection.createDataChannel(label, ordered=True)
        self.opened, self.closed = asyncio.Event(), asyncio.Event()
        self.frames: asyncio.Queue[Frame] = asyncio.Queue()
        self.channel.on("open", self.opened.set)
        self.channel.on("close", self.closed.set)
        self.channel.on("message", lambda message: self.frames.put_nowait(parse(message)))

    async def connect(self, answer: Callable[[str], Any]) -> None:
        await self.connection.setLocalDescription(await self.connection.createOffer())
        sdp = await answer(self.connection.localDescription.sdp)
        await self.connection.setRemoteDescription(
            self.aiortc.RTCSessionDescription(sdp=sdp, type="answer")
        )
        await asyncio.wait_for(self.opened.wait(), WAIT)

    def auth(self, token: str = TOKEN) -> None:
        self.channel.send(json.dumps({"k": "auth", "token": token}))

    async def frame(self) -> Frame:
        return await asyncio.wait_for(self.frames.get(), WAIT)

    async def send_block(self, data: bytes, offset: int, transfer: str = FIRST) -> None:
        piece = data[offset : offset + BLOCK_BYTES]
        block = Block(offset, piece, hashlib.sha256(piece).digest())
        for message in block_frames(raw_id(transfer), block):
            self.channel.send(message)
            while self.channel.bufferedAmount > 256 * 1024:  # noqa: ASYNC110 - a real channel
                await asyncio.sleep(0.001)

    async def receive(self, size: int, offset: int = 0) -> bytes:
        """The rest of a file, confirming each good block."""
        receiver, data = BlockReceiver(size, offset), bytearray()
        while offset < size:
            block = receiver.feed(await self.frame())
            if block is not None:
                assert hashlib.sha256(block.data).digest() == block.digest
                data += block.data
                offset += len(block.data)
                self.channel.send(ack(raw_id(FIRST), offset))
        return bytes(data)


class Lab:
    def __init__(self, session: FilesSession, phone: Phone) -> None:
        self.session = session
        self.phone = phone
        self.commands: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self.pipe_closed = asyncio.Event()
        self.replies: list[dict[str, Any]] = []
        self.running: asyncio.Task[None] | None = None

    def ends(self) -> list[tuple[str, bool]]:
        return [(r["transfer"], r["whole"]) for r in self.replies if r.get("k") == "end"]

    async def ended(self) -> None:
        assert self.running is not None
        await asyncio.wait_for(asyncio.shield(self.running), WAIT)


@contextlib.asynccontextmanager
async def running(
    store: FolderStore, job: Job, *, auth: bool = True, label: str = "files", **changes: Any
) -> AsyncIterator[Lab]:
    if job.kind == "put":
        store.part(job.transfer).touch()  # what the beginning in the agent leaves
    replies: list[dict[str, Any]] = []
    session = FilesSession(worker_offer(job, **changes), lambda _: store, replies.append)
    lab = Lab(session, Phone(label))
    lab.replies = replies

    async def answer(sdp: str) -> str:
        lab.running = asyncio.create_task(session.run(sdp, lab.commands, lab.pipe_closed))
        await until(lambda: bool(replies))
        return str(replies[0]["sdp"])

    try:
        await lab.phone.connect(answer)
        if auth:
            lab.phone.auth()
        yield lab
    finally:
        lab.pipe_closed.set()
        with contextlib.suppress(Exception):
            await lab.ended()
        await lab.phone.connection.close()
    assert store.open_files == 0


async def until(condition: Callable[[], bool]) -> None:
    async with asyncio.timeout(WAIT):
        while not condition():  # noqa: ASYNC110 - the state of a real channel, with a limit
            await asyncio.sleep(0.001)
