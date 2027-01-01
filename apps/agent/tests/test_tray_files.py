"""The files in the tray: what the item does and the two notices, each given once."""

from dataclasses import replace
from datetime import datetime, timedelta
from pathlib import Path

import pytest

from uniover_agent.adapters.pc_files_grant import ASK_FILE, FilesGrantFile, GrantState
from uniover_agent.adapters.tray_controller import (
    FILES_FAILED,
    FILES_NO_AGENT,
    FILES_TITLE,
    TrayController,
)
from uniover_agent.adapters.tray_files import TOLD_FILE, FilesTray, device_message, on_message
from uniover_agent.core.tray_model import HEARTBEAT_STALE, FilesItem

from .support_tray_controller import World

AT = 1_798_815_600.0  # a moment in January 2027
DAY = f"{datetime.fromtimestamp(AT).astimezone():%d/%m/%Y}"


class Tray:
    def __init__(self, base: Path) -> None:
        self.world = World(base)
        self.file = FilesGrantFile(base)
        self.stopped: list[int] = []
        self.refusal = ""
        self.again()

    def again(self) -> TrayController:
        env = self.world.env()
        env.files_off = self._off
        self.controller = TrayController(env)
        return self.controller

    def _off(self) -> str:
        self.stopped.append(1)
        return self.refusal

    def write(self, state: GrantState, at: float = AT) -> None:
        self.file.write(state, "update", api_url="https://a.test", agent_id="pc", at=at)

    def note(self, device: str, name: str) -> None:
        self.file.note_approved(device, name, api_url="https://a.test", agent_id="pc")

    @property
    def balloons(self) -> list[str]:
        return [text for text, title in self.world.balloons if title == FILES_TITLE]

    async def settled(self) -> None:
        """The work of the click ends in its own thread."""
        assert self.controller._files_busy.acquire(timeout=5)
        self.controller._files_busy.release()


@pytest.fixture
def tray(tmp_path: Path) -> Tray:
    return Tray(tmp_path)


def test_the_item_follows_the_record_and_keeps_the_date_in_sight(tray: Tray) -> None:
    def item() -> FilesItem | None:
        return tray.controller.refresh(announce=False).files

    assert item() is None
    tray.write("on")
    assert item() == FilesItem("off", DAY)
    tray.write("ask")
    assert item() == FilesItem("off")
    tray.write("off")
    assert item() == FilesItem("on")


def test_the_notice_comes_once_with_date_and_time_also_after_the_icon_opens_again(
    tray: Tray,
) -> None:
    tray.write("on")
    tray.controller.refresh(announce=False)
    assert tray.balloons == []
    for _ in range(3):
        tray.controller.refresh()
    hour = f"{datetime.fromtimestamp(AT).astimezone():%H:%M}"
    assert tray.balloons == [on_message(AT)]
    assert DAY in tray.balloons[0]
    assert hour in tray.balloons[0]
    tray.again().refresh()
    assert len(tray.balloons) == 1
    # Turned off and on again is another moment.
    tray.write("off")
    tray.controller.refresh()
    tray.write("on", AT + 60)
    tray.controller.refresh()
    assert tray.balloons == [on_message(AT), on_message(AT + 60)]


@pytest.mark.parametrize("state", ["ask", "off"])
def test_without_the_grant_nothing_is_told(tray: Tray, state: GrantState) -> None:
    tray.write(state)
    tray.note("d1", "Phone")
    tray.controller.refresh()
    assert tray.balloons == []


def test_each_new_device_is_told_the_first_time(tray: Tray) -> None:
    tray.write("on")
    tray.controller.refresh()
    tray.note("d1", "Phone 1")
    tray.note("d2", "Phone 2")
    for _ in range(4):
        tray.controller.refresh()
    assert tray.balloons[1:] == [device_message("Phone 1"), device_message("Phone 2")]
    tray.again()
    for _ in range(3):
        tray.controller.refresh()
    assert len(tray.balloons) == 3
    tray.note("d3", "Phone 3")
    tray.controller.refresh()
    assert tray.balloons[3:] == [device_message("Phone 3")]


def test_a_device_noted_under_another_pairing_is_never_told(tray: Tray) -> None:
    tray.write("on")
    tray.controller.refresh()
    for api_url, agent_id in (("https://a.test", "before"), ("https://b.test", "pc")):
        tray.file.note_approved("d1", "Phone", api_url=api_url, agent_id=agent_id)
        tray.controller.refresh()
    assert tray.balloons == [on_message(AT)]


def test_a_notice_that_was_not_delivered_is_tried_again(tray: Tray) -> None:
    tray.write("on")
    tray.world.deliver = False
    tray.controller.refresh()
    tray.world.deliver = True
    tray.world.balloons.clear()
    tray.controller.refresh()
    assert tray.balloons == [on_message(AT)]


def test_a_memory_that_cannot_be_written_does_not_repeat_in_this_run(
    tray: Tray, tmp_path: Path
) -> None:
    tray.write("on")
    (tmp_path / "runtime" / TOLD_FILE).mkdir()
    tray.controller.refresh()
    # Unreadable: better late than twice.
    assert tray.balloons == []
    (tmp_path / "runtime" / TOLD_FILE).rmdir()
    tray.controller.refresh()
    (tmp_path / "runtime" / TOLD_FILE).unlink()
    tray.controller.refresh()
    assert len(tray.balloons) == 1


@pytest.mark.parametrize("text", ["{", "[]", '{"on": "x", "devices": 3}'])
def test_a_torn_memory_starts_again(tmp_path: Path, text: str) -> None:
    file = FilesGrantFile(tmp_path)
    file.write("on", "pc", api_url="https://a.test", agent_id="pc", at=AT)
    (tmp_path / "runtime" / TOLD_FILE).write_text(text, encoding="utf-8")
    said: list[str] = []

    def notify(message: str) -> bool:
        said.append(message)
        return True

    FilesTray(tmp_path).tell(notify)
    assert said == [on_message(AT)]


async def test_off_runs_the_command_once_and_says_only_what_went_wrong(tray: Tray) -> None:
    tray.controller.handle("files", "off")
    await tray.settled()
    assert tray.stopped == [1]
    assert tray.balloons == []
    tray.refusal = FILES_FAILED
    tray.controller.handle("files", "off")
    await tray.settled()
    assert tray.balloons == [FILES_FAILED]


def test_on_only_asks_the_agent_for_its_window(tray: Tray, tmp_path: Path) -> None:
    ask = tmp_path / "runtime" / ASK_FILE
    for age in (None, HEARTBEAT_STALE + timedelta(seconds=1)):
        tray.world.inputs = replace(tray.world.inputs, heartbeat_age=age)
        tray.controller.handle("files", "on")
        assert not ask.exists()
    assert tray.balloons == [FILES_NO_AGENT] * 2
    tray.world.inputs = replace(tray.world.inputs, heartbeat_age=timedelta(seconds=30))
    tray.controller.handle("files", "on")
    assert ask.exists()
    # The tray never turns them on by itself.
    assert tray.file.read() is None
    assert tray.stopped == []


def test_a_click_that_says_nothing_known_is_a_failure_of_the_item(tray: Tray) -> None:
    tray.controller.handle("files", "maybe")
    assert [kind for kind, _, _ in tray.world.records] == ["tray.action_failed"]
    assert tray.stopped == []
