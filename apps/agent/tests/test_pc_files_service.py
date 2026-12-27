"""The commands about files and the `files` channel, as the API sees them through the PC lane."""

import asyncio
import logging
import threading
import uuid
from collections.abc import AsyncIterator, Callable
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.adapters.pc_files_store import BLOCK_BYTES, Entry
from uniover_agent.core import Command, CommandResult, EnvelopeGate, HandleCommand, ResultStatus
from uniover_agent.core.envelopes import serialized_size
from uniover_agent.core.handle_command import Handler
from uniover_agent.core.pc.devices import DeviceApprovals
from uniover_agent.core.pc.files.changes import Manager
from uniover_agent.core.pc.files.messages import MAX_LIST_BYTES, FilesEnvelopes
from uniover_agent.core.pc.files.paths import FileRefusedError
from uniover_agent.core.pc.files.service import FilesSettings, PcFilesService
from uniover_agent.core.pc.files.transfer import Job, OnEnd, Root, finish
from uniover_agent.core.pc.lane import PcLane
from uniover_agent.ports.pc_devices import ApprovalScope, DeviceRecord

from .support import AGENT_ID
from .support_files import FolderDisk, FolderStore
from .test_pc_direct_peer import Phone

DEVICE, OTHER = "aparelho-um", "aparelho-dois"
CONTROL, SESSION = str(uuid.uuid4()), str(uuid.uuid4())
FIRST, SECOND = str(uuid.uuid4()), str(uuid.uuid4())
WAIT = 10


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
    def __init__(self, root: Path, *, managed: bool = False, approvals: bool = True) -> None:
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
            settings=FilesSettings(tick_seconds=0.01, max_lifetime_seconds=900),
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


# The approval


async def test_the_owner_is_asked_once_and_the_answer_is_remembered(lab: Lab) -> None:
    assert lab.prompt.asked == ["A"]
    assert await lab.ask("pc.files.roots.query.v1", {}) == "ok"
    again = DeviceApprovals(lab.records, lab.prompt, ask_on_pc=True)
    assert again.check(DEVICE, "A") == "approved"
    assert lab.prompt.asked == ["A"]


@pytest.mark.parametrize("device", [OTHER, None])
@pytest.mark.parametrize(
    "message_type",
    [
        "pc.files.roots.query.v1",
        "pc.files.list.query.v1",
        "pc.files.change.v1",
        "pc.files.put.begin.v1",
        "pc.files.get.begin.v1",
        "pc.files.cancel.v1",
    ],
)
async def test_no_command_runs_for_a_device_the_owner_did_not_allow(
    lab: Lab, message_type: str, device: str | None
) -> None:
    lab.prompt.answer = False
    # An empty body: the handler would fail if it were reached.
    code = await lab.ask(message_type, {}, device)
    assert code == ("device_unknown" if device is None else "device_pending")
    if device is not None:
        await until(lambda: len(lab.records.saved) == 2)
        assert await lab.ask(message_type, {}, device) == "device_denied"


async def test_without_the_permission_of_the_files_the_lane_lets_none_through() -> None:
    transport = FakeTransport()
    envelopes = FilesEnvelopes(AGENT_ID, EnvelopeGate(AGENT_ID), FakeClock())
    lane = PcLane(HandleCommand({}, FakeClock()), envelopes, transport)
    lane.accept(Command(str(uuid.uuid4()), "pc.files.roots.query.v1", device_id=DEVICE))
    await until(lambda: bool(transport.sent))
    assert transport.sent[0]["body"]["error"]["code"] == "unsupported"
    await lane.aclose()


# Listing


async def test_the_only_root_is_the_inbox(lab: Lab) -> None:
    assert await lab.ask("pc.files.roots.query.v1", {}) == "ok"
    (body,) = lab.answers("pc.files.roots.v1")
    assert body["roots"] == [{"id": "inbox", "label": "Arquivos recebidos"}]
    folder = {"root": "documents", "path": []}
    assert await lab.ask("pc.files.list.query.v1", {"folder": folder}) == "missing"


async def test_the_inbox_is_listed_in_pages(lab: Lab) -> None:
    for number in range(150):
        (lab.store.root / f"{number:03}.txt").write_bytes(b"x")
    folder = {"root": "inbox", "path": []}
    assert await lab.ask("pc.files.list.query.v1", {"folder": folder}) == "ok"
    cursor = lab.answers("pc.files.list.v1")[0]["cursor"]
    query = {"folder": folder, "cursor": cursor, "order": "recent"}
    assert await lab.ask("pc.files.list.query.v1", query) == "ok"
    first, second = lab.answers("pc.files.list.v1")
    assert (len(first["items"]), len(second["items"])) == (100, 50)
    assert "cursor" not in second
    assert first["items"][0]["size"] == 1


def test_a_page_of_long_names_is_cut_to_fit_one_message(lab: Lab) -> None:
    entries = [Entry(f"{n:03}" + "€" * 250, False, 1, 0.0, True) for n in range(100)]
    query, folder = str(uuid.uuid4()), {"root": "inbox", "path": []}
    after, seen = 0, 0
    while True:
        page = lab.envelopes.files_list(folder, entries[after:], after, None, query)
        assert serialized_size(page) <= MAX_LIST_BYTES
        seen += len(page["body"]["items"])
        if "cursor" not in page["body"]:
            break
        after = int(page["body"]["cursor"])
        assert after == seen
    assert seen == 100
    assert after > 0


