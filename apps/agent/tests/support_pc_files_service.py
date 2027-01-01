"""The PC side of the `files` tests: the fakes around the service and its fixtures."""

import asyncio
import uuid
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.adapters.pc_files_store import BLOCK_BYTES
from uniover_agent.core import Command, CommandResult, EnvelopeGate, HandleCommand, ResultStatus
from uniover_agent.core.handle_command import Handler
from uniover_agent.core.pc.devices import DeviceApprovals
from uniover_agent.core.pc.files.changes import Manager
from uniover_agent.core.pc.files.messages import FilesEnvelopes
from uniover_agent.core.pc.files.service import FilesSettings, PcFilesService
from uniover_agent.core.pc.files.transfer import Job, OnEnd, Root, SentFiles
from uniover_agent.core.pc.lane import PcLane
from uniover_agent.ports.pc_devices import ApprovalScope, DeviceRecord

from .support import AGENT_ID
from .support_files import FolderDisk, FolderStore

DEVICE, OTHER = "aparelho-um", "aparelho-dois"
CONTROL, SESSION = str(uuid.uuid4()), str(uuid.uuid4())
FIRST, SECOND = str(uuid.uuid4()), str(uuid.uuid4())
WAIT = 10
DOCUMENTS = {"root": "documents", "path": []}


class Prompt:
    """The owner at the PC."""

    def __init__(self, answer: bool | None = True) -> None:
        self.answer = answer
        self.asked: list[str] = []

    async def ask(
        self, name: str, scope: ApprovalScope = ApprovalScope.CONTROL, code: str = ""
    ) -> bool | None:
        self.asked.append(name)
        return self.answer

    async def aclose(self) -> None: ...


class Records:
    def __init__(self) -> None:
        self.saved: dict[str, DeviceRecord] = {}

    def load(self) -> dict[str, DeviceRecord]:
        return self.saved

    def save(self, records: dict[str, DeviceRecord]) -> None:
        self.saved = records

    def api_seen(self) -> bool:
        return False

    def mark_api_seen(self) -> None: ...


class Control:
    session_id: str | None = CONTROL
    authenticated = True


class Channel:
    def __init__(self, on_end: OnEnd) -> None:
        self.on_end = on_end
        self.jobs: list[Job] = []
        self.dropped: list[str] = []
        self.lifetime = 0
        self.ended = asyncio.Event()
        self.before_drop: Callable[[str], None] = lambda transfer: None
        self.error: Exception | None = None

    async def accept_offer(
        self, sdp: str, token: str, ttl_seconds: int, lifetime_seconds: int, job: Job
    ) -> str:
        if self.error is not None:
            raise self.error
        self.jobs.append(job)
        self.lifetime = lifetime_seconds
        return "v=0 answer"

    async def open(self, job: Job) -> None:
        self.jobs.append(job)

    async def drop(self, transfer: str) -> None:
        self.before_drop(transfer)
        self.dropped.append(transfer)

    def stop(self) -> None:
        self.ended.set()

    async def wait(self) -> None:
        await self.ended.wait()


