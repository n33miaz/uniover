"""The ICE servers of the files and sign-in peers, and how they reach the files worker."""

import json
import uuid
from types import SimpleNamespace
from typing import Any

import pytest

from uniover_agent.adapters import pc_direct_aiortc, pc_files_worker
from uniover_agent.adapters.pc_direct_aiortc import aiortc_installed
from uniover_agent.adapters.pc_files_store import Limits
from uniover_agent.adapters.pc_files_worker import FilesProcess, FilesSession, WorkerOffer
from uniover_agent.adapters.prelogon_direct import PrelogonPeer
from uniover_agent.config_checks import IceServer
from uniover_agent.core.envelope_gate import EnvelopeGate
from uniover_agent.core.pc.files.transfer import Job
from uniover_agent.core.prelogon_service import PhoneSession

from .test_pc_direct_aiortc import OFFER

pytestmark = pytest.mark.skipif(not aiortc_installed(), reason="aiortc is not installed")

USERNAME, CREDENTIAL = str(uuid.uuid4()), str(uuid.uuid4())
SERVERS = (
    IceServer.model_validate({"urls": "stun:ice.example"}),
    IceServer.model_validate(
        {"urls": ["turns:relay.example"], "username": USERNAME, "credential": CREDENTIAL}
    ),
)
JOB = Job(str(uuid.uuid4()), "put", ("a.bin",), 1, 0)


class StopError(Exception):
    """Ends the offer once the connection was asked for."""


@pytest.fixture
async def given(monkeypatch: pytest.MonkeyPatch) -> list[Any]:
    """The servers the library receives, without opening a connection."""
    aiortc = await pc_direct_aiortc.load_aiortc()
    seen: list[Any] = []

    def connection(configuration: Any) -> Any:
        seen.extend(configuration.iceServers)
        raise StopError

    monkeypatch.setattr(aiortc, "RTCPeerConnection", connection)
    return seen


async def expected() -> list[Any]:
    aiortc = await pc_direct_aiortc.load_aiortc()
    return [
        aiortc.RTCIceServer(urls=["stun:ice.example"]),
        aiortc.RTCIceServer(urls=["turns:relay.example"], username=USERNAME, credential=CREDENTIAL),
    ]


def files_offer(**changes: Any) -> WorkerOffer:
    return WorkerOffer(
        sdp=OFFER,
        token="t",
        token_ttl=30,
        lifetime=60,
        idle=30,
        extra_ranges=(),
        limits=Limits(),
        job=JOB,
        **changes,
    )


def no_store(_root: str) -> Any:
    raise AssertionError("the disk is not used before the channel opens")


async def test_the_files_peer_receives_the_issued_servers(given: list[Any]) -> None:
    session = FilesSession(files_offer(ice_servers=SERVERS), no_store, lambda _: None)
    with pytest.raises(StopError):
        await session.answer(OFFER)
    assert given == await expected()


async def test_the_sign_in_peer_receives_the_issued_servers(given: list[Any]) -> None:
    phone = PhoneSession("id", "t" * 43, 60, 300, lambda: 0.0)
    peer = PrelogonPeer(phone, EnvelopeGate("pc"), "pc", ice_servers=SERVERS)
    with pytest.raises(StopError):
        await peer.accept_offer(OFFER)
    assert given == await expected()


async def test_without_configuration_no_peer_has_a_server(given: list[Any]) -> None:
    phone = PhoneSession("id", "t" * 43, 60, 300, lambda: 0.0)
    with pytest.raises(StopError):
        await FilesSession(files_offer(), no_store, lambda _: None).answer(OFFER)
    with pytest.raises(StopError):
        await PrelogonPeer(phone, EnvelopeGate("pc"), "pc").accept_offer(OFFER)
    assert given == []


class FakeWorker:
    """The worker process: it keeps what it is told and answers the offer."""

    pid = 1

    def __init__(self) -> None:
        self.told = b""
        self.stdin = SimpleNamespace(write=self._write, drain=self._nothing, close=lambda: None)
        self.stdout = SimpleNamespace(readline=self._readline)
        self._answers = [json.dumps({"sdp": "answer"}).encode() + b"\n"]

    def _write(self, data: bytes) -> None:
        self.told += data

    async def _nothing(self) -> None: ...

    async def _readline(self) -> bytes:
        return self._answers.pop() if self._answers else b""

    def terminate(self) -> None: ...

    async def wait(self) -> int:
        return 0


@pytest.mark.parametrize("servers", [SERVERS, ()])
async def test_the_servers_reach_the_files_worker_only_through_its_pipe(
    servers: tuple[IceServer, ...], monkeypatch: pytest.MonkeyPatch
) -> None:
    worker = FakeWorker()
    arguments: list[str] = []

    async def start(*args: str, **_: Any) -> FakeWorker:
        arguments.extend(args)
        return worker

    monkeypatch.setattr(pc_files_worker, "exec_hidden", start)
    monkeypatch.setattr(
        pc_files_worker, "ScreenJob", lambda _pid: SimpleNamespace(close=lambda: None)
    )
    process = FilesProcess(lambda *_: None, limits=Limits(), idle_seconds=40, ice_servers=servers)
    assert await process.accept_offer("x", "t", 30, 60, JOB) == "answer"
    await process.wait()
    process.stop()

    offer = WorkerOffer.parse(worker.told)
    assert offer.ice_servers == servers
    assert CREDENTIAL not in repr(offer)
    assert CREDENTIAL not in " ".join(arguments)