# Beginning and cancelling


async def test_a_sending_begins_where_the_last_one_was_cut(lab: Lab) -> None:
    lab.store.part(FIRST).write_bytes(b"x" * (BLOCK_BYTES + 5))
    assert await lab.put() == "ok"
    (ready,) = lab.answers("pc.files.put.ready.v1")
    assert (ready["transferId"], ready["offset"]) == (FIRST, BLOCK_BYTES)
    assert lab.store.cleanings == 1
    assert lab.store.names() == []


async def test_a_file_that_is_already_whole_gets_its_name_without_a_channel(lab: Lab) -> None:
    assert await lab.put(size=0) == "ok"
    lab.store.part(SECOND).write_bytes(b"abc")
    assert await lab.put(SECOND, size=3) == "ok"
    assert [body["offset"] for body in lab.answers("pc.files.put.ready.v1")] == [0, 3]
    assert lab.store.names() == ["foto (2).jpg", "foto.jpg"]
    # The phone did not hear it and asks again: nothing is received twice.
    assert await lab.put(SECOND, size=3) == "ok"
    assert lab.store.names() == ["foto (2).jpg", "foto.jpg"]
    assert lab.channels == []


async def test_a_name_already_taken_is_refused_before_any_byte_when_asked(lab: Lab) -> None:
    (lab.store.root / "foto.jpg").write_bytes(b"old")
    assert await lab.put(conflict="refuse") == "exists"
    assert not lab.store.part(FIRST).exists()


async def test_a_file_that_does_not_fit_says_how_much_is_missing(lab: Lab) -> None:
    lab.store.missing = 700
    assert await lab.put() == "no_space"
    (ready,) = lab.answers("pc.files.put.ready.v1")
    assert (ready["offset"], ready["missingBytes"]) == (0, 700)
    lab.store.missing = 0
    assert await lab.put(SECOND) == "ok"


async def test_a_fetch_only_continues_if_the_file_is_the_same(lab: Lab) -> None:
    path = lab.store.root / "a.bin"
    path.write_bytes(b"x" * (2 * BLOCK_BYTES + 1))
    assert await lab.get("a.bin", BLOCK_BYTES) == "ok"
    assert await lab.get("a.bin", BLOCK_BYTES) == "ok"
    assert await lab.get("a.bin", BLOCK_BYTES + 1) == "ok"
    path.write_bytes(b"y" * (2 * BLOCK_BYTES + 2))
    assert await lab.get("a.bin", BLOCK_BYTES) == "ok"
    answers = lab.answers("pc.files.get.ready.v1")
    # Not known yet, the same, not the start of a block, another file.
    assert [body["offset"] for body in answers] == [0, BLOCK_BYTES, 0, 0]
    assert answers[-1]["size"] == 2 * BLOCK_BYTES + 2
    assert await lab.get("nothing.bin") == "missing"


async def test_two_transfers_at_once_do_not_happen(lab: Lab) -> None:
    assert await lab.put() == "ok"
    assert await lab.put(SECOND) == "busy"
    # Nobody opened the channel for the first one: it loses the turn.
    lab.now += 31
    assert await lab.put(SECOND) == "ok"
    await lab.open_control()
    assert await lab.offer() == "ok"
    lab.now += 31
    assert await lab.put() == "busy"
    lab.channels[0].on_end(SECOND, True)
    assert await lab.put() == "ok"
    assert [job.transfer for job in lab.channels[0].jobs] == [SECOND, FIRST]


async def test_cancelling_removes_the_part_after_the_worker_let_it_go(lab: Lab) -> None:
    assert await lab.put() == "ok"
    await lab.open_control()
    assert await lab.offer() == "ok"
    held = []
    lab.channels[0].before_drop = lambda transfer: held.append(lab.store.part(transfer).exists())
    assert await lab.ask("pc.files.cancel.v1", {"targetId": FIRST}) == "ok"
    assert held == [True]
    assert not lab.store.part(FIRST).exists()
    assert await lab.ask("pc.files.cancel.v1", {"targetId": FIRST}) == "ok"
    assert await lab.put(SECOND) == "ok"


async def test_another_device_neither_cancels_nor_takes_a_transfer(lab: Lab) -> None:
    await lab.ask("pc.files.roots.query.v1", {}, OTHER)
    await until(lambda: len(lab.records.saved) == 2)
    assert await lab.put() == "ok"
    assert await lab.ask("pc.files.cancel.v1", {"targetId": FIRST}, OTHER) == "ok"
    assert lab.store.part(FIRST).exists()
    assert await lab.put(device=OTHER) == "busy"


async def test_a_file_finished_while_it_was_asked_again_is_not_received_twice(lab: Lab) -> None:
    assert await lab.put() == "ok"
    await lab.open_control()
    assert await lab.offer() == "ok"
    lab.channels[0].before_drop = lambda transfer: lab.channels[0].on_end(transfer, True)
    assert await lab.put() == "ok"
    assert lab.answers("pc.files.put.ready.v1")[-1]["offset"] == 2 * BLOCK_BYTES
    assert len(lab.channels[0].jobs) == 1


