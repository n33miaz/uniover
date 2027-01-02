"""The files worker taking a file from the phone."""

import hashlib
import os
import threading
from dataclasses import replace
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters.pc_direct_aiortc import aiortc_installed
from uniover_agent.adapters.pc_files_store import BLOCK_BYTES
from uniover_agent.adapters.pc_files_worker import MAX_REFUSALS, FilesSession
from uniover_agent.core.pc.files.frames import ABORT, ACK, Block, block_frames

from .support_files import FolderStore
from .support_files_worker import (
    FIRST,
    WAIT,
    put_job,
    raw_id,
    running,
    worker_offer,
)
from .support_files_worker import loopback_only as loopback_only  # noqa: PLC0414 - autouse
from .support_files_worker import store as store  # noqa: PLC0414 - fixture

pytestmark = pytest.mark.skipif(not aiortc_installed(), reason="aiortc não está instalado")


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
