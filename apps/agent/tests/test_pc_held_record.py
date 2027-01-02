"""What a program ended by force held on the PC: the record it leaves and what the next one does."""

import json
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters.installation import installation_base
from uniover_agent.adapters.pc_held_record import RENEW_SECONDS, HeldRecord
from uniover_agent.adapters.pc_windows import Sender
from uniover_agent.adapters.secure_desktop_client import ENV_FLAG
from uniover_agent.composition.pc import _windows_pc_input
from uniover_agent.config import Settings

from .test_pc_windows_shared import (
    ALT_UP,
    KEY_UP,
    LEFT_UP,
    Flaky,
    PartialSendError,
    RawInput,
    Recorder,
    Timers,
    WindowsPcInput,
)

NOW = 1_800_000_000.0
LEFT_ALT, RIGHT_ALT, LEFT_SHIFT, LEFT_BUTTON, RIGHT_BUTTON = 0xA4, 0xA5, 0xA0, 0x01, 0x02
LEFT_ALT_UP = RawInput("keyboard", flags=KEY_UP, vk=LEFT_ALT)


def record_in(folder: Path, **options: Any) -> HeldRecord:
    values: dict[str, Any] = {"session": lambda: 1, "uptime": lambda: None, "now": lambda: NOW}
    return HeldRecord(folder, **(values | options))


def recorded_input(
    send: Sender, *, held_record: HeldRecord | None = None, **options: Any
) -> WindowsPcInput:
    pc = WindowsPcInput(send, **options)
    pc.held_record = held_record
    return pc


def held_on_disk(folder: Path) -> list[str]:
    held = json.loads((folder / "pc-held.json").read_text(encoding="utf-8"))["held"]
    assert isinstance(held, list)
    return held


def killed_while(folder: Path, hold: Callable[[WindowsPcInput], None]) -> None:
    """A program that held something and never got to release it."""
    record = record_in(folder)
    hold(recorded_input(Recorder(), start_timer=Timers(), held_record=record))
    record.settle()


def next_program(folder: Path, *pressed: int, **options: Any) -> list[list[RawInput]]:
    """What the next program sends at its start, with `pressed` down on the PC."""
    sent = Recorder()
    recorded_input(
        sent,
        start_timer=Timers(),
        key_probe=lambda vk: vk in pressed,
        held_record=record_in(folder, **options),
    ).release_orphans()
    return sent.batches


def hold_alt(pc: WindowsPcInput) -> None:
    pc.key("ALT", [], action="DOWN")


def test_the_next_program_releases_the_modifier_and_the_button_that_were_held(
    tmp_path: Path,
) -> None:
    def hold(pc: WindowsPcInput) -> None:
        hold_alt(pc)
        pc.click("LEFT", "DOWN")

    killed_while(tmp_path, hold)
    assert next_program(tmp_path, LEFT_ALT, LEFT_BUTTON) == [[LEFT_UP, LEFT_ALT_UP]]


def test_what_a_person_holds_and_the_record_does_not_say_stays_held(tmp_path: Path) -> None:
    person = (RIGHT_ALT, LEFT_SHIFT, RIGHT_BUTTON)
    assert next_program(tmp_path, *person) == [], "no record"
    killed_while(tmp_path, hold_alt)
    assert next_program(tmp_path, LEFT_ALT, *person) == [[LEFT_ALT_UP]]


def test_an_input_without_a_record_releases_nothing_of_another_program() -> None:
    sent = Recorder()
    recorded_input(sent, start_timer=Timers(), key_probe=lambda vk: True).release_orphans()
    assert sent.batches == []


def test_what_is_recorded_but_no_longer_down_is_not_released(tmp_path: Path) -> None:
    killed_while(tmp_path, hold_alt)
    assert next_program(tmp_path) == []