@pytest.mark.parametrize(
    "changes",
    [
        {"folder": {"root": "documents", "path": []}},
        {"folder": {"root": "inbox", "path": ["album"]}},
        {"name": "other.jpg"},
        {"conflict": "replace"},
        {"size": 4},
    ],
    ids=["root", "folder", "name", "conflict", "size"],
)
async def test_a_received_file_is_only_known_again_by_the_same_request(
    manager: Lab, changes: dict[str, Any]
) -> None:
    lab = manager
    lab.store.part(FIRST).write_bytes(b"abc")
    assert await lab.put(size=3) == "ok"
    again: dict[str, Any] = {"size": 3} | changes
    assert await lab.put(**again) == "changed"
    # The same request still hears that the whole file is here, also with the default rule written.
    assert await lab.put(size=3) == "ok"
    assert await lab.put(size=3, conflict="rename") == "ok"
    assert [body["offset"] for body in lab.answers("pc.files.put.ready.v1")] == [3, 3, 3]
    assert (lab.store.names(), lab.documents.names()) == (["foto.jpg"], [])
    assert list(lab.documents.parts.iterdir()) == []


async def test_a_file_received_by_the_channel_is_only_known_by_the_same_request(lab: Lab) -> None:
    lab.store.part(FIRST).write_bytes(b"x" * BLOCK_BYTES)
    assert await lab.put() == "ok"
    await lab.open_control()
    assert await lab.offer() == "ok"
    lab.channels[0].on_end(FIRST, True)
    assert await lab.put(name="other.jpg") == "changed"
    assert await lab.put() == "ok"
    assert lab.answers("pc.files.put.ready.v1")[-1]["offset"] == 2 * BLOCK_BYTES
    assert len(lab.channels[0].jobs) == 1


async def test_changes_are_not_part_of_this_level(lab: Lab) -> None:
    assert await lab.ask("pc.files.change.v1", {}) == "unsupported"


