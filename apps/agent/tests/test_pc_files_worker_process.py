"""The process of the files worker, its pipe, its roots and its log."""

import asyncio
import hashlib
import json
import re
import sys
from collections.abc import Callable
from dataclasses import asdict, replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters import pc_files_worker
from uniover_agent.adapters.pc_direct_aiortc import aiortc_installed
from uniover_agent.adapters.pc_files_store import Limits
from uniover_agent.adapters.pc_files_worker import FilesProcess, FilesSession, WorkerOffer
from uniover_agent.adapters.process import exec_hidden
from uniover_agent.core.pc.files.frames import ABORT, Block, block_frames, parse
from uniover_agent.core.pc.files.paths import FileRefusedError
from uniover_agent.core.pc.files.transfer import Job
from uniover_agent.ports.pc_direct import DirectUnavailable

from .support_files import FolderStore
from .support_files_worker import (
    FIRST,
    SECOND,
    TOKEN,
    WAIT,
    get_job,
    put_job,
    raw_id,
    until,
    worker_offer,
)
from .support_files_worker import loopback_only as loopback_only  # noqa: PLC0414 - autouse
from .support_files_worker import store as store  # noqa: PLC0414 - fixture

pytestmark = pytest.mark.skipif(not aiortc_installed(), reason="aiortc não está instalado")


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
