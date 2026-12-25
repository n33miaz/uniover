"""The commands about files and the `files` channel, as the API sees them through the PC lane."""

import asyncio
import logging
import uuid
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.adapters.pc_files_store import BLOCK_BYTES, Entry
from uniover_agent.core import Command, CommandResult, EnvelopeGate, HandleCommand, ResultStatus
from uniover_agent.core.envelopes import serialized_size
from uniover_agent.core.handle_command import Handler
from uniover_agent.core.pc.devices import DeviceApprovals
from uniover_agent.core.pc.files.messages import MAX_LIST_BYTES, FilesEnvelopes
from uniover_agent.core.pc.files.service import FilesSettings, PcFilesService
from uniover_agent.core.pc.files.transfer import Job, OnEnd
from uniover_agent.core.pc.lane import PcLane
from uniover_agent.ports.pc_devices import ApprovalScope, DeviceRecord

from .support import AGENT_ID
from .support_files import FolderStore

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
    def __init__(self, root: Path) -> None:
        self.store = FolderStore(root)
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