async def test_a_failure_never_shows_the_text_of_the_error(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    def fail(*_: object) -> int:
        raise OSError("C:\\Users\\secret\\file.txt")

    monkeypatch.setattr(lab.store, "begin", fail)
    with caplog.at_level(logging.DEBUG):
        assert await lab.put(name="secret-name.jpg") == "failed"
    assert "secret" not in caplog.text + str(lab.transport.sent)


# The channel


async def test_the_channel_only_opens_for_an_accepted_transfer(lab: Lab) -> None:
    await lab.open_control()
    assert await lab.offer() == "rtc_unavailable"
    assert lab.channels == []
    assert await lab.put() == "ok"
    assert lab.channels == []
    assert await lab.offer() == "ok"
    assert lab.channels[0].jobs[0].transfer == FIRST
    assert lab.answers("pc.rtc.answer.v1") == [{"sessionId": SESSION, "sdp": "v=0 answer"}]


async def test_the_channel_needs_the_control_channel_of_the_same_device(lab: Lab) -> None:
    await lab.ask("pc.files.roots.query.v1", {}, OTHER)
    await until(lambda: len(lab.records.saved) == 2)
    assert await lab.put() == "ok"
    assert await lab.offer() == "rtc_unavailable"
    await lab.open_control(OTHER)
    assert await lab.offer() == "rtc_unavailable"
    assert await lab.offer(device=OTHER) == "rtc_unavailable"
    await lab.open_control()
    assert await lab.offer(parentSessionId=str(uuid.uuid4())) == "rtc_unavailable"
    lab.control.authenticated = False
    assert await lab.offer() == "rtc_unavailable"
    lab.control.authenticated = True
    lab.records.saved.clear()
    lab.approvals._records.clear()
    assert await lab.offer() == "device_pending"
    assert lab.channels == []


async def test_closing_by_the_api_stops_the_worker_at_once(lab: Lab) -> None:
    for session in (SESSION, CONTROL):
        assert await lab.put() == "ok"
        await lab.open_control()
        assert await lab.offer(SESSION if session == SESSION else str(uuid.uuid4())) == "ok"
        await lab.rtc("pc.rtc.close.v1", {"sessionId": session})
        assert lab.channels[-1].ended.is_set()
        await until(lambda: lab.service._channel is None)
    assert lab.closed == [SESSION, CONTROL]
    assert await lab.offer() == "rtc_closed"


async def test_the_channel_ends_with_the_control_channel_and_the_api_hears_it(lab: Lab) -> None:
    assert await lab.put() == "ok"
    await lab.open_control()
    assert await lab.offer() == "ok"
    lab.control.session_id = None
    await until(lambda: bool(lab.answers("pc.rtc.closed.v1")))
    assert lab.answers("pc.rtc.closed.v1") == [{"sessionId": SESSION, "reason": "disconnected"}]
    # The cut transfer does not hold the turn, and its part waits for the next beginning.
    assert lab.store.part(FIRST).exists()
    assert await lab.put(SECOND) == "ok"


async def test_the_channel_ends_with_its_time(lab: Lab) -> None:
    assert await lab.put() == "ok"
    await lab.open_control()
    assert await lab.offer(maxLifetimeSeconds=3600) == "ok"
    assert lab.channels[0].lifetime == 900
    lab.now += 901
    await until(lambda: bool(lab.answers("pc.rtc.closed.v1")))
    assert lab.answers("pc.rtc.closed.v1")[0]["reason"] == "lifetime"


async def test_a_worker_that_does_not_start_frees_the_channel(lab: Lab) -> None:
    def broken(on_end: OnEnd) -> Channel:
        channel = Channel(on_end)
        channel.error = RuntimeError("secret")
        lab.channels.append(channel)
        return channel

    lab.service._factory = broken
    assert await lab.put() == "ok"
    await lab.open_control()
    assert await lab.offer() == "rtc_failed"
    assert lab.channels[0].ended.is_set()
    lab.service._factory = lab._channel
    assert await lab.offer(str(uuid.uuid4())) == "ok"


async def test_with_the_question_of_the_control_on_the_key_of_the_phone_is_needed(
    lab: Lab,
) -> None:
    lab.service._settings = FilesSettings(bind_to_key=True)
    assert await lab.put() == "ok"
    await lab.open_control()
    assert await lab.offer() == "device_unknown"
    assert lab.channels == []


async def test_another_key_never_uses_the_permission_of_an_allowed_device(lab: Lab) -> None:
    phone, stranger = Phone(), Phone()
    assert await lab.put() == "ok"
    await lab.open_control()
    assert await lab.offer(sdp=phone.offer()) == "ok"
    asked = len(lab.prompt.asked)
    # The same device id, as a compromised API would send it: without a proof, or with its own key.
    assert await lab.offer(str(uuid.uuid4())) == "device_unknown"
    assert await lab.offer(str(uuid.uuid4()), sdp=stranger.offer()) == "device_pending"
    assert len(lab.channels) == 1
    await until(lambda: len(lab.prompt.asked) == asked + 1)
    # The phone goes on without another question, also after a restart of the agent.
    lab.approvals.load_decisions()
    assert await lab.offer(str(uuid.uuid4()), sdp=phone.offer("sha-256 CC:CC")) == "ok"
    assert len(lab.prompt.asked) == asked + 1


async def test_a_key_allowed_only_for_the_inbox_opens_its_own_channel_for_another_root(
    manager: Lab,
) -> None:
    lab, phone, stranger = manager, Phone(), Phone()
    assert await lab.put(folder=DOCUMENTS) == "ok"
    await lab.open_control()
    assert await lab.offer(sdp=phone.offer()) == "ok"
    lab.channels[0].on_end(FIRST, True)
    # The owner accepts the second key, for the inbox.
    assert await lab.put(SECOND) == "ok"
    assert await lab.offer(str(uuid.uuid4()), sdp=stranger.offer()) == "device_pending"
    await until(lambda: len(lab.prompt.asked) == 2)
    assert await lab.offer(str(uuid.uuid4()), sdp=stranger.offer()) == "ok"
    lab.channels[1].on_end(SECOND, True)
    # The commands carry no key, so the channel in use cannot take the job of the other root.
    assert await lab.put(str(uuid.uuid4()), folder=DOCUMENTS) == "ok"
    assert [job.root for job in lab.channels[1].jobs] == ["inbox"]
    assert await lab.offer(str(uuid.uuid4()), sdp=stranger.offer()) == "device_pending"


async def test_an_app_that_never_signed_keeps_its_permission(lab: Lab) -> None:
    assert await lab.put() == "ok"
    await lab.open_control()
    for _ in range(2):
        assert await lab.offer(str(uuid.uuid4())) == "ok"
    assert len(lab.prompt.asked) == 1


# The file manager

DOCUMENTS = {"root": "documents", "path": []}
IN_DOCUMENTS: list[tuple[str, dict[str, Any]]] = [
    ("pc.files.list.query.v1", {"folder": DOCUMENTS}),
    (
        "pc.files.put.begin.v1",
        {"transferId": SECOND, "folder": DOCUMENTS, "name": "a", "size": 1},
    ),
    (
        "pc.files.get.begin.v1",
        {"transferId": SECOND, "folder": DOCUMENTS, "name": "file", "offset": 0},
    ),
    (
        "pc.files.change.v1",
        {"changeId": SECOND, "kind": "recycle", "folder": DOCUMENTS, "names": ["file"]},
    ),
    # A change needs it in the inbox too.
    (
        "pc.files.change.v1",
        {
            "changeId": SECOND,
            "kind": "folder",
            "folder": {"root": "inbox", "path": []},
            "newName": "new",
        },
    ),
]


@pytest.mark.parametrize(("message_type", "body"), IN_DOCUMENTS)
async def test_the_file_manager_needs_a_second_approval(
    managed: Lab, message_type: str, body: dict[str, Any]
) -> None:
    lab = managed
    (lab.documents.root / "file").write_bytes(b"x")
    lab.manager_prompt.answer = False
    assert await lab.ask(message_type, body) == "device_pending"
    await until(lambda: bool(lab.manager_records.saved))
    assert await lab.ask(message_type, body) == "device_denied"
    nobody = Command(str(uuid.uuid4()), message_type, body)
    assert (await lab.handlers[message_type](nobody)).code == "device_unknown"
    assert (lab.documents.names(), lab.store.names()) == (["file"], [])
    assert list(lab.documents.parts.iterdir()) == []
    assert not lab.answers("pc.files.list.v1")
    lab.manager_records.saved.clear()
    lab.manager_approvals._records.clear()
    lab.manager_prompt.answer = True
    assert await lab.ask(message_type, body) == "device_pending"
    await until(lambda: bool(lab.manager_records.saved))
    assert await lab.ask(message_type, body) == "ok"


async def test_the_inbox_needs_only_the_first_approval(managed: Lab) -> None:
    lab = managed
    (lab.store.root / "a.bin").write_bytes(b"x")
    folder = {"root": "inbox", "path": []}
    assert await lab.ask("pc.files.list.query.v1", {"folder": folder}) == "ok"
    assert await lab.put(size=0) == "ok"
    assert await lab.get("a.bin", transfer=SECOND) == "ok"
    assert await lab.ask("pc.files.roots.query.v1", {}) == "ok"
    assert [root["id"] for root in lab.answers("pc.files.roots.v1")[0]["roots"]] == [
        "inbox",
        "documents",
    ]
    assert lab.manager_prompt.asked == []


@pytest.mark.parametrize(("message_type", "body"), IN_DOCUMENTS)
async def test_without_the_second_approval_the_manager_is_off(
    tmp_path: Path, message_type: str, body: dict[str, Any]
) -> None:
    (tmp_path / "inbox").mkdir()
    (tmp_path / "documents").mkdir()
    lab = Lab(tmp_path / "inbox", managed=True, approvals=False)
    for kind in ("pc.files.roots.query.v1", message_type):
        result = await lab.handlers[kind](Command(str(uuid.uuid4()), kind, body, device_id=DEVICE))
        assert result.code == ("unsupported" if kind == message_type else "")
    (answer,) = lab.answers("pc.files.roots.v1")
    assert [root["id"] for root in answer["roots"]] == ["inbox"]
    await lab.service.aclose()
    await lab.lane.aclose()


async def test_a_root_out_of_the_list_is_missing(manager: Lab) -> None:
    folder = {"root": "C:\\Windows", "path": []}
    assert await manager.ask("pc.files.list.query.v1", {"folder": folder}) == "missing"
    assert await manager.put(folder=folder) == "missing"
    get = {"transferId": FIRST, "folder": folder, "name": "a", "offset": 0}
    assert await manager.ask("pc.files.get.begin.v1", get) == "missing"
    assert await manager.change(folder=folder) == "missing"
    move: dict[str, Any] = {"kind": "move", "folder": DOCUMENTS, "names": ["a"], "to": folder}
    (manager.documents.root / "a").write_bytes(b"a")
    assert await manager.change(SECOND, **move) == "missing"


async def test_a_transfer_carries_the_id_of_its_root(manager: Lab) -> None:
    lab = manager
    (lab.documents.root / "same.bin").write_bytes(b"abc")
    assert await lab.put(folder=DOCUMENTS) == "ok"
    assert lab.documents.part(FIRST).exists()
    assert not lab.store.part(FIRST).exists()
    await lab.open_control()
    assert await lab.offer() == "ok"
    assert lab.channels[0].jobs[0].root == "documents"
    assert await lab.ask("pc.files.cancel.v1", {"targetId": FIRST}) == "ok"
    assert not lab.documents.part(FIRST).exists()
    get = {"transferId": SECOND, "folder": DOCUMENTS, "name": "same.bin", "offset": 0}
    assert await lab.ask("pc.files.get.begin.v1", get) == "ok"
    assert lab.channels[0].jobs[1].root == "documents"


async def test_the_channel_of_another_root_asks_for_the_second_approval_again(
    manager: Lab,
) -> None:
    lab = manager
    assert await lab.put(folder=DOCUMENTS) == "ok"
    await lab.open_control()
    lab.manager_records.saved.clear()
    lab.manager_approvals._records.clear()
    assert await lab.offer() == "device_pending"
    assert lab.channels == []


async def test_a_key_allowed_only_for_the_inbox_does_not_carry_another_root(
    manager: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab = manager
    monkeypatch.setattr("uniover_agent.core.pc.files.service.proven_peer", lambda _: "key")
    lab.service._settings = FilesSettings(bind_to_key=True)
    assert await lab.put() == "ok"
    await lab.open_control()
    assert await lab.offer() == "device_pending"
    await until(lambda: any("@key" in key for key in lab.records.saved))
    assert await lab.offer(str(uuid.uuid4())) == "ok"
    lab.channels[0].on_end(FIRST, True)
    # The channel in use was never allowed there: the phone has to open another.
    assert await lab.put(SECOND, folder=DOCUMENTS) == "ok"
    assert lab.channels[0].ended.is_set()
    assert [job.root for job in lab.channels[0].jobs] == ["inbox"]
    assert await lab.offer(str(uuid.uuid4())) == "device_pending"
    await until(lambda: any("@key" in key for key in lab.manager_records.saved))
    assert await lab.offer(str(uuid.uuid4())) == "ok"
    assert lab.channels[1].jobs[0].root == "documents"


async def test_a_change_goes_on_apart_from_the_transfers_and_only_once(manager: Lab) -> None:
    lab = manager
    entered, go = threading.Event(), threading.Event()
    steps: list[str] = []

    def wait(step: str) -> None:
        steps.append(step)
        entered.set()
        assert go.wait(WAIT)

    lab.disk.before = wait
    assert await lab.put() == "ok"
    first = asyncio.create_task(lab.change())
    await until(entered.is_set)
    again = asyncio.create_task(lab.change())
    assert await lab.change(SECOND) == "busy"
    # Listing and another transfer do not wait for the disk of the change.
    assert await lab.ask("pc.files.list.query.v1", {"folder": DOCUMENTS}) == "ok"
    assert await lab.put() == "ok"
    go.set()
    assert [await first, await again, await lab.change()] == ["ok", "ok", "ok"]
    assert steps == ["folder"]
    assert await lab.change(SECOND) == "exists"
    assert lab.documents.names() == ["new"]


async def test_a_change_is_cancelled_by_its_id(manager: Lab) -> None:
    lab = manager
    (lab.documents.root / "a").write_bytes(bytes(3 * BLOCK_BYTES))
    entered, go = threading.Event(), threading.Event()

    def wait(_: str) -> None:
        entered.set()
        assert go.wait(WAIT)

    lab.disk.before = wait
    copy = {
        "changeId": FIRST.upper(),
        "kind": "copy",
        "folder": DOCUMENTS,
        "names": ["a"],
        "to": {"root": "inbox", "path": []},
    }
    running = asyncio.create_task(lab.ask("pc.files.change.v1", copy))
    await until(entered.is_set)
    assert await lab.ask("pc.files.cancel.v1", {"targetId": FIRST}) == "ok"
    go.set()
    assert await running == "changed"
    assert lab.store.names() == []
    assert list(lab.store.parts.iterdir()) == []
    assert await lab.ask("pc.files.cancel.v1", {"targetId": FIRST}) == "ok"


async def test_a_change_that_fails_never_shows_a_name(
    manager: Lab, caplog: pytest.LogCaptureFixture
) -> None:
    def fail(_: str) -> None:
        raise OSError("C:\\Users\\secret\\file.txt")

    manager.disk.before = fail
    with caplog.at_level(logging.DEBUG):
        assert await manager.change(newName="secret-name") == "failed"
        assert await manager.change(SECOND, folder=DOCUMENTS | {"path": ["secret"]}) == "missing"
    results = [m for m in manager.transport.sent if m["type"] == "command.result.v1"]
    assert "secret" not in caplog.text + str(results)


# The end of an approval


def forget_approval(lab: Lab, approvals: str = "manager_approvals") -> None:
    getattr(lab, approvals)._records.clear()


def deny_approval(lab: Lab, approvals: str = "manager_approvals") -> None:
    """As when the owner refuses another key of the same device."""
    records = getattr(lab, approvals)._records
    records.update({key: replace(record, state="denied") for key, record in records.items()})


def count_ticks(lab: Lab) -> list[float]:
    """Gets one item for each time the watch of the channel found nothing to end."""
    ticks: list[float] = []

    def monotonic() -> float:
        ticks.append(lab.now)
        return lab.now

    lab.service._monotonic = monotonic
    return ticks


async def begin_in_documents(lab: Lab, kind: str, transfer: str = FIRST) -> str:
    if kind == "put":
        return await lab.put(transfer, folder=DOCUMENTS)
    (lab.documents.root / "a.bin").write_bytes(b"abc")
    body = {"transferId": transfer, "folder": DOCUMENTS, "name": "a.bin", "offset": 0}
    return await lab.ask("pc.files.get.begin.v1", body)


@pytest.mark.parametrize("end", [forget_approval, deny_approval])
@pytest.mark.parametrize("kind", ["put", "get"])
async def test_a_transfer_ends_with_the_approval_of_the_file_manager(
    manager: Lab, kind: str, end: Callable[[Lab], None]
) -> None:
    lab = manager
    assert await begin_in_documents(lab, kind) == "ok"
    await lab.open_control()
    assert await lab.offer() == "ok"
    ticks = count_ticks(lab)
    await until(lambda: len(ticks) > 1)
    assert not lab.channels[0].ended.is_set()
    ticks.clear()
    end(lab)
    await until(lambda: bool(lab.answers("pc.rtc.closed.v1")))
    assert ticks == []
    assert lab.channels[0].ended.is_set()
    # The control session is still there, and the owner was not asked anything.
    assert lab.control.authenticated
    assert lab.answers("pc.rtc.closed.v1") == [{"sessionId": SESSION, "reason": "revoked"}]
    assert lab.manager_prompt.asked == ["A"]
    # It does not come back, not even if the owner allows the device again.
    assert await lab.offer(str(uuid.uuid4())) == "rtc_unavailable"
    forget_approval(lab)
    assert await begin_in_documents(lab, kind) == "device_pending"
    await until(lambda: len(lab.manager_records.saved) == 1)
    assert await lab.offer(str(uuid.uuid4())) == "rtc_unavailable"
    assert len(lab.channels) == 1
    assert await begin_in_documents(lab, kind) == "ok"
    assert await lab.offer(str(uuid.uuid4())) == "ok"


async def test_a_transfer_of_the_inbox_goes_on_without_the_second_approval(manager: Lab) -> None:
    lab = manager
    assert await begin_in_documents(lab, "put") == "ok"
    await lab.open_control()
    assert await lab.offer() == "ok"
    lab.channels[0].on_end(FIRST, True)
    assert await lab.put(SECOND) == "ok"
    ticks = count_ticks(lab)
    forget_approval(lab)
    await until(lambda: len(ticks) > 2)
    assert not lab.channels[0].ended.is_set()
    assert [job.root for job in lab.channels[0].jobs] == ["documents", "inbox"]
    # Looking at the approval neither asked the owner nor kept anything.
    assert lab.manager_prompt.asked == ["A"]
    assert (lab.manager_approvals._asking, lab.manager_approvals._records) == ({}, {})
    lab.channels[0].on_end(SECOND, True)
    # Allowed again by a command, which has no key: another root needs a channel of its own.
    assert await begin_in_documents(lab, "get") == "device_pending"
    await until(lambda: bool(lab.manager_approvals._records))
    assert await begin_in_documents(lab, "get") == "ok"
    assert lab.channels[0].ended.is_set()
    assert len(lab.channels[0].jobs) == 2


@pytest.mark.parametrize("end", [forget_approval, deny_approval])
@pytest.mark.parametrize("root", ["inbox", "documents"])
async def test_a_transfer_ends_with_the_approval_of_the_files(
    manager: Lab, root: str, end: Callable[[Lab, str], None]
) -> None:
    lab = manager
    folder = {"root": root, "path": []}
    assert await lab.put(folder=folder) == "ok"
    await lab.open_control()
    assert await lab.offer() == "ok"
    ticks = count_ticks(lab)
    await until(lambda: len(ticks) > 1)
    assert not lab.channels[0].ended.is_set()
    ticks.clear()
    end(lab, "approvals")
    await until(lambda: bool(ticks) or lab.channels[0].ended.is_set())
    assert ticks == []
    await until(lambda: bool(lab.answers("pc.rtc.closed.v1")))
    # The control session and the second approval are still there; the owner was not asked anything.
    assert lab.control.authenticated
    assert lab.manager_approvals.approved_name(DEVICE) == "A"
    assert lab.answers("pc.rtc.closed.v1") == [{"sessionId": SESSION, "reason": "revoked"}]
    assert (lab.prompt.asked, lab.manager_prompt.asked) == (["A"], ["A"])
    # It does not come back by itself when the owner allows the device again.
    forget_approval(lab, "approvals")
    assert await lab.put(folder=folder) == "device_pending"
    await until(lambda: bool(lab.approvals._records))
    assert await lab.offer(str(uuid.uuid4())) == "rtc_unavailable"
    assert await lab.put(folder=folder) == "ok"
    assert await lab.offer(str(uuid.uuid4())) == "ok"


async def test_a_channel_without_a_transfer_ends_with_the_approval_of_the_files(lab: Lab) -> None:
    assert await lab.put() == "ok"
    await lab.open_control()
    assert await lab.offer() == "ok"
    lab.channels[0].on_end(FIRST, True)
    forget_approval(lab, "approvals")
    ticks = count_ticks(lab)
    await until(lambda: len(ticks) > 1 or bool(lab.answers("pc.rtc.closed.v1")))
    assert lab.answers("pc.rtc.closed.v1") == [{"sessionId": SESSION, "reason": "revoked"}]


@pytest.mark.parametrize("approvals", ["manager_approvals", "approvals"])
@pytest.mark.parametrize("kind", ["copy", "move", "recycle"])
async def test_a_long_change_ends_with_any_of_its_approvals(
    manager: Lab, kind: str, approvals: str
) -> None:
    lab = manager
    for name in ("a", "b"):
        (lab.documents.root / name).write_bytes(b"x")
    steps: list[str] = []

    def end_at_the_first(step: str) -> None:
        steps.append(step)
        forget_approval(lab, approvals)

    lab.disk.before = end_at_the_first
    body: dict[str, Any] = {"changeId": FIRST, "kind": kind}
    body |= {"folder": DOCUMENTS, "names": ["a", "b"]}
    if kind != "recycle":
        body["to"] = {"root": "inbox", "path": []}
    assert await lab.ask("pc.files.change.v1", body) == "changed"
    # The second item was not touched, and nothing is half written.
    assert len(steps) == 1
    assert (lab.documents.root / "b").exists()
    assert not (lab.store.root / "b").exists()
    assert list(lab.store.parts.iterdir()) == []
    assert (lab.prompt.asked, lab.manager_prompt.asked) == (["A"], ["A"])


# What a device may do without the approval of the file manager


async def allow_files(lab: Lab, device: str) -> None:
    """The owner allows the files, and only them, to one more device."""
    known = len(lab.records.saved)
    assert await lab.ask("pc.files.roots.query.v1", {}, device) == "device_pending"
    await until(lambda: len(lab.records.saved) == known + 1)
    lab.transport.sent.clear()


async def test_replacing_in_the_inbox_needs_the_second_approval(managed: Lab) -> None:
    lab = managed
    old = lab.store.root / "foto.jpg"
    old.write_bytes(b"old")
    lab.store.part(FIRST).write_bytes(b"new")
    assert await lab.put(size=3, conflict="replace") == "device_pending"
    assert (lab.store.names(), old.read_bytes()) == (["foto.jpg"], b"old")
    # Only looked at: the owner was not asked. The other rules stay as they were.
    assert lab.manager_prompt.asked == []
    assert await lab.put(SECOND, conflict="refuse") == "exists"
    assert await lab.put(size=3) == "ok"
    assert (lab.store.names(), old.read_bytes()) == (["foto (2).jpg", "foto.jpg"], b"old")


async def test_a_device_with_both_approvals_replaces_in_the_inbox(manager: Lab) -> None:
    lab = manager
    old = lab.store.root / "foto.jpg"
    old.write_bytes(b"old")
    lab.store.part(FIRST).write_bytes(b"new")
    await allow_files(lab, OTHER)
    assert await lab.put(device=OTHER, size=3, conflict="replace") == "device_pending"
    assert old.read_bytes() == b"old"
    assert await lab.put(size=3, conflict="replace") == "ok"
    assert (lab.store.names(), old.read_bytes()) == (["foto.jpg"], b"new")


async def test_with_the_manager_off_nothing_is_replaced(lab: Lab) -> None:
    (lab.store.root / "foto.jpg").write_bytes(b"old")
    assert await lab.put(size=0, conflict="replace") == "unsupported"
    assert (lab.store.root / "foto.jpg").read_bytes() == b"old"


@pytest.mark.parametrize("root", ["inbox", "documents"])
@pytest.mark.parametrize("ends", [False, True])
async def test_a_replacing_asks_for_the_approval_again_at_its_end(
    manager: Lab, root: str, ends: bool
) -> None:
    lab = manager
    store = lab.disk.stores[root]
    old = store.root / "foto.jpg"
    old.write_bytes(b"old")
    asked: dict[str, Any] = {"folder": {"root": root, "path": []}, "conflict": "replace"}
    assert await lab.put(size=3, **asked) == "ok"
    await lab.open_control()
    assert await lab.offer() == "ok"
    # The worker has the whole file, but cannot ask: it leaves the part for the agent.
    store.part(FIRST).write_bytes(b"new")
    with pytest.raises(FileRefusedError, match="changed"):
        finish(store, lab.channels[0].jobs[0])
    lab.channels[0].on_end(FIRST, False)
    if ends:
        forget_approval(lab)
    assert await lab.put(size=3, **asked) == ("device_pending" if ends else "ok")
    assert (store.names(), old.read_bytes()) == (["foto.jpg"], b"old" if ends else b"new")
    assert store.part(FIRST).exists() is ends


@pytest.mark.parametrize("approvals", ["manager_approvals", "approvals"])
async def test_an_approval_that_ends_during_the_beginning_replaces_nothing(
    manager: Lab, monkeypatch: pytest.MonkeyPatch, approvals: str
) -> None:
    lab = manager
    old = lab.store.root / "foto.jpg"
    old.write_bytes(b"old")
    lab.store.part(FIRST).write_bytes(b"new")
    begin = lab.store.begin

    def begin_and_end(transfer: str, size: int) -> int:
        forget_approval(lab, approvals)
        return begin(transfer, size)

    monkeypatch.setattr(lab.store, "begin", begin_and_end)
    assert await lab.put(size=3, conflict="replace") == "device_pending"
    assert old.read_bytes() == b"old"
    assert lab.store.part(FIRST).exists()


async def test_a_refused_device_only_hears_about_the_inbox(manager: Lab) -> None:
    lab = manager

    async def roots(device: str) -> list[str]:
        lab.transport.sent.clear()
        assert await lab.ask("pc.files.roots.query.v1", {}, device) == "ok"
        (answer,) = lab.answers("pc.files.roots.v1")
        return [root["id"] for root in answer["roots"]]

    await allow_files(lab, OTHER)
    assert await roots(DEVICE) == ["inbox", "documents"]
    # The page asks for the approval when one of the folders is opened, so it needs them before.
    assert await roots(OTHER) == ["inbox", "documents"]
    lab.manager_prompt.answer = False
    assert await lab.change(device=OTHER) == "device_pending"
    await until(lambda: len(lab.manager_records.saved) == 2)
    assert await roots(OTHER) == ["inbox"]
    assert await roots(DEVICE) == ["inbox", "documents"]
    # The refusal no longer holds: the device may ask again.
    lab.manager_approvals._denied_ttl = 0
    assert await roots(OTHER) == ["inbox", "documents"]
    assert lab.manager_prompt.asked == ["A", "A"]


async def test_cancelling_an_old_transfer_only_reaches_the_allowed_roots(manager: Lab) -> None:
    lab = manager
    await allow_files(lab, OTHER)
    # Left by the agent before a restart: nobody knows whose they are.
    parts = [store.part(FIRST) for store in (lab.store, lab.documents)]
    for part in parts:
        part.touch()
    assert await lab.ask("pc.files.cancel.v1", {"targetId": FIRST}, OTHER) == "ok"
    assert [part.exists() for part in parts] == [False, True]
    assert await lab.ask("pc.files.cancel.v1", {"targetId": FIRST}) == "ok"
    assert [part.exists() for part in parts] == [False, False]
    assert lab.manager_prompt.asked == ["A"]


async def test_a_part_is_only_removed_for_the_device_that_sent_it(lab: Lab) -> None:
    await allow_files(lab, OTHER)
    assert await lab.put() == "ok"
    lab.now += 31
    assert await lab.put(SECOND, OTHER) == "ok"
    # The first one is no longer the current transfer.
    assert await lab.ask("pc.files.cancel.v1", {"targetId": FIRST}, OTHER) == "ok"
    assert lab.store.part(FIRST).exists()
    # Beginning it does not make it of the other device.
    lab.now += 31
    assert await lab.put(FIRST, OTHER) == "ok"
    assert await lab.ask("pc.files.cancel.v1", {"targetId": FIRST}, OTHER) == "ok"
    assert lab.store.part(FIRST).exists()
    assert await lab.ask("pc.files.cancel.v1", {"targetId": FIRST}) == "ok"
    assert not lab.store.part(FIRST).exists()


async def test_the_current_transfer_is_cancelled_also_without_the_approval(manager: Lab) -> None:
    lab = manager
    assert await lab.put(folder=DOCUMENTS) == "ok"
    forget_approval(lab)
    assert await lab.ask("pc.files.cancel.v1", {"targetId": FIRST}) == "ok"
    assert not lab.documents.part(FIRST).exists()
