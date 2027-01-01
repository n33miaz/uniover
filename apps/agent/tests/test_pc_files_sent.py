"""The copies the PC placed for the phone leave after the phone has them; nothing else does."""

import asyncio
import json
from collections.abc import AsyncIterator
from pathlib import Path

import pytest

from uniover_agent.adapters.pc_files_sent import SentCopies
from uniover_agent.core.pc.files.frames import BLOCK_BYTES
from uniover_agent.core.pc.files.paths import FileRefusedError

from .support_files import FolderStore
from .support_pc_files_service import FIRST, SECOND, Lab, until

HOUR = 3600
SIZE = 2 * BLOCK_BYTES + 1
NAME = ("report.pdf",)


class Desk:
    """A file of the user, its copy in the exchange folder and a clock."""

    def __init__(self, folder: Path) -> None:
        (folder / "inbox").mkdir()
        self.records = folder / "records"
        self.original = folder / NAME[0]
        self.original.write_bytes(b"x" * SIZE)
        self.store = FolderStore(folder / "inbox")
        self.copy = self.store.root / NAME[0]
        self.copy.write_bytes(self.original.read_bytes())
        self.now = 1_000_000.0
        self.openings = 0
        self.sent = self.reopened()

    def reopened(self, hours: float = 24) -> SentCopies:
        """As after a restart of the agent."""
        return SentCopies(self.records, self._open, hours * HOUR, now=lambda: self.now)

    def _open(self) -> FolderStore:
        self.openings += 1
        return self.store


@pytest.fixture
def desk(tmp_path: Path) -> Desk:
    return Desk(tmp_path)


def test_a_downloaded_copy_leaves_only_after_the_delay_and_the_original_stays(desk: Desk) -> None:
    desk.sent.note(NAME)
    desk.sent.downloaded(desk.store, NAME)
    desk.now += 24 * HOUR - 1
    assert desk.sent.expire() == 0
    assert desk.copy.exists()
    desk.now += 1
    assert desk.sent.expire() == 1
    assert not desk.copy.exists()
    assert desk.original.read_bytes() == b"x" * SIZE
    assert list(desk.records.iterdir()) == []


def test_the_delay_is_a_parameter_and_survives_a_restart(desk: Desk) -> None:
    desk.sent.note(NAME)
    desk.sent.downloaded(desk.store, NAME)
    desk.now += 2 * HOUR
    assert desk.reopened(hours=3).expire() == 0
    assert desk.reopened(hours=2).expire() == 1


def test_a_copy_that_nobody_downloaded_stays(desk: Desk) -> None:
    desk.sent.note(NAME)
    desk.now += 1000 * HOUR
    assert desk.sent.expire() == 0
    assert desk.copy.exists()


def test_a_file_the_user_put_there_never_leaves(desk: Desk) -> None:
    desk.sent.downloaded(desk.store, NAME)
    desk.now += 1000 * HOUR
    assert desk.sent.expire() == 0
    assert desk.copy.exists()
    # Nothing to do: the folder of the user is not even opened.
    assert desk.openings == 0


@pytest.mark.parametrize("change", ["edited", "replaced", "renamed"])
@pytest.mark.parametrize("when", ["before", "after"])
def test_a_copy_the_user_touched_is_a_file_of_the_user(desk: Desk, change: str, when: str) -> None:
    def touch() -> Path:
        if change == "edited":
            desk.copy.write_bytes(b"new text")
        elif change == "replaced":
            other = desk.copy.with_name("other")
            other.write_bytes(desk.original.read_bytes())
            other.replace(desk.copy)
        else:
            return desk.copy.rename(desk.copy.with_name("kept.pdf"))
        return desk.copy

    desk.sent.note(NAME)
    kept = touch() if when == "before" else desk.copy
    if kept.name == NAME[0]:
        desk.sent.downloaded(desk.store, NAME)
    if when == "after":
        kept = touch()
    desk.now += 1000 * HOUR
    assert desk.sent.expire() == 0
    assert kept.exists()
    assert list(desk.records.iterdir()) == []


def test_a_copy_in_use_waits_for_the_next_time(desk: Desk, monkeypatch: pytest.MonkeyPatch) -> None:
    desk.sent.note(NAME)
    desk.sent.downloaded(desk.store, NAME)
    desk.now += 25 * HOUR

    def busy(*_: object) -> bool:
        raise FileRefusedError("busy")

    with monkeypatch.context() as patch:
        patch.setattr(desk.store, "discard", busy)
        assert desk.sent.expire() == 0
    assert desk.sent.expire() == 1