def test_the_record_is_used_only_once(tmp_path: Path) -> None:
    killed_while(tmp_path, hold_alt)
    assert len(next_program(tmp_path, LEFT_ALT)) == 1
    assert next_program(tmp_path, LEFT_ALT) == []
    assert list(tmp_path.iterdir()) == []


def test_a_record_that_cannot_be_moved_away_is_not_used(tmp_path: Path) -> None:
    killed_while(tmp_path, hold_alt)

    def busy(source: Path, target: Path) -> None:
        raise PermissionError("in use")

    assert next_program(tmp_path, LEFT_ALT, replace=busy) == []


@pytest.mark.parametrize(
    "content",
    [
        b"",
        b'{"held": ["AL',
        b"\xff\xfe\x00",
        b"[]",
        b'{"held": "ALT", "at": 1800000000, "session": 1}',
        b'{"held": ["ALT", "Q"], "at": 1800000000, "session": 1}',
        b'{"held": [["ALT"]], "at": 1800000000, "session": 1}',
        b'{"held": ["ALT"], "at": "now", "session": 1}',
        b'{"held": ["ALT"], "at": NaN, "session": 1}',
        b'{"held": ["ALT"], "at": 1800000000, "session": 1}' + b" " * 2000,
    ],
)
def test_a_damaged_record_is_ignored(tmp_path: Path, content: bytes) -> None:
    (tmp_path / "pc-held.json").write_bytes(content)
    assert next_program(tmp_path, LEFT_ALT) == []


@pytest.mark.parametrize(("age", "valid"), [(299, True), (301, False), (-60, False)])
def test_a_record_of_some_minutes_ago_or_of_the_future_is_ignored(
    tmp_path: Path, age: float, valid: bool
) -> None:
    killed_while(tmp_path, hold_alt)
    assert bool(next_program(tmp_path, LEFT_ALT, now=lambda: NOW + age)) is valid


@pytest.mark.parametrize("session", [2, None])
def test_a_record_of_another_windows_session_is_ignored(
    tmp_path: Path, session: int | None
) -> None:
    killed_while(tmp_path, hold_alt)
    assert next_program(tmp_path, LEFT_ALT, session=lambda: session) == []


def test_a_record_from_before_windows_started_is_ignored(tmp_path: Path) -> None:
    killed_while(tmp_path, hold_alt)
    later: dict[str, Any] = {"now": lambda: NOW + 60}
    assert next_program(tmp_path, LEFT_ALT, uptime=lambda: 30.0, **later) == []


def test_only_modifiers_and_buttons_are_recorded_never_what_was_typed(tmp_path: Path) -> None:
    flaky = Flaky()
    record = record_in(tmp_path)
    pc = recorded_input(flaky, start_timer=Timers(), held_record=record)
    pc.type_text("segredo")
    pc.key("Q", ["CTRL"])
    record.settle()
    assert list(tmp_path.iterdir()) == [], "what is pressed and released at once is not recorded"
    flaky.accept = [1, 0]  # one letter goes in without its release, and the release is refused
    with pytest.raises(PartialSendError):
        pc.type_text("s")
    hold_alt(pc)
    record.settle()
    assert held_on_disk(tmp_path) == ["ALT"]


def test_the_record_is_emptied_when_everything_is_released(tmp_path: Path) -> None:
    record = record_in(tmp_path)
    pc = recorded_input(Recorder(), start_timer=Timers(), held_record=record)
    hold_alt(pc)
    pc.click("RIGHT", "DOWN")
    record.settle()
    assert held_on_disk(tmp_path) == ["ALT", "RIGHT"]
    pc.key("ALT", [], action="UP")
    record.settle()
    assert held_on_disk(tmp_path) == ["RIGHT"]
    pc.release_all()
    record.settle()
    assert held_on_disk(tmp_path) == []
    assert next_program(tmp_path, LEFT_ALT, RIGHT_BUTTON) == []


