"""The files worker against the real `aiortc`, both ends in this process and only on loopback."""

import asyncio
import contextlib
import hashlib
import json
import os
import re
import sys
import threading
import tracemalloc
import uuid
from collections.abc import AsyncIterator, Callable
from dataclasses import asdict, replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters import pc_direct_aiortc, pc_files_worker
from uniover_agent.adapters.pc_direct_aiortc import aiortc_installed
from uniover_agent.adapters.pc_files_store import BLOCK_BYTES, Limits
from uniover_agent.adapters.pc_files_worker import (
    MAX_REFUSALS,
    WINDOW_BYTES,
    FilesProcess,
    FilesSession,
    WorkerOffer,
)
from uniover_agent.adapters.process import exec_hidden
from uniover_agent.core.pc import lan
from uniover_agent.core.pc.files.frames import (
    ABORT,
    ACK,
    Block,
    BlockReceiver,
    Frame,
    abort,
    ack,
    block_frames,
    parse,
)
from uniover_agent.core.pc.files.paths import FileRefusedError
from uniover_agent.core.pc.files.transfer import Job
from uniover_agent.ports.pc_direct import DirectUnavailable

from .support_files import FolderStore

pytestmark = pytest.mark.skipif(not aiortc_installed(), reason="aiortc não está instalado")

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


# From the phone


async def test_a_file_from_the_phone_is_confirmed_only_with_its_final_name(
    store: FolderStore,
) -> None:
    data = os.urandom(2 * BLOCK_BYTES + 77)
    async with running(store, put_job(data)) as lab:
        for offset in range(0, len(data), BLOCK_BYTES):
            assert store.names() == []
            await lab.phone.send_block(data, offset)
            frame = await lab.phone.frame()
            assert (frame.flags, frame.offset) == (ACK, min(offset + BLOCK_BYTES, len(data)))
        assert (store.root / "a.bin").read_bytes() == data
        assert lab.ends() == [(FIRST, True)]


async def test_a_whole_file_that_replaces_another_is_left_for_the_agent_to_name(
    store: FolderStore,
) -> None:
    (store.root / "a.bin").write_bytes(b"old")
    async with running(store, replace(put_job(b"new"), conflict="replace")) as lab:
        await lab.phone.send_block(b"new", 0)
        frame = await lab.phone.frame()
        assert (frame.flags, frame.payload) == (ABORT, b"changed")
        assert lab.ends() == [(FIRST, False)]
    assert (store.root / "a.bin").read_bytes() == b"old"
    assert store.part(FIRST).read_bytes() == b"new"


async def test_a_corrupted_block_is_not_written_and_comes_again(store: FolderStore) -> None:
    data = os.urandom(BLOCK_BYTES + 9)
    async with running(store, put_job(data)) as lab:
        wrong = Block(0, data[:BLOCK_BYTES], bytes(32))
        for message in block_frames(raw_id(FIRST), wrong):
            lab.phone.channel.send(message)
        # Already on its way when the refusal arrives.
        await lab.phone.send_block(data, BLOCK_BYTES)
        frame = await lab.phone.frame()
        assert (frame.flags, frame.offset) == (ACK, 0)
        for offset in (0, BLOCK_BYTES):
            await lab.phone.send_block(data, offset)
        assert [(await lab.phone.frame()).offset for _ in range(2)] == [BLOCK_BYTES, len(data)]
        assert (store.root / "a.bin").read_bytes() == data


async def test_a_block_that_never_comes_right_ends_the_transfer(store: FolderStore) -> None:
    async with running(store, put_job(b"abc")) as lab:
        for _ in range(MAX_REFUSALS):
            for message in block_frames(raw_id(FIRST), Block(0, b"abc", bytes(32))):
                lab.phone.channel.send(message)
        frames = [await lab.phone.frame() for _ in range(MAX_REFUSALS)]
        assert [frame.flags for frame in frames] == [ACK] * (MAX_REFUSALS - 1) + [ABORT]
        assert frames[-1].payload == b"corrupt"
        assert store.names() == []


async def test_a_full_disk_in_the_middle_ends_the_transfer_and_leaves_no_file(
    store: FolderStore, caplog: pytest.LogCaptureFixture
) -> None:
    data = os.urandom(2 * BLOCK_BYTES)
    store.disk_full_at = BLOCK_BYTES
    async with running(store, put_job(data)) as lab:
        await lab.phone.send_block(data, 0)
        await lab.phone.send_block(data, BLOCK_BYTES)
        assert (await lab.phone.frame()).offset == BLOCK_BYTES
        frame = await lab.phone.frame()
        assert (frame.flags, frame.payload) == (ABORT, b"no_space")
        assert lab.ends() == [(FIRST, False)]
    assert store.names() == []
    assert store.part(FIRST).stat().st_size == BLOCK_BYTES
    assert "secret" not in caplog.text


