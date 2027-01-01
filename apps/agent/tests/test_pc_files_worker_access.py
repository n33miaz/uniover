"""Who may use the channel of the files worker, and for how long."""

import asyncio
from typing import Any

import pytest

from uniover_agent.adapters.pc_direct_aiortc import aiortc_installed
from uniover_agent.adapters.pc_files_worker import FilesSession
from uniover_agent.core.pc.files.frames import Block, ack, block_frames

from .support_files import FolderStore
from .support_files_worker import (
    FIRST,
    SECOND,
    WAIT,
    get_job,
    put_job,
    raw_id,
    running,
    worker_offer,
)
from .support_files_worker import loopback_only as loopback_only  # noqa: PLC0414 - autouse
from .support_files_worker import store as store  # noqa: PLC0414 - fixture

pytestmark = pytest.mark.skipif(not aiortc_installed(), reason="aiortc não está instalado")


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