def test_a_release_done_by_the_retry_timer_also_empties_the_record(tmp_path: Path) -> None:
    flaky, timers, record = Flaky(), Timers(), record_in(tmp_path)
    pc = recorded_input(flaky, start_timer=timers, held_record=record)
    hold_alt(pc)
    flaky.refuse_all = True
    with pytest.raises(OSError, match="recusou"):
        pc.key("ALT", [], action="UP")
    record.settle()
    assert held_on_disk(tmp_path) == ["ALT"]
    flaky.refuse_all = False
    timers.fire_last()
    record.settle()
    assert flaky.batches[-1] == [ALT_UP]
    assert held_on_disk(tmp_path) == []


def test_a_release_that_windows_refuses_is_tried_again_and_stays_recorded(tmp_path: Path) -> None:
    killed_while(tmp_path, hold_alt)
    flaky, timers, record = Flaky(), Timers(), record_in(tmp_path)
    flaky.refuse_all = True
    pc = recorded_input(
        flaky, start_timer=timers, key_probe=lambda vk: vk == LEFT_ALT, held_record=record
    )
    pc.release_orphans()
    record.settle()
    assert held_on_disk(tmp_path) == ["ALT"]
    flaky.refuse_all = False
    timers.fire_last()
    record.settle()
    assert flaky.batches == [[LEFT_ALT_UP]]
    assert held_on_disk(tmp_path) == []
    assert timers.live() == []


def test_a_keyboard_state_that_cannot_be_read_never_stops_the_start(tmp_path: Path) -> None:
    killed_while(tmp_path, hold_alt)

    def broken(vk: int) -> bool:
        raise OSError("sem acesso ao estado do teclado")

    sent = Recorder()
    recorded_input(
        sent, start_timer=Timers(), key_probe=broken, held_record=record_in(tmp_path)
    ).release_orphans()
    assert sent.batches == []


def test_a_long_hold_renews_its_record(tmp_path: Path) -> None:
    clock = [0.0]
    record = record_in(tmp_path, now=lambda: NOW + clock[0], monotonic=lambda: clock[0])
    pc = recorded_input(Recorder(), start_timer=Timers(), held_record=record)
    pc.click("LEFT", "DOWN")
    for _ in range(10):
        clock[0] += RENEW_SECONDS
        pc.move(0, 0)  # the sign of life of the app during a drag
        record.settle()
    assert next_program(tmp_path, LEFT_BUTTON, now=lambda: NOW + clock[0] + 10) == [[LEFT_UP]]


def test_a_slow_disk_does_not_hold_a_key_and_the_last_state_wins(tmp_path: Path) -> None:
    disk = threading.Event()

    def slow(source: Path, target: Path) -> None:
        assert disk.wait(10)
        source.replace(target)

    record = record_in(tmp_path, replace=slow)
    sent = Recorder()
    pc = recorded_input(sent, start_timer=Timers(), held_record=record)
    hold_alt(pc)
    pc.click("LEFT", "DOWN")
    pc.key("ALT", [], action="UP")
    assert len(sent.batches) == 3, "all sent with the disk still stopped"
    disk.set()
    record.settle()
    assert held_on_disk(tmp_path) == ["LEFT"]


def test_a_disk_that_refuses_the_record_does_not_stop_the_keys(tmp_path: Path) -> None:
    (tmp_path / "file").write_text("", encoding="utf-8")
    record = record_in(tmp_path / "file")  # a folder that cannot exist
    sent = Recorder()
    pc = recorded_input(sent, start_timer=Timers(), held_record=record)
    hold_alt(pc)
    record.settle()
    pc.release_all()
    record.settle()
    assert len(sent.batches) == 2


def test_the_program_of_windows_keeps_its_record_in_the_runtime_folder(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(ENV_FLAG, "1")  # the builder changes it: put back at the end
    for helper in (False, True):
        pc = _windows_pc_input(Settings(secure_desktop_helper=helper))
        assert pc.held_record is not None
        assert pc.held_record._path == installation_base() / "runtime" / "pc-held.json"
