"""The owner grant of the files in the agent: one acceptance for the account, and the switch."""

import asyncio
import json
import logging
import os
import time
import tomllib
import uuid
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import pc_approval_prompt
from uniover_agent.adapters.pc_device_store import JsonDeviceStore
from uniover_agent.adapters.pc_dialog import Dialog
from uniover_agent.adapters.pc_files_grant import (
    APPROVED_FILE,
    ASK_FILE,
    DEVICES_FILE,
    GRANT_FILE,
    MANAGER_DEVICES_FILE,
    MAX_APPROVED,
    FilesGrantFile,
)
from uniover_agent.adapters.pc_input_guard import GUARD
from uniover_agent.adapters.tray_files import FilesTray, on_message
from uniover_agent.composition import pc_files_access, pc_files_approval
from uniover_agent.composition.pc_files_access import FilesAccess, reset_after_pairing
from uniover_agent.composition.pc_files_approval import TurnOnPrompt, turn_on_dialog
from uniover_agent.composition.system import EXIT_FAILURE, EXIT_OK
from uniover_agent.config import Settings
from uniover_agent.core import Command
from uniover_agent.core.pc.devices import DeviceDecision, device_key
from uniover_agent.core.pc.files.messages import PC_FILES_ACCESS_CAPABILITY, PC_FILES_CAPABILITY
from uniover_agent.main import main
from uniover_agent.ports.pc import PcInputRefused
from uniover_agent.ports.pc_devices import ORIGIN_ASKED, ORIGIN_GRANT, ApprovalScope, DeviceRecord

from .support import AGENT_ID
from .test_connection_startup_edges import Run
from .test_pc_files_composition import DOCUMENTS, Agent, Desk, until

API = "https://api.example.test"
OTHER_PC = "pc-2"