@pytest.mark.parametrize(
    "text",
    [
        "{",
        "[]",
        json.dumps({"path": "report.pdf", "at": 1}),
        json.dumps({"path": [], "at": 1}),
        json.dumps({"path": ["report.pdf"], "at": "1"}),
        json.dumps({"path": ["report.pdf"], "at": True}),
    ],
)
def test_a_damaged_record_removes_nothing(desk: Desk, text: str) -> None:
    desk.sent.note(NAME)
    (record,) = desk.records.iterdir()
    record.write_text(text, encoding="utf-8")
    desk.now += 1000 * HOUR
    assert desk.sent.expire() == 0
    assert desk.copy.exists()
    assert list(desk.records.iterdir()) == []


# Through the service, as the phone asks


@pytest.fixture
async def lab(desk: Desk) -> AsyncIterator[Lab]:
    lab = Lab(desk.store.root, sent=desk.sent)
    assert await lab.ask("pc.files.roots.query.v1", {}) == "device_pending"
    await until(lambda: bool(lab.records.saved))
    lab.transport.sent.clear()
    lab.service.start()
    yield lab
    await lab.service.aclose()
    await lab.lane.aclose()


async def turns() -> None:
    """Time for a few rounds of the removal."""
    await asyncio.sleep(0.1)


async def test_the_confirmation_of_the_phone_starts_the_delay(desk: Desk, lab: Lab) -> None:
    desk.sent.note(NAME)
    assert await lab.get(NAME[0]) == "ok"
    await lab.open_control()
    assert await lab.offer() == "ok"
    lab.channels[0].on_end(FIRST, True)
    assert await lab.get(NAME[0], SIZE) == "ok"
    assert lab.answers("pc.files.get.ready.v1")[-1]["offset"] == SIZE
    await turns()
    assert desk.copy.exists()
    desk.now += 24 * HOUR
    await until(lambda: not desk.copy.exists())
    assert desk.original.exists()


@pytest.mark.parametrize("offset", [0, BLOCK_BYTES, 2 * BLOCK_BYTES])
async def test_a_partial_download_keeps_the_copy(desk: Desk, lab: Lab, offset: int) -> None:
    desk.sent.note(NAME)
    assert await lab.get(NAME[0]) == "ok"
    assert await lab.get(NAME[0], offset) == "ok"
    desk.now += 1000 * HOUR
    lab.now += 31
    await turns()
    assert desk.copy.exists()


async def test_the_end_of_the_sending_alone_is_not_a_confirmation(desk: Desk, lab: Lab) -> None:
    desk.sent.note(NAME)
    assert await lab.get(NAME[0]) == "ok"
    await lab.open_control()
    assert await lab.offer() == "ok"
    lab.channels[0].on_end(FIRST, True)
    desk.now += 1000 * HOUR
    await turns()
    assert desk.copy.exists()


async def test_a_confirmation_of_an_unknown_transfer_counts_for_nothing(
    desk: Desk, lab: Lab
) -> None:
    desk.sent.note(NAME)
    assert await lab.get(NAME[0], SIZE) == "ok"
    assert lab.answers("pc.files.get.ready.v1")[-1]["offset"] == 0
    desk.now += 1000 * HOUR
    lab.now += 31
    await turns()
    assert desk.copy.exists()


async def test_a_file_of_the_user_stays_after_the_confirmation(desk: Desk, lab: Lab) -> None:
    assert await lab.get(NAME[0]) == "ok"
    assert await lab.get(NAME[0], SIZE) == "ok"
    desk.now += 1000 * HOUR
    await turns()
    assert desk.copy.exists()


async def test_a_confirmation_does_not_wait_for_the_next_transfer(desk: Desk, lab: Lab) -> None:
    desk.sent.note(NAME)
    assert await lab.get(NAME[0]) == "ok"
    await lab.open_control()
    assert await lab.offer() == "ok"
    lab.channels[0].on_end(FIRST, True)
    assert await lab.put(SECOND) == "ok"
    assert await lab.get(NAME[0], SIZE) == "ok"
    desk.now += 24 * HOUR
    # Nothing leaves while a transfer uses the channel.
    await turns()
    assert desk.copy.exists()
    lab.channels[0].on_end(SECOND, True)
    await until(lambda: not desk.copy.exists())
