"""The files worker moving a file both ways over the PC file store."""

import asyncio
import hashlib
import os
import uuid
from pathlib import Path
from types import SimpleNamespace

from tests.support_pc_store import (
    TRANSFER,
    open_store,
    parts,
)
from uniover_agent.adapters.pc_files_store import BLOCK_BYTES, Limits
from uniover_agent.adapters.pc_files_worker import FilesSession, WorkerOffer
from uniover_agent.core.pc.files.frames import Block, BlockReceiver, ack, block_frames, parse
from uniover_agent.core.pc.files.transfer import Job

pytest_plugins = ["tests.support_pc_store"]


async def test_the_worker_moves_a_file_both_ways_over_this_store(root: Path) -> None:
    store, data = open_store(root), os.urandom(2 * BLOCK_BYTES + 7)
    replies: list[dict[str, object]] = []
    whole = asyncio.Event()

    def reply(message: dict[str, object]) -> None:
        replies.append(message)
        whole.set()

    store.begin(TRANSFER, len(data))
    put = Job(TRANSFER, "put", ("a.bin",), len(data), 0)
    offer = WorkerOffer("", "t", 30, 60, 30, (), Limits(), put)
    session = FilesSession(offer, lambda _: store, reply)
    session._channel = channel = SimpleNamespace(
        readyState="open", bufferedAmount=0, send=lambda _: None
    )
    session._ready.set()
    session._begin()
    identifier = uuid.UUID(TRANSFER).bytes
    for offset in range(0, len(data), BLOCK_BYTES):
        piece = data[offset : offset + BLOCK_BYTES]
        block = Block(offset, piece, hashlib.sha256(piece).digest())
        for message in block_frames(identifier, block):
            session.on_message(message)
    await asyncio.wait_for(whole.wait(), 20)
    assert (root / "a.bin").read_bytes() == data
    assert parts(root) == []

    received, receiver = bytearray(), BlockReceiver(len(data), 0)
    loop = asyncio.get_running_loop()

    def take(message: bytes) -> None:
        block = receiver.feed(parse(message))
        if block is not None:
            received.extend(block.data)
            session.on_message(ack(identifier, len(received)))

    channel.send = lambda message: loop.call_soon(take, message)
    whole.clear()
    size, stamp = store.state(["a.bin"])
    await session.open(Job(TRANSFER, "get", ("a.bin",), size, 0, stamp=stamp))
    await asyncio.wait_for(whole.wait(), 20)
    await session.drop(TRANSFER)
    assert received == data
    assert [message.get("whole") for message in replies] == [True, True, None]
    (root / "a.bin").rename(root / "free.bin")
    session._disk.shutdown()
