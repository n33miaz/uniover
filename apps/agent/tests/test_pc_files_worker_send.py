"""The files worker sending to the phone, many transfers on one channel and the memory it takes."""

import asyncio
import hashlib
import json
import os
import tracemalloc
from types import SimpleNamespace

import pytest

from uniover_agent.adapters.pc_direct_aiortc import aiortc_installed
from uniover_agent.adapters.pc_files_store import BLOCK_BYTES
from uniover_agent.adapters.pc_files_worker import WINDOW_BYTES, FilesSession
from uniover_agent.core.pc.files.frames import (
    ABORT,
    Block,
    BlockReceiver,
    abort,
    ack,
    block_frames,
    parse,
)

from .support_files import FolderStore
from .support_files_worker import (
    FIRST,
    SECOND,
    get_job,
    put_job,
    raw_id,
    running,
    until,
    worker_offer,
)
from .support_files_worker import loopback_only as loopback_only  # noqa: PLC0414 - autouse
from .support_files_worker import store as store  # noqa: PLC0414 - fixture

pytestmark = pytest.mark.skipif(not aiortc_installed(), reason="aiortc não está instalado")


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
