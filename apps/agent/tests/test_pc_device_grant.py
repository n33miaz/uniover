"""What the owner's grant approves in a list of devices, and everything it must leave alone."""

import asyncio
import json
from pathlib import Path

import pytest

from uniover_agent.adapters.pc_device_store import JsonDeviceStore
from uniover_agent.core.pc import devices
from uniover_agent.core.pc.devices import (
    APPROVED,
    DENIED,
    RETIRED,
    DeviceApprovals,
    DeviceDecision,
    device_key,
)
from uniover_agent.ports.pc_devices import (
    ORIGIN_ASKED,
    ORIGIN_GRANT,
    ApprovalScope,
    DeviceRecord,
)

OK, PENDING, NO, UNKNOWN = (
    DeviceDecision.APPROVED,
    DeviceDecision.PENDING,
    DeviceDecision.DENIED,
    DeviceDecision.UNKNOWN,
)
FILE = "devices.json"


class Grant:
    def __init__(self) -> None:
        self.on = True
        self.told: list[tuple[str, str]] = []
        self.distrusted = 0

    def allows(self, device: str) -> bool:
        return self.on and not self.distrusted

    def approved(self, device: str, name: str) -> None:
        self.told.append((device, name))

    def distrust(self) -> None:
        self.distrusted += 1

    def loss_saved(self) -> bool:
        return True


class Prompt:
    """The window of the PC; with no answer it stays open."""

    def __init__(self) -> None:
        self.asked: list[str] = []
        self.answer: bool | None = None

    async def ask(
        self, name: str, scope: ApprovalScope = ApprovalScope.CONTROL, code: str = ""
    ) -> bool | None:
        self.asked.append(name)
        if self.answer is None:
            await asyncio.Event().wait()
        return self.answer

    async def aclose(self) -> None: ...


class Lab:
    def __init__(self, folder: Path) -> None:
        self.path = folder / FILE
        self.now = 1000.0
        self.grant, self.prompt = Grant(), Prompt()
        self.list = self.again()

    def again(self) -> DeviceApprovals:
        self.list = DeviceApprovals(
            JsonDeviceStore(self.path),
            self.prompt,
            now=lambda: self.now,
            ask_on_pc=True,
            grant=self.grant,
        )
        return self.list

    def records(self) -> dict[str, DeviceRecord]:
        return JsonDeviceStore(self.path).load()

    async def answered(self, answer: bool, device: str, peer: str | None = None) -> None:
        """The owner answers about a device the grant does not reach."""
        self.grant.on, self.prompt.answer = False, answer
        if peer is None:
            self.list.check(device, "A")
        else:
            self.list.check_known_peer(device, "A", peer)
        await asyncio.gather(*(task for _, task in self.list._asking.values()))
        self.grant.on, self.prompt.answer = True, None
        self.prompt.asked.clear()


@pytest.fixture
def lab(tmp_path: Path) -> Lab:
    return Lab(tmp_path)


