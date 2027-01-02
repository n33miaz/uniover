"""What ends or limits what a device may do with files when an approval is missing or ends."""

import uuid
from collections.abc import Callable
from dataclasses import replace
from typing import Any

import pytest

from uniover_agent.core.pc.files.paths import FileRefusedError
from uniover_agent.core.pc.files.transfer import finish

from .support_pc_files_service import (
    DEVICE,
    DOCUMENTS,
    FIRST,
    OTHER,
    SECOND,
    SESSION,
    Lab,
    until,
)
from .support_pc_files_service import lab as lab  # noqa: PLC0414 - fixture
from .support_pc_files_service import managed as managed  # noqa: PLC0414 - fixture
from .support_pc_files_service import manager as manager  # noqa: PLC0414 - fixture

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