class Pc:
    """A paired PC: its folder and one run of the agent after another."""

    def __init__(self, folder: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        self.desk = Desk(folder, monkeypatch)
        self.runtime = self.desk.runtime
        self.file = FilesGrantFile(self.runtime.parent)
        self.runs: list[Agent] = []
        # Asked from the start: a window stays open until the test answers.
        self.desk.owner.answers = {False: None, True: None}
        monkeypatch.setattr(pc_files_access, "LOOK_SECONDS", 0.01)

    @property
    def asked(self) -> list[bool]:
        return self.desk.owner.asked

    def start(self, *, waits: bool = False, **settings: Any) -> Agent:
        agent = self.desk.start(**{"api_url": API, "agent_id": AGENT_ID} | settings)
        assert agent.built.files_access is not None
        agent.built.files_access._look_seconds = 0.01
        agent.built.start(owner=not waits)
        self.runs.append(agent)
        return agent

    async def again(self, **settings: Any) -> Agent:
        await self.stop()
        return self.start(**settings)

    async def stop(self) -> None:
        while self.runs:
            await self.runs.pop().close()

    def state(self) -> tuple[str, str] | None:
        grant = self.file.read()
        return None if grant is None else (grant.state, grant.how)

    def records(self, name: str = DEVICES_FILE) -> dict[str, DeviceRecord]:
        return JsonDeviceStore(self.runtime / name).load()

    def config(self) -> dict[str, Any]:
        path = Path(os.environ["UNIOVER_CONFIG_FILE"])
        return tomllib.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


@pytest.fixture
async def pc(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[Pc]:
    pc = Pc(tmp_path, monkeypatch)
    yield pc
    await pc.stop()


def lists(agent: Agent) -> tuple[Any, Any]:
    assert agent.files.manager_approvals is not None
    return agent.files.approvals, agent.files.manager_approvals


# The grant in the two lists


async def test_a_new_device_uses_the_files_and_the_manager_with_no_question(pc: Pc) -> None:
    agent = pc.start()
    assert await agent.ask("roots.query") == "ok"
    assert await agent.ask("list.query", folder=DOCUMENTS) == "ok"
    assert pc.asked == []
    for name in (DEVICES_FILE, MANAGER_DEVICES_FILE):
        assert [record.origin for record in pc.records(name).values()] == [ORIGIN_GRANT]


@pytest.mark.parametrize(
    "settings", [{"pc_files_owner_grant": False}, {"pc_device_prompt": True}, {"api_url": None}]
)
async def test_without_the_grant_every_device_is_asked_as_before(
    pc: Pc, settings: dict[str, Any]
) -> None:
    agent = pc.start(**settings)
    assert await agent.ask("roots.query") == "device_pending"
    assert pc.asked == [False]
    assert pc.records() == {}


async def test_with_the_question_of_every_device_on_the_key_is_still_needed(pc: Pc) -> None:
    pc.file.write("on", "installation", api_url=API, agent_id=AGENT_ID)
    agent = pc.start(pc_device_prompt=True)
    files, _ = lists(agent)
    assert agent.files.service._settings.bind_to_key
    scope = ApprovalScope.CONTROL
    assert files.check_peer("phone", "A", scope, None) is DeviceDecision.UNKNOWN
    assert files.check_peer("phone", "A", scope, "key") is DeviceDecision.PENDING


@pytest.mark.parametrize("refused_in", [0, 1])
async def test_who_was_refused_in_one_list_gets_no_grant_in_the_other(
    pc: Pc, refused_in: int
) -> None:
    agent = pc.start()
    both = lists(agent)
    key = device_key("phone")
    # An old refusal: its hour is over, so the list asks again instead of refusing.
    both[refused_in]._records[key] = DeviceRecord("denied", "A", 1.0)
    for one in both:
        assert one.check("phone", "A") is DeviceDecision.PENDING
    assert both[1 - refused_in].knows(key) is False


@pytest.mark.parametrize("name", [DEVICES_FILE, MANAGER_DEVICES_FILE])
async def test_new_session_needs_local_approval_after_a_refusal(pc: Pc, name: str) -> None:
    JsonDeviceStore(pc.runtime / name).save(
        {device_key("previous-session"): DeviceRecord("denied", "Phone", 1.0)}
    )
    agent = pc.start()
    for one in lists(agent):
        assert one.check("new-session", "Phone") is DeviceDecision.PENDING


async def test_manager_refusal_still_requires_approval_with_manager_off(pc: Pc) -> None:
    JsonDeviceStore(pc.runtime / MANAGER_DEVICES_FILE).save(
        {device_key("previous-session"): DeviceRecord("denied", "Phone", 1.0)}
    )
    agent = pc.start(pc_files_manager=False)
    assert agent.files.approvals.check("new-session", "Phone") is DeviceDecision.PENDING


@pytest.mark.parametrize("name", [DEVICES_FILE, MANAGER_DEVICES_FILE])
async def test_a_list_that_cannot_be_read_ends_the_grant_for_both(pc: Pc, name: str) -> None:
    await pc.again()
    assert pc.state() == ("on", "update")
    await pc.stop()
    (pc.runtime / name).write_text("{ torn", encoding="utf-8")
    agent = pc.start()
    assert pc.state() == ("ask", "lost")
    assert await agent.ask("roots.query") == "device_pending"
    # Another run reads the lists well, and still knows that something was lost.
    (pc.runtime / name).unlink()
    agent = await pc.again()
    assert await agent.ask("roots.query") == "device_pending"


async def test_a_lost_list_on_the_first_start_is_not_an_update_to_grant(pc: Pc) -> None:
    pc.runtime.mkdir(parents=True)
    (pc.runtime / DEVICES_FILE).write_text("{ torn", encoding="utf-8")
    pc.start()
    assert pc.state() == ("ask", "update")


@pytest.mark.parametrize(
    "text",
    [
        "{ torn",
        "[]",
        "{}",
        '{"state": "on", "at": 1, "how": "pc", "apiUrl": "https://api.example.test"}',
        '{"state": "on", "at": true, "how": "pc", "apiUrl": "x", "agentId": "y"}',
        '{"state": "yes", "at": 1, "how": "pc", "apiUrl": "x", "agentId": "y"}',
        '{"state": "on", "at": NaN, "how": "pc", "apiUrl": "x", "agentId": "y"}',
        # A date that no system can show.
        '{"state": "on", "at": 1e12, "how": "pc", "apiUrl": "https://api.example.test", '
        '"agentId": "pc-casa"}',
        "[" * 100_000,
    ],
)
async def test_a_record_that_cannot_be_read_is_no_grant_and_counts_as_used(
    pc: Pc, text: str
) -> None:
    pc.runtime.mkdir(parents=True)
    (pc.runtime / GRANT_FILE).write_text(text, encoding="utf-8")
    agent = pc.start()
    assert await agent.ask("roots.query") == "device_unknown"
    assert (pc.runtime / GRANT_FILE).read_text(encoding="utf-8") == text
    assert main(["pc-files", "grant"]) == EXIT_OK
    assert (pc.runtime / GRANT_FILE).read_text(encoding="utf-8") == text


@pytest.mark.parametrize(("api", "agent"), [(API, OTHER_PC), ("https://other.test", AGENT_ID)])
async def test_the_grant_of_another_pairing_is_none_and_what_it_approved_leaves(
    pc: Pc, api: str, agent: str
) -> None:
    pc.file.write("on", "installation", api_url=api, agent_id=agent, at=5.0)
    store = JsonDeviceStore(pc.runtime / DEVICES_FILE)
    asked = DeviceRecord("approved", "B", 6.0)
    store.save({"old": DeviceRecord("approved", "A", 6.0, ORIGIN_GRANT), "kept": asked})
    run = pc.start()
    assert await run.ask("roots.query") == "device_pending"
    assert pc.records() == {"kept": asked}


async def test_what_an_agent_wrote_back_from_an_older_grant_is_not_kept(pc: Pc) -> None:
    pc.file.write("on", "installation", api_url=API, agent_id=AGENT_ID, at=100.0)
    JsonDeviceStore(pc.runtime / DEVICES_FILE).save(
        {"old": DeviceRecord("approved", "A", 99.0, ORIGIN_GRANT)}
    )
    pc.start()
    assert pc.records() == {}


# The pairing


async def test_a_new_pairing_takes_the_grant_and_its_devices_before_it_is_valid(pc: Pc) -> None:
    agent = pc.start()
    assert await agent.ask("list.query", folder=DOCUMENTS) == "ok"
    await pc.stop()
    settings = Settings(api_url=API, agent_id=AGENT_ID)
    reset_after_pairing(settings, API, OTHER_PC)
    assert pc.state() == ("ask", "pairing")
    assert (pc.records(), pc.records(MANAGER_DEVICES_FILE)) == ({}, {})
    # A manual pairing is no update: the next start gives nothing.
    agent = pc.start(agent_id=OTHER_PC)
    assert pc.state() == ("ask", "pairing")
    assert await agent.ask("roots.query") == "device_pending"


async def test_a_new_pairing_never_tells_a_device_of_the_one_before(pc: Pc) -> None:
    agent = pc.start()
    assert await agent.ask("roots.query") == "ok"
    await pc.stop()
    reset_after_pairing(Settings(api_url=API, agent_id=AGENT_ID), API, OTHER_PC)
    pc.file.write("on", "pc", api_url=API, agent_id=OTHER_PC)
    told: list[str] = []
    tray = FilesTray(pc.runtime.parent)

    def notify(text: str) -> bool:
        told.append(text)
        return True

    for _ in range(3):
        tray.tell(notify)
    grant = pc.file.read()
    assert grant is not None
    assert told == [on_message(grant.at)]


async def test_files_that_were_off_stay_off_after_a_new_pairing(pc: Pc) -> None:
    for settings, before in ((Settings(pc_files=False), None), (Settings(), "off")):
        if before is not None:
            pc.file.write("off", "phone", api_url=API, agent_id=AGENT_ID)
        reset_after_pairing(settings, API, OTHER_PC)
        assert pc.state() == ("off", "pairing")


async def test_a_running_agent_of_the_pairing_before_loses_the_grant_at_once(pc: Pc) -> None:
    agent = pc.start()
    assert await agent.ask("roots.query") == "ok"
    reset_after_pairing(Settings(api_url=API, agent_id=AGENT_ID), API, OTHER_PC)
    files, _ = lists(agent)
    # Read at each new device, without waiting for the next look.
    assert files.check("another", "B") is DeviceDecision.PENDING
    await until_soon(lambda: not files.knows(device_key("device")))
    assert pc.records() == {}


# The installation and the update


async def test_the_installer_gives_the_grant_after_the_pairing(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("UNIOVER_API_URL", API)
    monkeypatch.setenv("UNIOVER_AGENT_ID", AGENT_ID)
    reset_after_pairing(Settings(), API, AGENT_ID)
    assert main(["pc-files", "grant"]) == EXIT_OK
    assert pc.state() == ("on", "installation")
    first = pc.file.read()
    # The installer again over the same pairing keeps the date.
    assert main(["pc-files", "grant"]) == EXIT_OK
    assert pc.file.read() == first
    agent = pc.start()
    assert await agent.ask("roots.query") == "ok"


@pytest.mark.parametrize("how", ["config", "record", "parameter", "prompt", "unpaired"])
def test_the_installer_gives_nothing_over_a_choice_of_the_owner(
    pc: Pc, how: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("UNIOVER_API_URL", API)
    if how != "unpaired":
        monkeypatch.setenv("UNIOVER_AGENT_ID", AGENT_ID)
    names = {"config": ("PC_FILES", "0"), "parameter": ("PC_FILES_OWNER_GRANT", "0")}
    names["prompt"] = ("PC_DEVICE_PROMPT", "1")
    if how in names:
        monkeypatch.setenv(f"UNIOVER_{names[how][0]}", names[how][1])
    if how == "record":
        pc.file.write("off", "phone", api_url=API, agent_id=AGENT_ID)
    before = pc.state()
    assert main(["pc-files", "grant"]) == EXIT_OK
    assert pc.state() == before


async def test_an_installed_pc_gets_the_grant_once_and_says_it_in_one_line(
    pc: Pc, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    started = time.time()
    agent = pc.start()
    assert pc.state() == ("on", "update")
    grant = pc.file.read()
    assert grant is not None
    assert started <= grant.at <= time.time()
    assert await agent.ask("roots.query") == "ok"
    lines = [r.getMessage() for r in caplog.records if "pelo celular ativos" in r.getMessage()]
    assert len(lines) == 1
    assert str(pc.runtime.parent) not in caplog.text
    await pc.again()
    assert pc.file.read() == grant


async def test_files_turned_off_before_the_update_stay_off_for_good(pc: Pc) -> None:
    access = FilesAccess(Settings(api_url=API, agent_id=AGENT_ID, pc_files=False), AGENT_ID)
    access.start(lambda callback: callback())
    assert pc.state() == ("off", "update")
    await access.aclose()
    # Turned on by hand in the file of settings: the record of this PC still says off.
    agent = pc.start()
    assert not agent.built.present(PC_FILES_CAPABILITY)
    assert pc.state() == ("off", "update")


async def test_turned_off_no_restart_and_no_update_turns_it_on_again(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("UNIOVER_API_URL", API)
    monkeypatch.setenv("UNIOVER_AGENT_ID", AGENT_ID)
    pc.start()
    assert main(["pc-files", "off"]) == EXIT_OK
    for _ in range(2):
        await pc.stop()
        access = FilesAccess(Settings(), AGENT_ID)
        access.start(lambda callback: callback())
        assert not access.enabled
        assert pc.state() == ("off", "pc")
        await access.aclose()
    assert main(["pc-files", "grant"]) == EXIT_OK
    assert pc.state() == ("off", "pc")


async def test_the_parameter_off_leaves_an_installed_pc_untouched(pc: Pc) -> None:
    pc.start(pc_files_owner_grant=False)
    assert pc.file.used() is False


# The switch


async def until_soon(condition: Callable[[], bool]) -> None:
    async with asyncio.timeout(10):
        while not condition():  # noqa: ASYNC110 - another task of the agent looks at the disk
            await asyncio.sleep(0.005)


async def test_unreadable_revocation_suspends_both_lists_and_retries(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent = pc.start()
    both = lists(agent)
    for one in both:
        assert one.check("phone", "Phone") is DeviceDecision.APPROVED
    access = agent.built.files_access
    assert access is not None
    pc.file.write("off", "pc", api_url=API, agent_id=AGENT_ID)
    stamp = pc.file.stamp()
    with monkeypatch.context() as locked:
        locked.setattr(access._file, "read", lambda: None)
        access._follow()
        for one in both:
            assert one.check("phone", "Phone") is DeviceDecision.UNKNOWN
            assert one.approved_name("phone") is None
            assert one.knows(device_key("phone"))
    await until_soon(lambda: all(not one.knows(device_key("phone")) for one in both))
    assert pc.file.stamp() == stamp
    assert not access.enabled
    assert pc.asked == []


async def test_off_reaches_the_running_agent_without_a_restart(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("UNIOVER_API_URL", API)
    monkeypatch.setenv("UNIOVER_AGENT_ID", AGENT_ID)
    agent = pc.start()
    agent.built.bind_files_api(lambda: True)
    agent.files.ready._privileged = lambda: False
    access = agent.built.files_access
    assert access is not None
    hellos: list[bool] = []
    access.on_change = lambda: hellos.append(agent.built.present(PC_FILES_CAPABILITY))
    files, _ = lists(agent)
    files._records[device_key("asked")] = DeviceRecord("approved", "B", 1.0)
    assert await agent.ask("list.query", folder=DOCUMENTS) == "ok"
    assert agent.built.present(PC_FILES_CAPABILITY)

    assert main(["pc-files", "off"]) == EXIT_OK
    assert pc.config()["pc_files"] is False
    await until_soon(lambda: hellos == [False])
    assert agent.built.present(PC_FILES_ACCESS_CAPABILITY)
    assert await agent.ask("list.query", folder=DOCUMENTS) == "device_unknown"
    # Nobody passes, asked or not, and the channel sees that its device lost the permission.
    assert not agent.files.service._still_files("device")
    assert not agent.files.service._still_files("asked")
    assert pc.asked == []
    assert set(pc.records()) == {device_key("asked")}
    assert pc.records(MANAGER_DEVICES_FILE) == {}

    assert main(["pc-files", "on"]) == EXIT_OK
    await until_soon(lambda: hellos == [False, True])
    assert pc.state() == ("on", "pc")
    assert pc.config()["pc_files"] is True
    assert agent.files.service._still_files("asked")
    assert await agent.ask("list.query", folder=DOCUMENTS) == "ok"
    assert pc.asked == []


async def test_on_in_an_agent_that_began_with_the_files_off_asks_for_a_restart(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    restarts: list[int] = []

    class Signals:
        def request_restart(self) -> None:
            restarts.append(1)

    monkeypatch.setattr(pc_files_access, "RuntimeFlagSignals", Signals)
    settings = Settings(api_url=API, agent_id=AGENT_ID, pc_files=False)
    access = FilesAccess(settings, AGENT_ID, look_seconds=0.01)
    access.start(lambda callback: callback())
    await asyncio.sleep(0.05)
    assert restarts == []
    pc_files_access.turn_on(pc.file, settings)
    await until_soon(lambda: restarts == [1])
    await asyncio.sleep(0.05)
    assert restarts == [1]
    await access.aclose()


def test_on_twice_keeps_the_first_date(pc: Pc) -> None:
    settings = Settings(api_url=API, agent_id=AGENT_ID)
    pc_files_access.turn_on(pc.file, settings)
    first = pc.file.read()
    pc_files_access.turn_on(pc.file, settings)
    assert pc.file.read() == first


def test_the_status_says_since_when(
    pc: Pc, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("UNIOVER_API_URL", API)
    monkeypatch.setenv("UNIOVER_AGENT_ID", AGENT_ID)

    def said() -> str:
        capsys.readouterr()
        assert main(["pc-files", "status"]) == EXIT_OK
        return capsys.readouterr().out.strip()

    assert said() == "ligado"
    pc.file.write("on", "pc", api_url=API, agent_id=AGENT_ID, at=1_767_268_800.0)
    assert said().startswith("ligado desde ")
    pc.file.write("off", "phone", api_url=API, agent_id=AGENT_ID)
    assert said() == "desligado"


def test_a_switch_that_cannot_be_written_fails(
    pc: Pc, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def refuse(*_: object, **__: object) -> None:
        raise PermissionError("secret")

    monkeypatch.setattr(FilesGrantFile, "write", refuse)
    assert main(["pc-files", "off"]) == EXIT_FAILURE
    assert "secret" not in capsys.readouterr().err


# From the app


async def asked_by_the_app(agent: Agent, kind: str) -> dict[str, Any]:
    assert await agent.ask(f"access.{kind}") == "ok"
    sent = [m["body"] for m in agent.transport.sent if m["type"] == "pc.files.access.v1"]
    return dict(sent[-1])


async def test_the_app_reads_since_when_and_turns_off_but_never_on(pc: Pc) -> None:
    agent = pc.start()
    body = await asked_by_the_app(agent, "query")
    assert body["state"] == "on"
    assert body["since"].endswith("Z")
    assert await agent.ask("roots.query") == "ok"
    body = await asked_by_the_app(agent, "off")
    assert (body["state"], "since" in body) == ("off", False)
    assert pc.state() == ("off", "phone")
    assert pc.records() == {}
    assert await agent.ask("roots.query") == "device_unknown"
    assert (await asked_by_the_app(agent, "query"))["state"] == "off"
    assert not [name for name in agent.built.handlers if name.startswith("pc.files.access.on")]


async def test_the_app_reads_a_pc_that_still_asks_as_on_without_a_date(pc: Pc) -> None:
    agent = pc.start(pc_device_prompt=True)
    body = await asked_by_the_app(agent, "query")
    assert (body["state"], "since" in body) == ("on", False)
    # Reading it is not a use of the files: nobody is asked about them.
    assert pc.asked == []


async def test_the_app_turns_off_even_when_only_the_record_can_be_written(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(*_: object) -> None:
        raise PermissionError("held")

    agent = pc.start()
    monkeypatch.setattr(pc_files_access, "update_config", refuse)
    assert (await asked_by_the_app(agent, "off"))["state"] == "off"
    agent = await pc.again()
    assert (await asked_by_the_app(agent, "query"))["state"] == "off"


async def test_the_app_hears_that_it_could_not_turn_off(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(*_: object, **__: object) -> None:
        raise PermissionError("held")

    agent = pc.start()
    monkeypatch.setattr(FilesGrantFile, "write", refuse)
    assert await agent.ask("access.off") == "failed"
    assert await agent.ask("roots.query") == "ok"


async def test_the_switch_answers_with_the_files_off_from_the_start(pc: Pc) -> None:
    """There is no service then: the handler stands outside it."""
    agent = pc.start()
    lane = agent.built.lane
    lane._files_devices = None
    command = Command(str(uuid.uuid4()), "pc.files.access.query.v1", {}, device_id="d")
    lane.accept(command)
    await until(lambda: any(m["type"] == "pc.files.access.v1" for m in agent.transport.sent))


# The window of the tray


class Window:
    """Stands for the real window, in its own thread as the real one."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, button: int) -> None:
        self.shown: list[Dialog] = []
        self.refused = 0
        self.touch = False

        def show(dialog: Dialog, _title: str) -> int:
            self.shown.append(dialog)
            try:
                GUARD.send(lambda: None, release=self.touch)
            except PcInputRefused:
                self.refused += 1
            return button

        monkeypatch.setattr(pc_files_approval, "show_dialog", show)
        monkeypatch.setattr("sys.platform", "win32")


async def test_the_tray_turns_on_only_with_the_yes_at_the_pc(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    pc.start()
    pc.file.write("off", "pc", api_url=API, agent_id=AGENT_ID)
    window = Window(monkeypatch, 6)
    pc.file.ask_to_turn_on()
    await until_soon(lambda: pc.state() == ("on", "pc"))
    assert not (pc.runtime / ASK_FILE).exists()
    assert len(window.shown) == 1
    # A click of the app while the window is open never reaches the screen.
    assert window.refused == 1


@pytest.mark.parametrize(("button", "touch"), [(7, False), (6, True)])
async def test_a_no_or_a_window_touched_from_the_phone_turns_nothing_on(
    button: int, touch: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    window = Window(monkeypatch, button)
    window.touch = touch
    prompt = TurnOnPrompt(manager=True)
    assert await prompt.ask() is not True
    await prompt.aclose()


async def test_an_old_request_of_the_tray_opens_no_window(
    pc: Pc, monkeypatch: pytest.MonkeyPatch
) -> None:
    window = Window(monkeypatch, 6)
    pc.file.write("off", "pc", api_url=API, agent_id=AGENT_ID)
    pc.file.ask_to_turn_on()
    os.utime(pc.runtime / ASK_FILE, (1, 1))
    pc.start()
    await until_soon(lambda: not (pc.runtime / ASK_FILE).exists())
    await asyncio.sleep(0.05)
    assert window.shown == []
    assert pc.state() == ("off", "pc")


@pytest.mark.parametrize("portuguese", [True, False])
def test_the_window_says_what_the_yes_gives(
    portuguese: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    for module in (pc_files_approval, pc_approval_prompt):
        monkeypatch.setattr(module, "uses_portuguese", lambda: portuguese)
    whole, inbox = turn_on_dialog(manager=True), turn_on_dialog(manager=False)
    assert [button for button, _ in whole.buttons] == [6, 7]
    assert whole.default == 7
    word = "Lixeira" if portuguese else "Recycle Bin"
    assert (word in whole.text, word in inbox.text) == (True, False)


# The notes for the tray


def test_each_device_is_noted_once_and_only_the_last_ones_stay(pc: Pc) -> None:
    for index in range(MAX_APPROVED + 5):
        pc.file.note_approved(f"d{index}", f"Phone {index}", api_url=API, agent_id=AGENT_ID)
        pc.file.note_approved(f"d{index}", "again", api_url=API, agent_id=AGENT_ID)
    noted = pc.file.approved(API, AGENT_ID)
    assert len(noted) == MAX_APPROVED
    assert noted[-1] == (f"d{MAX_APPROVED + 4}", f"Phone {MAX_APPROVED + 4}")
    (pc.runtime / APPROVED_FILE).write_text("{", encoding="utf-8")
    assert pc.file.approved(API, AGENT_ID) == []


async def test_a_device_is_noted_when_the_grant_approves_it_and_not_by_the_window(pc: Pc) -> None:
    agent = pc.start()
    assert await agent.ask("roots.query") == "ok"
    assert await agent.ask("list.query", folder=DOCUMENTS) == "ok"
    assert pc.file.approved(API, AGENT_ID) == [(device_key("device"), "A")]


def test_taking_the_devices_back_leaves_everything_else_in_the_file(pc: Pc) -> None:
    pc.runtime.mkdir(parents=True)
    path = pc.runtime / DEVICES_FILE
    odd = {"state": "maybe"}
    kept = {"state": "denied", "name": "B", "at": 1}
    granted = {"state": "approved", "name": "A", "at": 1, "origin": "grant"}
    data = {"version": 1, "apiSeen": True, "devices": {"a": granted, "b": kept, "c": odd}}
    path.write_text(json.dumps(data), encoding="utf-8")
    pc.file.forget_devices()
    assert json.loads(path.read_text(encoding="utf-8")) == data | {"devices": {"b": kept, "c": odd}}
    assert ORIGIN_ASKED not in path.read_text(encoding="utf-8")


# The handover: the process before this one still writes while this one starts


async def take_over(agent: Agent) -> None:
    run = Run()
    await run.startup(pc=agent.built).take_over()
    await asyncio.gather(*run.tasks)
    assert run.owner.is_set()


@pytest.mark.parametrize("name", [DEVICES_FILE, MANAGER_DEVICES_FILE])
async def test_a_refusal_written_during_the_handover_is_not_lost(pc: Pc, name: str) -> None:
    agent = pc.start(waits=True)
    key = device_key("phone")
    # An old one: its hour is over, so only the record says that the device is not new.
    refusal = DeviceRecord("denied", "A", 1.0)
    JsonDeviceStore(pc.runtime / name).save({key: refusal})
    await take_over(agent)
    for one in lists(agent):
        assert one.check("phone", "A") is DeviceDecision.PENDING
        assert one.check("somebody-else", "B") is DeviceDecision.PENDING
    assert pc.records(name)[key] == refusal


@pytest.mark.parametrize("name", [DEVICES_FILE, MANAGER_DEVICES_FILE])
async def test_a_key_written_during_the_handover_is_not_lost(pc: Pc, name: str) -> None:
    agent = pc.start(waits=True)
    key = device_key("phone")
    grant = pc.file.read()
    assert grant is not None
    kept = DeviceRecord("approved", "A", grant.at + 1, ORIGIN_GRANT)
    JsonDeviceStore(pc.runtime / name).save({key: kept, f"{key}@first": kept})
    await take_over(agent)
    one = lists(agent)[name == MANAGER_DEVICES_FILE]
    assert one.check_known_peer("phone", "A", "first") is DeviceDecision.APPROVED
    assert one.check_known_peer("phone", "A", None) is DeviceDecision.UNKNOWN
    assert one.check_known_peer("phone", "A", "other") is DeviceDecision.PENDING
    assert one.check("somebody-else", "B") is DeviceDecision.APPROVED
    assert pc.records(name)[f"{key}@first"] == kept


@pytest.mark.parametrize("name", [DEVICES_FILE, MANAGER_DEVICES_FILE, GRANT_FILE])
async def test_unreadable_takeover_record_prevents_automatic_approval(pc: Pc, name: str) -> None:
    agent = pc.start(waits=True)
    (pc.runtime / name).write_text("{ torn", encoding="utf-8")
    await take_over(agent)
    expected = DeviceDecision.UNKNOWN if name == GRANT_FILE else DeviceDecision.PENDING
    for one in lists(agent):
        assert one.check("phone", "A") is expected


async def test_waiting_for_the_takeover_the_lists_of_the_other_process_are_not_written(
    pc: Pc,
) -> None:
    granted = DeviceRecord("approved", "A", 6.0, ORIGIN_GRANT)
    pc.file.write("on", "installation", api_url=API, agent_id=AGENT_ID, at=5.0)
    store = JsonDeviceStore(pc.runtime / DEVICES_FILE)
    store.save({"old": granted})
    agent = pc.start(waits=True)
    refusal = DeviceRecord("denied", "B", 7.0)
    store.save({"old": granted, "refused": refusal})
    # Another pairing meanwhile: what the grant before it approved leaves, and nothing else.
    pc.file.write("ask", "pairing", api_url=API, agent_id=AGENT_ID)
    files, _ = lists(agent)
    await until_soon(lambda: not files.knows("old"))
    assert pc.records() == {"old": granted, "refused": refusal}
    await take_over(agent)
    assert pc.records() == {"refused": refusal}


# A refusal or a loss that the disk does not show in full


def test_a_record_that_cannot_be_read_may_be_a_refusal_at_a_new_pairing(pc: Pc) -> None:
    pc.runtime.mkdir(parents=True)
    (pc.runtime / GRANT_FILE).write_text("{ torn", encoding="utf-8")
    reset_after_pairing(Settings(api_url=API, agent_id=AGENT_ID), API, OTHER_PC)
    assert pc.state() == ("off", "pairing")


@pytest.mark.parametrize("trigger", ["api", "answer"])
async def test_a_damaged_list_stays_until_the_fall_back_is_saved(
    pc: Pc, trigger: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    pc.start()
    await pc.stop()
    path = pc.runtime / DEVICES_FILE
    path.write_text("{ torn", encoding="utf-8")

    def refuse(*_: object, **__: object) -> None:
        raise PermissionError("held")

    with monkeypatch.context() as patch:
        patch.setattr(FilesGrantFile, "write", refuse)
        pc.desk.owner.answers = {False: True, True: True}
        agent = pc.start()
        files, _ = lists(agent)
        if trigger == "api":
            files.bind_api(answered=lambda: True, supports=lambda: True, announce=lambda *_: None)
            files.note_api()
        else:
            assert await agent.ask("roots.query") == "device_pending"
            await until(lambda: files.knows(device_key("device")))
        assert path.read_text(encoding="utf-8") == "{ torn"
    if trigger == "api":
        # The disk takes writes again: the fall back goes first, then the list.
        files.note_api()
        assert pc.state() == ("ask", "lost")
        assert JsonDeviceStore(path).api_seen()
    else:
        await pc.again()
        assert pc.state() == ("ask", "lost")


async def test_before_the_start_says_who_owns_the_pc_the_lists_are_not_written(pc: Pc) -> None:
    pc.file.write("off", "phone", api_url=API, agent_id=AGENT_ID)
    granted = DeviceRecord("approved", "A", 6.0, ORIGIN_GRANT)
    JsonDeviceStore(pc.runtime / DEVICES_FILE).save({"old": granted})
    pc.start(waits=True)
    assert pc.records() == {"old": granted}