async def test_a_new_device_is_approved_without_a_window_and_says_where_it_came_from(
    lab: Lab, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level("INFO")
    assert lab.list.check("new", "My Phone") is OK
    assert lab.prompt.asked == []
    record = lab.records()[device_key("new")]
    assert (record.state, record.origin) == (APPROVED, ORIGIN_GRANT)
    assert lab.grant.told == [(device_key("new"), "My Phone")]
    assert "pelo dono" not in caplog.text
    assert "pela permissão dos arquivos" in caplog.text
    assert "My Phone" not in caplog.text
    # The second time there is a record: nothing else is told.
    assert lab.list.check("new", "My Phone") is OK
    assert len(lab.grant.told) == 1


async def test_without_the_grant_each_device_is_asked_about(lab: Lab) -> None:
    lab.grant.on = False
    assert lab.list.check("new", "A") is PENDING
    await asyncio.sleep(0)
    assert lab.prompt.asked == ["A"]
    # With its window open the device is not new: the owner answers, not the grant.
    lab.grant.on = True
    assert lab.list.check("new", "A") is PENDING
    await lab.list.aclose()


async def test_another_key_of_a_known_device_is_asked_about(lab: Lab) -> None:
    assert lab.list.check_known_peer("phone", "A", "key-1") is OK
    assert lab.list.check_known_peer("phone", "A", "key-1") is OK
    assert lab.list.check_known_peer("phone", "A", "key-2") is PENDING
    await asyncio.sleep(0)
    assert lab.prompt.asked == ["A"]
    assert len(lab.grant.told) == 1
    await lab.list.aclose()


async def test_a_device_with_a_key_that_proves_none_stays_refused(lab: Lab) -> None:
    assert lab.list.check_known_peer("phone", "A", "key-1") is OK
    assert lab.list.check_known_peer("phone", "A", None) is UNKNOWN
    assert lab.prompt.asked == []


async def test_a_device_known_only_by_its_key_is_not_new(lab: Lab) -> None:
    lab.list._records[f"{device_key('phone')}@key-1"] = DeviceRecord(APPROVED, "A", 1.0)
    assert lab.list.check("phone", "A") is PENDING
    await lab.list.aclose()


@pytest.mark.parametrize("scope", [ApprovalScope.SCREEN, ApprovalScope.POWER])
async def test_the_grant_is_only_about_what_the_list_is_for(lab: Lab, scope: ApprovalScope) -> None:
    assert lab.list.check("phone", "A", scope) is PENDING
    await lab.list.aclose()


async def test_a_refused_device_is_asked_again_after_the_hour_and_never_granted(lab: Lab) -> None:
    await lab.answered(False, "phone")
    assert lab.list.check("phone", "A") is NO
    lab.now += devices.DENIED_TTL_SECONDS + 1
    assert lab.list.check("phone", "A") is PENDING
    assert lab.grant.told == []
    await lab.list.aclose()


async def test_the_key_of_a_device_leaves_with_the_permission_of_the_grant(lab: Lab) -> None:
    await lab.answered(True, "asked")
    assert lab.list.check_known_peer("asked", "A", "key-a") is OK
    assert lab.list.check_known_peer("granted", "B", "key-b") is OK
    origins = {key.partition("@")[2]: r.origin for key, r in lab.records().items() if "@" in key}
    assert origins == {"key-a": ORIGIN_ASKED, "key-b": ORIGIN_GRANT}
    lab.list.forget_granted()
    assert set(lab.records()) == {device_key("asked"), f"{device_key('asked')}@key-a"}


async def test_what_the_grant_of_before_approved_is_told_apart_by_its_time(lab: Lab) -> None:
    lab.list.check("old", "A")
    lab.now += 10
    lab.list.check("new", "B")
    lab.list.forget_granted(before=lab.now)
    assert set(lab.records()) == {device_key("new")}


async def test_suspended_nobody_passes_nobody_is_asked_and_the_answers_stay(lab: Lab) -> None:
    await lab.answered(True, "asked")
    lab.grant.on = False
    assert lab.list.check("waiting", "W") is PENDING
    await asyncio.sleep(0)
    lab.list.suspend(True)
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert lab.list._asking == {}
    lab.prompt.asked.clear()
    for device in ("asked", "waiting", "new"):
        assert lab.list.check(device, "A") is UNKNOWN
        assert lab.list.check_known_peer(device, "A", "key") is UNKNOWN
        assert lab.list.approved_name(device) is None
    assert lab.prompt.asked == []
    lab.list.suspend(False)
    assert lab.list.check("asked", "A") is OK


@pytest.mark.parametrize(
    "text",
    [
        "{ not json",
        "[]",
        '{"devices": []}',
        '{"devices": {"abc": {"state": "maybe", "name": "A", "at": 1}}}',
        '{"devices": {"abc": {"state": "denied", "name": "A"}}}',
    ],
)
async def test_a_list_that_cannot_be_read_whole_ends_the_grant(lab: Lab, text: str) -> None:
    lab.path.write_text(text, encoding="utf-8")
    lab.again()
    assert lab.grant.distrusted == 1
    assert lab.list.check("phone", "A") is PENDING
    await lab.list.aclose()


def test_no_list_yet_and_the_list_of_an_earlier_agent_are_whole(lab: Lab) -> None:
    store = JsonDeviceStore(lab.path)
    assert (store.load(), store.intact()) == ({}, True)
    lab.path.write_text(
        '{"version": 1, "devices": {"abc": {"state": "approved", "name": "A", "at": 1}}}',
        encoding="utf-8",
    )
    assert store.load() == {"abc": DeviceRecord(APPROVED, "A", 1.0, ORIGIN_ASKED)}
    assert store.intact()


async def test_trimming_never_makes_a_refused_or_bound_device_new(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(devices, "MAX_RECORDS", 4)
    await lab.answered(False, "refused")
    lab.now += 1
    assert lab.list.check_known_peer("bound", "B", "key-1") is OK
    for index in range(6):
        lab.now += 1
        assert lab.list.check(f"other-{index}", "O") is OK
    lab.now += devices.DENIED_TTL_SECONDS + 1
    again = lab.again()
    live = [record for record in lab.records().values() if record.state != RETIRED]
    assert len(live) == 4
    assert lab.records()[device_key("refused")].state == RETIRED
    # Only the plain approvals that left may be granted again.
    assert device_key("other-0") not in lab.records()
    assert again.check("refused", "A") is PENDING
    assert again.check("bound", "B") is PENDING
    assert again.has_refusal()
    await again.aclose()


async def test_too_many_retired_devices_end_the_grant_and_not_the_memory_of_them(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(devices, "MAX_RECORDS", 2)
    monkeypatch.setattr(devices, "MAX_RETIRED", 2)
    for index in range(4):
        lab.now += 1
        assert lab.list.check_known_peer(f"phone-{index}", "A", "key") is OK
    assert lab.grant.distrusted == 1


async def test_without_a_grant_the_list_trims_as_before(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(devices, "MAX_RECORDS", 2)
    path = tmp_path / FILE
    now = iter(range(100))
    plain = DeviceApprovals(JsonDeviceStore(path), Prompt(), now=lambda: float(next(now)))
    for index in range(4):
        plain.check(f"phone-{index}", "A")
    saved = json.loads(path.read_text(encoding="utf-8"))["devices"]
    assert list(saved) == [device_key("phone-2"), device_key("phone-3")]
    assert all(set(item) == {"state", "name", "at"} for item in saved.values())


def test_a_denied_record_keeps_its_meaning_in_the_file(lab: Lab) -> None:
    JsonDeviceStore(lab.path).save({"abc": DeviceRecord(DENIED, "A", 1.0)})
    assert lab.records() == {"abc": DeviceRecord(DENIED, "A", 1.0)}