async def test_a_channel_lost_in_the_middle_keeps_only_whole_blocks(store: FolderStore) -> None:
    data = os.urandom(2 * BLOCK_BYTES + 5)
    async with running(store, put_job(data)) as lab:
        await lab.phone.send_block(data, 0)
        assert (await lab.phone.frame()).offset == BLOCK_BYTES
        half = Block(BLOCK_BYTES, data[BLOCK_BYTES : 2 * BLOCK_BYTES], bytes(32))
        for message in list(block_frames(raw_id(FIRST), half))[:20]:
            lab.phone.channel.send(message)
        await lab.phone.connection.close()
        await lab.ended()
    assert store.names() == []
    assert store.begin(FIRST, len(data)) == BLOCK_BYTES
    async with running(store, put_job(data, BLOCK_BYTES)) as lab:
        for offset in (BLOCK_BYTES, 2 * BLOCK_BYTES):
            await lab.phone.send_block(data, offset)
            await lab.phone.frame()
    assert (store.root / "a.bin").read_bytes() == data


async def test_a_slow_disk_holds_the_channel_instead_of_filling_the_memory(
    store: FolderStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    data = os.urandom(4 * BLOCK_BYTES)
    released, entered, real = threading.Event(), threading.Event(), store.write

    def slow(*args: Any) -> int:
        entered.set()
        assert released.wait(WAIT)
        return real(*args)

    monkeypatch.setattr(store, "write", slow)
    store.part(FIRST).touch()
    session = FilesSession(worker_offer(put_job(data)), lambda _: store, lambda _: None)
    session._channel = SimpleNamespace(readyState="open", send=lambda _: None)
    session._ready.set()
    session._begin()
    first, second = (
        Block(o, data[o : o + BLOCK_BYTES], hashlib.sha256(data[o : o + BLOCK_BYTES]).digest())
        for o in (0, BLOCK_BYTES)
    )
    for message in block_frames(raw_id(FIRST), first):
        session.on_message(message)
    assert entered.wait(WAIT)
    messages = list(block_frames(raw_id(FIRST), second))
    for message in messages[:-1]:
        session.on_message(message)
    timer = threading.Timer(0.05, released.set)
    timer.start()
    # The end of the second block only goes on after the first one is in the disk.
    session.on_message(messages[-1])
    assert released.is_set()
    await session.drop(FIRST)
    assert store.part(FIRST).stat().st_size == 2 * BLOCK_BYTES
    session._disk.shutdown()


# To the phone


@pytest.mark.parametrize("offset", [0, BLOCK_BYTES])
async def test_a_file_goes_to_the_phone_from_where_it_was(store: FolderStore, offset: int) -> None:
    data = os.urandom(2 * BLOCK_BYTES + 3)
    (store.root / "a.bin").write_bytes(data)
    async with running(store, get_job(store, offset=offset)) as lab:
        assert await lab.phone.receive(len(data), offset) == data[offset:]
        await until(lambda: lab.ends() == [(FIRST, True)])


async def test_a_block_refused_by_the_phone_is_sent_again(store: FolderStore) -> None:
    data = os.urandom(BLOCK_BYTES + 3)
    (store.root / "a.bin").write_bytes(data)
    async with running(store, get_job(store)) as lab:
        receiver, refused, got = BlockReceiver(len(data), 0), False, b""
        while len(got) < len(data):
            block = receiver.feed(await lab.phone.frame())
            if block is None:
                continue
            if not refused:
                refused = True
                lab.phone.channel.send(ack(raw_id(FIRST), receiver.restart()))
                continue
            got += block.data
            lab.phone.channel.send(ack(raw_id(FIRST), len(got)))
        assert got == data


async def test_the_worker_waits_for_a_phone_that_does_not_confirm(store: FolderStore) -> None:
    size = WINDOW_BYTES + 3 * BLOCK_BYTES
    (store.root / "a.bin").write_bytes(bytes(size))
    async with running(store, get_job(store)) as lab:
        await until(lambda: lab.session._sent == WINDOW_BYTES)
        await until(lambda: lab.session._channel.bufferedAmount == 0)
        assert lab.session._sent == WINDOW_BYTES
        assert await lab.phone.receive(size) == bytes(size)


async def test_a_file_that_changes_during_the_fetch_is_interrupted(store: FolderStore) -> None:
    path = store.root / "a.bin"
    path.write_bytes(bytes(BLOCK_BYTES))
    job = get_job(store)
    path.write_bytes(bytes(BLOCK_BYTES + 1))
    async with running(store, job) as lab:
        frame = await lab.phone.frame()
        assert (frame.flags, frame.payload) == (ABORT, b"changed")
        assert lab.ends() == [(FIRST, False)]


# One channel, many transfers


async def test_the_same_channel_serves_the_next_transfer(store: FolderStore) -> None:
    async with running(store, put_job(b"one")) as lab:
        await lab.phone.send_block(b"one", 0)
        assert (await lab.phone.frame()).offset == 3
        job = put_job(b"four", transfer=SECOND, name="b.bin")
        store.part(SECOND).touch()
        lab.commands.put_nowait({"k": "open", "job": json.loads(json.dumps(job.to_wire()))})
        await until(lambda: lab.session._job is not None)
        # Late messages of the one that ended are ignored.
        await lab.phone.send_block(b"one", 0)
        await lab.phone.send_block(b"four", 0, SECOND)
        assert (await lab.phone.frame()).offset == 4
        assert store.names() == ["a.bin", "b.bin"]


@pytest.mark.parametrize("kind", ["put", "get"])
async def test_a_cancelled_transfer_lets_the_file_go(store: FolderStore, kind: str) -> None:
    data = bytes(WINDOW_BYTES + BLOCK_BYTES)
    (store.root / "a.bin").write_bytes(data)
    job = get_job(store) if kind == "get" else put_job(data)
    async with running(store, job) as lab:
        if kind == "put":
            await lab.phone.send_block(data, 0)
        await lab.phone.frame()
        lab.commands.put_nowait({"k": "drop", "transfer": FIRST})
        await until(lambda: {"k": "dropped", "transfer": FIRST} in lab.replies)
        assert store.open_files == 0
        assert lab.ends() == [(FIRST, False)]
        assert not lab.session.closed.is_set()


async def test_the_phone_can_interrupt(store: FolderStore) -> None:
    async with running(store, put_job(b"abc")) as lab:
        lab.phone.channel.send(abort(raw_id(FIRST), "failed"))
        await until(lambda: lab.ends() == [(FIRST, False)])


# Who may use the channel, and for how long


async def test_a_wrong_token_closes_the_channel_and_nothing_is_read(store: FolderStore) -> None:
    (store.root / "a.bin").write_bytes(b"abc")
    async with running(store, get_job(store), auth=False) as lab:
        lab.phone.auth("another")
        await lab.ended()
        await asyncio.wait_for(lab.phone.closed.wait(), WAIT)
        assert lab.phone.frames.empty()


@pytest.mark.parametrize(
    "message",
    [
        b"",
        b"garbage",
        "text",
        ack(raw_id(FIRST), 0),
        next(iter(block_frames(raw_id(SECOND), Block(0, b"abc", bytes(32))))),
        next(iter(block_frames(raw_id(FIRST), Block(0, b"abcd", bytes(32))))),
    ],
    ids=["empty", "garbage", "text", "ack_in_a_put", "another_transfer", "too_long"],
)
async def test_what_the_protocol_does_not_allow_closes_the_channel(
    store: FolderStore, message: str | bytes
) -> None:
    session = FilesSession(worker_offer(put_job(b"abc")), lambda _: store, lambda _: None)
    session._ready.set()
    session._begin()
    session.on_message(message)
    assert session.closed.is_set()
    assert store.names() == []


async def test_only_the_files_channel_is_adopted(store: FolderStore) -> None:
    async with running(store, put_job(b"abc"), auth=False, label="screen") as lab:
        await asyncio.wait_for(lab.phone.closed.wait(), WAIT)
        assert lab.session._channel is None


@pytest.mark.parametrize(
    "changes", [{"idle": 0.2}, {"lifetime": 1.0}], ids=["nobody_asks", "its_time_ended"]
)
async def test_the_worker_ends_by_itself(store: FolderStore, changes: dict[str, Any]) -> None:
    async with running(store, put_job(b"abc"), **changes) as lab:
        await lab.ended()
        assert not lab.pipe_closed.is_set()


async def test_nobody_proving_to_be_the_phone_ends_the_worker(store: FolderStore) -> None:
    async with running(store, put_job(b"abc"), auth=False, token_ttl=1) as lab:
        await lab.ended()


async def test_a_large_file_does_not_make_the_memory_grow(
    store: FolderStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The worker alone, without the other end: the peak is a few blocks for 256 MiB each way."""
    blocks = 256
    data = bytes(BLOCK_BYTES)
    digest = hashlib.sha256(data).digest()
    size = blocks * BLOCK_BYTES
    written = 0

    def write(_transfer: str, _size: int, offset: int, piece: bytes, _digest: bytes) -> int:
        nonlocal written
        written += len(piece)
        return offset + len(piece)

    monkeypatch.setattr(store, "write", write)
    monkeypatch.setattr(store, "finish", lambda *_, **__: "a.bin")
    session = FilesSession(worker_offer(put_job(b"", size=size)), lambda _: store, lambda _: None)
    session._channel = channel = SimpleNamespace(
        readyState="open", bufferedAmount=0, send=lambda _: None
    )
    session._ready.set()
    tracemalloc.start()
    try:
        session._begin()
        for number in range(blocks):
            for message in block_frames(raw_id(FIRST), Block(number * BLOCK_BYTES, data, digest)):
                session.on_message(message)
            await asyncio.sleep(0)
        await until(lambda: session._job is None)
        assert written == size

        with (store.root / "a.bin").open("wb") as file:
            file.truncate(size)
        receiver = BlockReceiver(size, 0)

        def confirm(message: bytes) -> None:
            frame = parse(message)
            if frame.flags != ABORT and (block := receiver.feed(frame)) is not None:
                session.on_message(ack(raw_id(FIRST), block.offset + len(block.data)))

        # The last block counts as sent only after the loop goes on, so it is confirmed later.
        loop = asyncio.get_running_loop()
        channel.send = lambda message: loop.call_soon(confirm, message)
        await session.open(get_job(store))
        await until(lambda: session._job is None)
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
        session._disk.shutdown()
    assert peak < 16 * BLOCK_BYTES


# The process


def test_the_offer_survives_the_pipe() -> None:
    job = Job(FIRST, "get", ("ação.txt",), 3, 0, "replace", 12, "music")
    ranges = ("100.64.0.0/10",)
    offer = worker_offer(job, "v=0", extra_ranges=ranges, roots=("inbox", "music"))
    fields = {name: getattr(offer, name) for name in offer.__slots__}
    line = json.dumps(fields | {"limits": asdict(offer.limits), "job": job.to_wire()})
    assert WorkerOffer.parse(line.encode()) == offer


async def test_an_elevated_worker_refuses_to_start(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(pc_files_worker, "runs_privileged", lambda: True)
    monkeypatch.setattr(pc_files_worker, "open_own_inbox", lambda _: pytest.fail("opened"))

    def lines(loop: asyncio.AbstractEventLoop, take: Callable[[bytes | None], None]) -> None:
        loop.call_soon_threadsafe(take, b"{}")

    monkeypatch.setattr(pc_files_worker, "_read_lines", lines)
    replies: list[dict[str, Any]] = []
    await asyncio.wait_for(pc_files_worker._run_worker(replies.append), WAIT)
    assert replies == [{"error": "privileged"}]


def test_the_worker_opens_only_the_roots_of_its_list_by_the_id(
    monkeypatch: pytest.MonkeyPatch, store: FolderStore
) -> None:
    opened: list[str] = []

    def open_root(identifier: str, _limits: Limits, *_: object) -> FolderStore:
        opened.append(identifier)
        return store

    monkeypatch.setattr(pc_files_worker, "open_root", open_root)
    monkeypatch.setattr(pc_files_worker, "open_own_inbox", lambda _: open_root("inbox", _, ()))
    store_of = pc_files_worker.OwnRoots(("inbox", "documents"), Limits())
    for identifier in ("documents", "inbox", "documents"):
        store_of(identifier)
    for identifier in ("desktop", "C:\\Windows", "..", ""):
        with pytest.raises(FileRefusedError, match="missing"):
            store_of(identifier)
    assert opened == ["documents", "inbox"]


@pytest.mark.parametrize("kind", ["put", "get"])
async def test_a_job_uses_the_store_of_its_root(store: FolderStore, kind: str) -> None:
    (store.root / "a.bin").write_bytes(b"abc")
    store.part(FIRST).touch()
    asked: list[str] = []

    def store_of(identifier: str) -> FolderStore:
        asked.append(identifier)
        if identifier != "documents":
            raise FileRefusedError("missing")
        return store

    sent: list[bytes] = []
    job = replace(get_job(store) if kind == "get" else put_job(b"abc"), root="documents")
    session = FilesSession(worker_offer(job), store_of, lambda _: None)
    session._channel = SimpleNamespace(readyState="open", bufferedAmount=0, send=sent.append)
    session._ready.set()
    for root in ("documents", "music"):
        sent.clear()
        await session.open(replace(job, root=root))
        if kind == "put":
            store.part(FIRST).write_bytes(b"")
            block = Block(0, b"abc", hashlib.sha256(b"abc").digest())
            for message in block_frames(raw_id(FIRST), block):
                session.on_message(message)
        await until(lambda: bool(sent))
        frame = parse(sent[-1])
        assert (frame.flags == ABORT) is (root == "music")
        assert root == "documents" or frame.payload == b"missing"
    await session.drop(FIRST)
    assert set(asked) == {"documents", "music"}
    session._disk.shutdown()


WORKER = """
import json, sys
def say(data): print(json.dumps(data), flush=True)
offer = json.loads(sys.stdin.readline())
if offer["sdp"] == "bad":
    say({"error": "privileged"}); raise SystemExit
say({"sdp": "answer to " + offer["sdp"] + " for " + ",".join(offer["roots"])})
for line in sys.stdin:
    data = json.loads(line)
    if data["k"] == "open":
        say({"k": "end", "transfer": data["job"]["transfer"], "whole": True})
    elif data["transfer"] == "die":
        raise SystemExit
    else:
        say({"k": "dropped", "transfer": data["transfer"]})
"""


@pytest.fixture
def scripted(monkeypatch: pytest.MonkeyPatch) -> None:
    """Another program in the place of the worker, so that only the pipe is under test."""

    async def fake(*args: str, **kwargs: Any) -> asyncio.subprocess.Process:
        assert args[-1] == "uniover_agent.adapters.pc_files_worker"
        if sys.platform != "win32":
            kwargs.pop("creationflags")
        return await exec_hidden(sys.executable, "-c", WORKER, **kwargs)

    monkeypatch.setattr(pc_files_worker, "exec_hidden", fake)
    if sys.platform != "win32":
        monkeypatch.setattr(
            pc_files_worker, "ScreenJob", lambda _pid: SimpleNamespace(close=lambda: None)
        )


async def test_the_agent_talks_to_the_worker_and_outlives_it(scripted: None) -> None:
    ends: list[tuple[str, bool]] = []
    process = FilesProcess(lambda *end: ends.append(end), limits=Limits(), idle_seconds=40)
    async with asyncio.timeout(WAIT):
        assert (
            await process.accept_offer("x", TOKEN, 30, 60, put_job(b"a")) == "answer to x for inbox"
        )
        await process.open(put_job(b"b", transfer=SECOND))
        await process.drop(FIRST)
        assert ends == [(SECOND, True)]
        # It dies with the question open: nobody waits for ever.
        await process.drop("die")
        await process.wait()
        process.stop()


async def test_the_worker_is_told_only_the_ids_of_the_roots(scripted: None) -> None:
    roots = ("inbox", "documents")
    process = FilesProcess(lambda *_: None, limits=Limits(), idle_seconds=40, roots=roots)
    async with asyncio.timeout(WAIT):
        answer = await process.accept_offer("x", TOKEN, 30, 60, put_job(b"a"))
        process.stop()
        await process.wait()
    assert answer == "answer to x for inbox,documents"


async def test_a_worker_that_refuses_is_an_unavailable_channel(scripted: None) -> None:
    process = FilesProcess(lambda *_: None, limits=Limits(), idle_seconds=40)
    with pytest.raises(DirectUnavailable):
        await process.accept_offer("bad", TOKEN, 30, 60, put_job(b"a"))
    await asyncio.wait_for(process.wait(), WAIT)


@pytest.mark.skipif(sys.platform != "win32", reason="precisa do Windows")
async def test_the_real_process_starts_and_refuses_an_elevated_account() -> None:
    if not pc_files_worker.runs_privileged():
        pytest.skip("this account is not elevated")
    process = FilesProcess(lambda *_: None, limits=Limits(), idle_seconds=40)
    async with asyncio.timeout(60):
        with pytest.raises(DirectUnavailable, match="refused"):
            await process.accept_offer("v=0", TOKEN, 30, 60, put_job(b"a"))
        await process.wait()


def test_nothing_that_is_logged_can_carry_a_name() -> None:
    """Every record of the worker takes a fixed code, never an exception or a path."""
    source = Path(pc_files_worker.__file__).read_text(encoding="utf-8")
    calls = re.findall(r"_log\.\w+\((.*?)\)\n", source, re.DOTALL)
    assert calls
    assert all("exc_info" not in call and "path" not in call for call in calls)