class Lab:
    def __init__(
        self,
        root: Path,
        *,
        managed: bool = False,
        approvals: bool = True,
        sent: SentFiles | None = None,
    ) -> None:
        self.store = FolderStore(root)
        self.documents = FolderStore(root.with_name("documents"))
        self.disk = FolderDisk(
            {"inbox": self.store, "documents": self.documents}, root.with_name("bin")
        )
        self.manager_prompt = Prompt()
        self.manager_records = Records()
        self.manager_approvals = DeviceApprovals(
            self.manager_records, self.manager_prompt, ask_on_pc=True
        )
        manager = Manager(
            (
                Root("inbox", "Arquivos recebidos", self.store),
                Root("documents", "Documentos", self.documents),
            ),
            self.disk,
        )
        self.transport = FakeTransport()
        self.prompt = Prompt()
        self.records = Records()
        self.approvals = DeviceApprovals(self.records, self.prompt, ask_on_pc=True)
        self.control = Control()
        self.channels: list[Channel] = []
        self.now = 1000.0
        self.envelopes = FilesEnvelopes(AGENT_ID, EnvelopeGate(AGENT_ID), FakeClock())
        self.service = PcFilesService(
            open_store=lambda: self.store,
            channel_factory=self._channel,
            control=self.control,
            approvals=self.approvals,
            sender=self.transport,
            envelopes=self.envelopes,
            settings=FilesSettings(
                tick_seconds=0.01, max_lifetime_seconds=900, sent_tick_seconds=0.01
            ),
            sent=sent,
            manager_approvals=self.manager_approvals if managed and approvals else None,
            open_manager=(lambda: manager) if managed else None,
            monotonic=lambda: self.now,
        )
        self.closed: list[str] = []
        handlers: dict[str, Handler] = {
            "pc.rtc.offer.v1": self._offered,
            "pc.rtc.close.v1": self._closed,
        }
        self.service.attach(handlers)
        self.handlers = handlers
        self.lane = PcLane(
            HandleCommand(handlers, FakeClock()),
            self.envelopes,
            self.transport,
            files_devices=self.approvals,
        )

    def _channel(self, on_end: OnEnd) -> Channel:
        self.channels.append(Channel(on_end))
        return self.channels[-1]

    async def _offered(self, command: Command) -> CommandResult:
        return CommandResult(command.id, ResultStatus.OK)

    async def _closed(self, command: Command) -> CommandResult:
        self.closed.append(command.body["sessionId"])
        return CommandResult(command.id, ResultStatus.OK)

    def answers(self, message_type: str) -> list[dict[str, Any]]:
        return [m["body"] for m in self.transport.sent if m["type"] == message_type]

    async def ask(
        self, message_type: str, body: dict[str, Any], device: str | None = DEVICE
    ) -> str:
        """Through the lane, as from the API: `ok` or the code of the refusal."""
        command = Command(str(uuid.uuid4()), message_type, body, device_id=device, device_name="A")
        self.lane.accept(command)
        async with asyncio.timeout(WAIT):
            while True:
                for message in self.transport.sent:
                    if (
                        message["type"] == "command.result.v1"
                        and message["correlationId"] == command.id
                    ):
                        body = message["body"]
                        return "ok" if body["ok"] else str(body["error"]["code"])
                await asyncio.sleep(0)

    async def put(self, transfer: str = FIRST, device: str = DEVICE, **changes: Any) -> str:
        body = {
            "transferId": transfer,
            "folder": {"root": "inbox", "path": []},
            "name": "foto.jpg",
            "size": 2 * BLOCK_BYTES,
        }
        return await self.ask("pc.files.put.begin.v1", body | changes, device)

    async def get(self, name: str, offset: int = 0, transfer: str = FIRST) -> str:
        folder = {"root": "inbox", "path": []}
        body = {"transferId": transfer, "folder": folder, "name": name, "offset": offset}
        return await self.ask("pc.files.get.begin.v1", body)

    async def change(self, change: str = FIRST, device: str = DEVICE, **changes: Any) -> str:
        folder = {"root": "documents", "path": []}
        body = {"changeId": change, "kind": "folder", "folder": folder, "newName": "new"}
        return await self.ask("pc.files.change.v1", body | changes, device)

    async def rtc(self, message_type: str, body: dict[str, Any], device: str = DEVICE) -> str:
        """The signalling runs outside the queue and has no answer to wait in the closing."""
        command = Command(str(uuid.uuid4()), message_type, body, device_id=device, device_name="A")
        result = await self.handlers[message_type](command)
        return result.code or result.status.value

    async def open_control(self, device: str = DEVICE) -> None:
        assert await self.rtc("pc.rtc.offer.v1", {"sessionId": CONTROL}, device) == "ok"

    async def offer(self, session: str = SESSION, device: str = DEVICE, **changes: Any) -> str:
        body = {
            "sessionId": session,
            "sdp": "v=0",
            "token": "t" * 40,
            "tokenTtlSeconds": 30,
            "maxLifetimeSeconds": 600,
            "scopes": ["files"],
            "parentSessionId": CONTROL,
        }
        return await self.rtc("pc.rtc.offer.v1", body | changes, device)


@pytest.fixture
async def lab(tmp_path: Path) -> AsyncIterator[Lab]:
    root = tmp_path / "inbox"
    root.mkdir()
    lab = Lab(root)
    # The owner already said yes to the first device.
    assert await lab.ask("pc.files.roots.query.v1", {}) == "device_pending"
    await until(lambda: bool(lab.records.saved))
    lab.transport.sent.clear()
    yield lab
    await lab.service.aclose()
    await lab.lane.aclose()


@pytest.fixture
async def managed(tmp_path: Path) -> AsyncIterator[Lab]:
    """With the file manager on, for a device that only has the first permission."""
    for name in ("inbox", "documents"):
        (tmp_path / name).mkdir()
    lab = Lab(tmp_path / "inbox", managed=True)
    assert await lab.ask("pc.files.roots.query.v1", {}) == "device_pending"
    await until(lambda: bool(lab.records.saved))
    lab.transport.sent.clear()
    yield lab
    await lab.service.aclose()
    await lab.lane.aclose()


@pytest.fixture
async def manager(managed: Lab) -> Lab:
    """The owner also allowed the file manager."""
    assert await managed.change() == "device_pending"
    await until(lambda: bool(managed.manager_records.saved))
    return managed


async def until(condition: Callable[[], bool]) -> None:
    async with asyncio.timeout(WAIT):
        while not condition():  # noqa: ASYNC110 - state of many sources, with a limit
            await asyncio.sleep(0)
