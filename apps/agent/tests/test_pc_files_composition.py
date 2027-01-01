"""The wiring of the files: settings, the questions at the PC and when they are offered."""

import asyncio
import json
import os
import sys
import threading
import time
import tomllib
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import pc_approval_prompt, pc_files_store
from uniover_agent.adapters.fakes import FakeClock, FakeTransport
from uniover_agent.adapters.pc_dialog import Dialog
from uniover_agent.adapters.pc_files_store import MANAGER_IDS, Limits, PcFilesStore, system_places
from uniover_agent.adapters.pc_files_worker import OwnRoots
from uniover_agent.composition import pc_files_approval, pc_files_setup
from uniover_agent.composition.connection_capabilities import API_LISTED_CAPABILITIES
from uniover_agent.composition.pc import (
    PcSetup,
    build_pc,
)
from uniover_agent.composition.pc_files_approval import (
    FilesApprovalPrompt,
    FilesReady,
    files_dialog,
)
from uniover_agent.composition.system import EXIT_OK
from uniover_agent.config import Settings
from uniover_agent.core import Command, EnvelopeFactory, EnvelopeGate
from uniover_agent.core.pc.files.changes import Manager
from uniover_agent.core.pc.files.messages import PC_FILES_ACCESS_CAPABILITY, PC_FILES_CAPABILITY
from uniover_agent.core.pc.files.paths import FileRefusedError, Places
from uniover_agent.core.pc.files.transfer import Root
from uniover_agent.main import main
from uniover_agent.ports.pc_devices import ApprovalScope

from .support import AGENT_ID, FakeAudio
from .support_files import FolderDisk, FolderStore
from .support_pc_composition import FakeInput, FakeLauncher, FakePower, hello_capabilities
from .test_pc_direct_composition import build

OLDER_API = frozenset({"agent.diagnostics.v1", "pc.rtc.v1"})
WAIT = 10
DOCUMENTS = {"root": "documents", "path": []}
INBOX = {"root": "inbox", "path": []}


def setup(settings: Settings | None = None, **options: Any) -> PcSetup:
    built = build(settings or Settings(), **options)
    assert built is not None
    return built


def test_the_files_are_on_by_default_with_the_limits_of_the_design() -> None:
    settings = Settings()
    assert settings.pc_files is True
    assert settings.pc_files_max_bytes == 2 * 1024**3
    assert settings.pc_files_keep_free_bytes == 1024**3
    assert settings.pc_files_page_items == 100
    assert settings.pc_files_max_path == 240
    assert settings.pc_files_part_hours == 24
    assert settings.pc_files_max_parts == 32
    assert settings.pc_files_sent_hours == 24
    assert settings.pc_files_idle_seconds == 40
    assert settings.pc_files_pick_up_seconds == 30


@pytest.mark.parametrize(
    ("settings", "options"),
    [
        (Settings(pc_direct=False), {}),
        (Settings(), {"available": False}),
        (Settings(), {"gate": False}),
    ],
)
def test_without_the_direct_channel_nothing_about_files_exists(
    settings: Settings, options: dict[str, bool]
) -> None:
    built = setup(settings, **options)
    assert built.files is None
    assert PC_FILES_CAPABILITY not in built.capabilities
    assert not [name for name in built.handlers if name.startswith("pc.files.")]


def test_turned_off_only_the_switch_of_the_files_exists() -> None:
    built = setup(Settings(pc_files=False))
    assert built.files is None
    assert PC_FILES_CAPABILITY not in built.capabilities
    assert PC_FILES_ACCESS_CAPABILITY in built.capabilities
    assert {name for name in built.handlers if name.startswith("pc.files.")} == {
        "pc.files.access.query.v1",
        "pc.files.access.off.v1",
    }


def test_the_capability_waits_for_the_api_even_if_nobody_binds_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pc_files_setup, "open_own_inbox", lambda _: pytest.fail("opened"))
    built = setup()
    assert PC_FILES_CAPABILITY in built.capabilities
    assert "pc.files.put.begin.v1" in built.handlers
    assert not built.present(PC_FILES_CAPABILITY)
    built.bind_files_api(lambda: False)
    assert not built.present(PC_FILES_CAPABILITY)


def test_the_capability_needs_the_inbox_and_an_agent_without_privilege(tmp_path: Path) -> None:
    store = FolderStore(tmp_path)
    privileged = True
    refusals: list[Exception] = [FileRefusedError("place"), PermissionError("secret")]

    def open_store() -> FolderStore:
        if refusals:
            raise refusals.pop()
        return store

    ready = FilesReady(open_store, lambda: privileged)
    ready.api_lists = lambda: True
    assert not ready()
    assert len(refusals) == 2
    privileged = False
    assert [ready(), ready(), ready(), ready()] == [False, False, True, True]
    assert store.cleanings == 1


async def test_the_question_outside_the_grant_is_about_files(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("UNIOVER_HOME", str(tmp_path))
    built = setup(Settings(pc_device_prompt=False))
    assert built.files is not None
    assert built.files.approvals.asks_on_pc
    shown: list[Dialog] = []

    def show(dialog: Any, _title: str) -> int:
        shown.append(dialog)
        return 6

    monkeypatch.setattr(pc_files_approval, "show_dialog", show)
    monkeypatch.setattr("sys.platform", "win32")
    prompt = FilesApprovalPrompt()
    assert await prompt.ask("Celular", code="ABC123") is True
    assert "Celular" in shown[0].heading
    assert "ABC123" in shown[0].text
    await prompt.aclose()


def test_the_window_keeps_the_buttons_of_the_other_permissions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for portuguese, word in ((True, "Downloads"), (False, "Downloads")):
        monkeypatch.setattr(pc_files_approval, "uses_portuguese", lambda value=portuguese: value)
        monkeypatch.setattr(pc_approval_prompt, "uses_portuguese", lambda value=portuguese: value)
        dialog = files_dialog("Celular", "ABC123")
        assert [button for button, _ in dialog.buttons] == [6, 7]
        assert dialog.default == 7
        assert word in dialog.text
        assert "mouse" not in dialog.text


def test_the_command_turns_the_files_on_and_off(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "agent.toml"
    monkeypatch.setenv("UNIOVER_CONFIG_FILE", str(path))
    assert main(["pc-files", "off"]) == EXIT_OK
    assert tomllib.loads(path.read_text(encoding="utf-8"))["pc_files"] is False
    capsys.readouterr()
    assert main(["pc-files", "status"]) == EXIT_OK
    assert capsys.readouterr().out.strip() == "desligado"
    assert main(["pc-files", "on"]) == EXIT_OK
    assert Settings().pc_files is True


def test_the_command_turns_the_manager_on_and_off(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "agent.toml"
    monkeypatch.setenv("UNIOVER_CONFIG_FILE", str(path))
    assert Settings().pc_files_manager is True

    def said(*words: str) -> str:
        capsys.readouterr()
        assert main(["pc-files", *words]) == EXIT_OK
        return capsys.readouterr().out.strip()

    assert said("manager", "status") == "ligado"
    said("manager", "off")
    assert tomllib.loads(path.read_text(encoding="utf-8")) == {"pc_files_manager": False}
    # The two settings do not touch each other.
    assert (said("manager", "status"), said("status")) == ("desligado", "ligado")
    said("manager", "on")
    assert Settings().pc_files_manager is True
    said("off")
    assert Settings().pc_files_manager is True
    assert said("manager", "status").startswith("ligado, mas sem efeito")


@pytest.mark.parametrize(
    "words", [[], ["manager"], ["manager", "maybe"], ["on", "off"], ["maybe"], ["status", "on"]]
)
def test_the_command_refuses_any_other_form(words: list[str]) -> None:
    with pytest.raises(SystemExit) as error:
        main(["pc-files", *words])
    assert error.value.code == 2


# The file manager


class Owner:
    """The owner at the PC, for the two questions."""

    def __init__(self) -> None:
        self.answers: dict[bool, bool | None] = {False: True, True: True}
        self.asked: list[bool] = []
        self.closed: list[bool] = []

    def prompt(self, *, manager: bool = False) -> Any:
        owner = self

        class Prompt:
            async def ask(
                self, name: str, scope: ApprovalScope = ApprovalScope.CONTROL, code: str = ""
            ) -> bool | None:
                owner.asked.append(manager)
                return owner.answers[manager]

            async def aclose(self) -> None:
                owner.closed.append(manager)

        return Prompt()


class Desk:
    """The PC control as the agent builds it, over folders of the test."""

    def __init__(
        self, folder: Path, monkeypatch: pytest.MonkeyPatch, *, real: bool = False
    ) -> None:
        self.owner = Owner()
        self.runtime = folder / "home" / "runtime"
        self.stores: dict[str, FolderStore] = {}
        monkeypatch.setenv("UNIOVER_HOME", str(folder / "home"))
        monkeypatch.setattr(pc_files_setup, "FilesApprovalPrompt", self.owner.prompt)
        self.opened: list[str] = []
        if not real:
            for name in ("inbox", "documents"):
                (folder / name).mkdir()
                self.stores[name] = FolderStore(folder / name)
            disk = FolderDisk(self.stores, folder / "bin")
            roots = tuple(Root(name, name, store) for name, store in self.stores.items())
            monkeypatch.setattr(pc_files_setup, "open_own_inbox", lambda _: self.stores["inbox"])

            def open_manager(*_: object) -> Manager:
                self.opened.append("manager")
                return Manager(roots, disk)

            monkeypatch.setattr(pc_files_setup, "open_manager", open_manager)

    def start(self, **settings: Any) -> Agent:
        return Agent(Settings(**settings))


class Agent:
    """One run of the agent."""

    def __init__(self, settings: Settings) -> None:
        self.transport = FakeTransport()
        built = build_pc(
            settings,
            self.transport,
            EnvelopeFactory(AGENT_ID, EnvelopeGate(AGENT_ID), FakeClock()),
            platform="win32",
            pc_input=FakeInput(),
            power=FakePower(),
            launcher=FakeLauncher(),
            audio=FakeAudio(),
            gate=EnvelopeGate(AGENT_ID),
            agent_id=AGENT_ID,
            direct_available=lambda: True,
        )
        assert built is not None
        assert built.files is not None
        self.built, self.files = built, built.files

    async def ask(self, kind: str, /, **body: Any) -> str:
        """Through the lane, as from the API: `ok` or the code of the refusal."""
        command = Command(
            str(uuid.uuid4()), f"pc.files.{kind}.v1", body, device_id="device", device_name="A"
        )
        self.built.lane.accept(command)
        async with asyncio.timeout(WAIT):
            while True:
                for message in self.transport.sent:
                    if (
                        message["type"] == "command.result.v1"
                        and message["correlationId"] == command.id
                    ):
                        result = message["body"]
                        return "ok" if result["ok"] else str(result["error"]["code"])
                await asyncio.sleep(0)

    async def allowed(self) -> Agent:
        """After the yes to the first question."""
        assert await self.ask("roots.query") == "device_pending"
        await until(lambda: bool(self.files.approvals._records))
        return self

    async def second_answer(self) -> None:
        approvals = self.files.manager_approvals
        assert approvals is not None
        await until(lambda: bool(approvals._records))

    async def roots(self) -> list[str]:
        assert await self.ask("roots.query") == "ok"
        answers = [m["body"] for m in self.transport.sent if m["type"] == "pc.files.roots.v1"]
        return [root["id"] for root in answers[-1]["roots"]]

    async def close(self) -> None:
        await self.built.close_direct()
        await self.built.lane.aclose()


async def until(condition: Callable[[], bool]) -> None:
    async with asyncio.timeout(WAIT):
        while not condition():  # noqa: ASYNC110 - state of many sources, with a limit
            await asyncio.sleep(0)


def change(kind: str, **fields: Any) -> tuple[str, dict[str, Any]]:
    folder = fields.pop("folder", DOCUMENTS)
    return "change", {"changeId": str(uuid.uuid4()), "kind": kind, "folder": folder, **fields}


def in_the_manager() -> list[tuple[str, dict[str, Any]]]:
    """Everything that needs the second yes; a change needs it in the inbox too."""
    transfer = {"transferId": str(uuid.uuid4()), "folder": DOCUMENTS, "name": "file"}
    return [
        ("list.query", {"folder": DOCUMENTS}),
        ("put.begin", transfer | {"name": "new", "size": 0}),
        ("get.begin", transfer | {"offset": 0}),
        change("folder", newName="new"),
        change("rename", names=["file"], newName="new"),
        change("copy", names=["file"], to=INBOX),
        change("move", names=["file"], to=INBOX),
        change("recycle", names=["file"]),
        change("folder", folder=INBOX, newName="new"),
        change("recycle", folder=INBOX, names=["got"]),
    ]


@pytest.fixture
def desk(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Desk:
    desk = Desk(tmp_path, monkeypatch)
    (desk.stores["documents"].root / "file").write_bytes(b"x")
    (desk.stores["inbox"].root / "got").write_bytes(b"y")
    return desk


def untouched(desk: Desk) -> bool:
    return [desk.stores[name].names() for name in ("documents", "inbox")] == [["file"], ["got"]]


async def test_without_the_second_yes_nothing_of_the_manager_happens(desk: Desk) -> None:
    desk.owner.answers[True] = None
    agent = await desk.start().allowed()
    for kind, body in in_the_manager():
        assert await agent.ask(kind, **body) == "device_pending", body
    assert untouched(desk)
    # Listing the roots is not a change, and the inbox never needs the second yes.
    assert await agent.roots() == ["inbox", "documents"]
    assert await agent.ask("list.query", folder=INBOX) == "ok"
    await agent.close()


async def test_a_yes_to_the_first_question_does_not_open_the_second(desk: Desk) -> None:
    desk.owner.answers[True] = False
    agent = await desk.start().allowed()
    assert await agent.roots() == ["inbox", "documents"]
    # The question only comes with the first folder or change, never before.
    assert desk.owner.asked == [False]
    assert not (desk.runtime / "pc-files-manager-devices.json").exists()
    assert await agent.ask("list.query", folder=DOCUMENTS) == "device_pending"
    await agent.second_answer()
    assert desk.owner.asked == [False, True]
    for kind, body in in_the_manager():
        assert await agent.ask(kind, **body) == "device_denied", body
    assert untouched(desk)
    await agent.close()


async def test_each_answer_is_kept_in_a_file_of_its_own(desk: Desk) -> None:
    desk.owner.answers[True] = False
    agent = await desk.start().allowed()
    assert await agent.ask("list.query", folder=DOCUMENTS) == "device_pending"
    await agent.second_answer()
    await agent.close()

    def states(name: str) -> list[str]:
        saved = json.loads((desk.runtime / name).read_text(encoding="utf-8"))
        return [record["state"] for record in saved["devices"].values()]

    assert states("pc-files-devices.json") == ["approved"]
    assert states("pc-files-manager-devices.json") == ["denied"]
    # Another run of the agent asks nothing again.
    again = desk.start()
    assert await again.ask("list.query", folder=DOCUMENTS) == "device_denied"
    assert await again.ask("list.query", folder=INBOX) == "ok"
    assert desk.owner.asked == [False, True]
    await again.close()


async def test_after_the_second_yes_the_folders_and_the_changes_work(desk: Desk) -> None:
    # The permission given by the installation never counts here.
    agent = await desk.start(pc_device_prompt=False).allowed()
    assert await agent.ask("list.query", folder=DOCUMENTS) == "device_pending"
    await agent.second_answer()
    assert await agent.ask("list.query", folder=DOCUMENTS) == "ok"
    kind, body = change("move", names=["file"], to=INBOX)
    assert await agent.ask(kind, **body) == "ok"
    assert desk.stores["documents"].names() == []
    assert desk.stores["inbox"].names() == ["file", "got"]
    assert desk.opened == ["manager"]
    await agent.close()


async def test_with_the_manager_off_there_is_only_the_inbox(desk: Desk) -> None:
    agent = await desk.start(pc_files_manager=False).allowed()
    assert agent.files.manager_approvals is None
    assert await agent.roots() == ["inbox"]
    for kind, body in in_the_manager():
        expected = "unsupported" if kind == "change" else "missing"
        assert await agent.ask(kind, **body) == expected, body
    assert untouched(desk)
    assert await agent.ask("list.query", folder=INBOX) == "ok"
    put = {"transferId": str(uuid.uuid4()), "folder": INBOX, "name": "sent", "size": 0}
    assert await agent.ask("put.begin", **put) == "ok"
    assert desk.stores["inbox"].names() == ["got", "sent"]
    assert (desk.opened, desk.owner.asked) == ([], [False])
    await agent.close()


async def test_the_worker_accepts_only_the_roots_of_the_setting(
    desk: Desk, monkeypatch: pytest.MonkeyPatch
) -> None:
    opened: list[str] = []
    worker = "uniover_agent.adapters.pc_files_worker"
    monkeypatch.setattr(f"{worker}.open_root", lambda name, *_: opened.append(name))
    monkeypatch.setattr(f"{worker}.open_own_inbox", lambda _: opened.append("inbox"))
    for on, served in ((True, MANAGER_IDS), (False, ("inbox",))):
        agent = desk.start(pc_files_manager=on, pc_files_max_parts=5)
        process: Any = agent.files.service._factory(lambda *_: None)
        assert process._roots == served
        assert process._limits.max_parts == 5
        open_store = OwnRoots(process._roots, Limits())
        opened.clear()
        for name in MANAGER_IDS:
            if name in served:
                open_store(name)
            else:
                with pytest.raises(FileRefusedError, match="missing"):
                    open_store(name)
        assert opened == list(served)
        await agent.close()


async def test_the_two_questions_end_with_the_agent(desk: Desk) -> None:
    agent = desk.start()
    await agent.close()
    assert sorted(desk.owner.closed) == [False, True]
    without = desk.start(pc_files_manager=False)
    await without.close()
    assert sorted(desk.owner.closed) == [False, False, True]


@pytest.mark.parametrize("portuguese", [True, False])
def test_the_second_window_says_what_the_manager_does(
    monkeypatch: pytest.MonkeyPatch, portuguese: bool
) -> None:
    monkeypatch.setattr(pc_files_approval, "uses_portuguese", lambda: portuguese)
    monkeypatch.setattr(pc_approval_prompt, "uses_portuguese", lambda: portuguese)
    first, second = (files_dialog("A", "ABC123", manager=manager) for manager in (False, True))
    assert first.heading != second.heading
    if portuguese:
        assert second.heading == "Permitir que A organize os arquivos deste PC?"
        assert second.text.endswith(
            "\n\nVer, abrir, trazer, enviar, renomear, copiar, mover e mandar para a Lixeira os "
            "arquivos da Área de trabalho, Documentos, Downloads, Imagens, Músicas e Vídeos. Nada "
            "é apagado de vez."
        )
    else:
        assert second.heading == "Allow A to organize the files on this PC?"
        assert "Recycle Bin" in second.text
        assert "Nothing is permanently deleted." in second.text
    # The device, the session, the user and the buttons are the same.
    assert "ABC123" in second.text
    assert first.text.partition("\n\n")[0] == second.text.partition("\n\n")[0]
    assert (first.buttons, first.default) == (second.buttons, second.default)


class Windows:
    """The windows of the PC, by the key that closes each one."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.headings: dict[str, str] = {}
        self._answers: dict[str, int] = {}
        self._changed = threading.Condition()
        monkeypatch.setattr("sys.platform", "win32")
        monkeypatch.setattr(pc_files_approval, "show_dialog", self._show)
        monkeypatch.setattr(pc_approval_prompt, "close_dialog", self.click)

    def _show(self, dialog: Dialog, key: str) -> int:
        with self._changed:
            self.headings[key] = dialog.heading
            assert self._changed.wait_for(lambda: key in self._answers, WAIT)
            del self.headings[key]
            return self._answers[key]

    def click(self, key: str, button: int) -> bool:
        with self._changed:
            if key not in self.headings:
                return False
            self._answers[key] = button
            self._changed.notify_all()
            return True

    def of(self, heading: str) -> str:
        (key,) = [key for key, text in self.headings.items() if heading in text]
        return key


@pytest.mark.parametrize("ends", ["closed", "expired"])
@pytest.mark.parametrize("ending", [False, True])
async def test_ending_one_question_never_answers_the_other(
    monkeypatch: pytest.MonkeyPatch, ends: str, ending: bool
) -> None:
    # The windows are told apart by their words: the language of the machine does not count.
    monkeypatch.setattr(pc_files_approval, "uses_portuguese", lambda: True)
    monkeypatch.setattr(pc_approval_prompt, "uses_portuguese", lambda: True)
    windows = Windows(monkeypatch)
    words = {False: "veja e troque", True: "organize"}
    prompts = {manager: FilesApprovalPrompt(manager=manager) for manager in (False, True)}
    if ends == "expired":
        prompts[ending]._prompt._ask_timeout = 0.2
    answers = {
        manager: asyncio.create_task(prompt.ask("A", code="ABC123"))
        for manager, prompt in prompts.items()
    }
    await until(lambda: len(windows.headings) == 2)
    if ends == "closed":
        await prompts[ending].aclose()
    assert await asyncio.wait_for(answers[ending], WAIT) is None
    await until(lambda: len(windows.headings) == 1)
    # The other is still open, unanswered, and its own button still counts.
    assert not answers[not ending].done()
    assert windows.click(windows.of(words[not ending]), 6)
    assert await asyncio.wait_for(answers[not ending], WAIT) is True
    for prompt in prompts.values():
        await prompt.aclose()


def real_home(folder: Path) -> Path:
    return Path(os.path.realpath(folder)) / "Users" / "me"


@pytest.mark.skipif(sys.platform != "win32", reason="precisa do Windows")
async def test_the_manager_over_the_real_folders_of_a_user(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = real_home(tmp_path)
    known = {guid: home / name for name, (_, guid) in pc_files_store._MANAGED.items()}
    for folder in known.values():
        folder.mkdir(parents=True)
    (home / "documents" / "file").write_bytes(b"x")
    places = Places(str(home.parent), str(home), (str(home.parent.parent / "Windows"),))
    monkeypatch.setattr(pc_files_store, "_known_folder", lambda guid: str(known[guid]))
    monkeypatch.setattr(pc_files_store, "system_places", lambda _: places)
    desk = Desk(tmp_path, monkeypatch, real=True)
    move = change("move", names=["file"], to={"root": "pictures", "path": []})
    off = await desk.start(pc_files_manager=False).allowed()
    assert await off.roots() == ["inbox"]
    assert await off.ask(move[0], **move[1]) == "unsupported"
    await off.close()
    agent = desk.start()
    assert await agent.roots() == list(MANAGER_IDS)
    assert await agent.ask(move[0], **move[1]) == "device_pending"
    assert (home / "documents" / "file").exists()
    await agent.second_answer()
    assert await agent.ask(move[0], **move[1]) == "ok"
    assert (home / "pictures" / "file").read_bytes() == b"x"
    assert not (home / "documents" / "file").exists()
    await agent.close()


def test_an_api_that_does_not_know_the_capability_never_gets_it() -> None:
    assert PC_FILES_CAPABILITY in API_LISTED_CAPABILITIES


async def test_the_real_hello_offers_the_files_only_to_an_api_that_lists_them(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    store = FolderStore(tmp_path / "inbox")
    monkeypatch.setattr(pc_files_setup, "open_own_inbox", lambda _: store)
    monkeypatch.setattr(pc_files_setup, "runs_privileged", lambda: False)
    assert PC_FILES_CAPABILITY not in await hello_capabilities(monkeypatch, OLDER_API)
    assert store.cleanings == 0
    listed = OLDER_API | {PC_FILES_CAPABILITY}
    assert PC_FILES_CAPABILITY in await hello_capabilities(monkeypatch, listed)
    assert store.cleanings == 1


@pytest.mark.parametrize("reason", ["turned off", "no inbox"])
async def test_the_real_hello_leaves_out_files_that_this_pc_cannot_serve(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, reason: str
) -> None:
    opened: list[str] = []

    def open_store(_: object) -> FolderStore:
        opened.append(reason)
        if reason == "no inbox":
            raise FileRefusedError("place")
        return FolderStore(tmp_path / "inbox")

    monkeypatch.setattr(pc_files_setup, "open_own_inbox", open_store)
    monkeypatch.setattr(pc_files_setup, "runs_privileged", lambda: False)
    if reason == "turned off":
        monkeypatch.setenv("UNIOVER_PC_FILES", "0")
    listed = OLDER_API | {PC_FILES_CAPABILITY}
    assert PC_FILES_CAPABILITY not in await hello_capabilities(monkeypatch, listed)
    # The inbox is asked for only by an agent that has the files on.
    assert bool(opened) is (reason == "no inbox")


@pytest.mark.skipif(sys.platform != "win32", reason="precisa do Windows")
def test_measure_the_first_question(tmp_path: Path, record_property: Any) -> None:
    home = Path(os.path.realpath(tmp_path)) / "Users" / "me"
    root = home / "Documents"
    parts = root / ".uniover-partes"
    parts.mkdir(parents=True)
    for number in range(1000):
        (root / f"file {number}.txt").write_bytes(b"x")
    where = Places(str(home.parent), str(home), (str(home.parent.parent / "Windows"),))

    def timed(call: Any) -> float:
        started = time.perf_counter()
        call()
        return round((time.perf_counter() - started) * 1000, 2)

    def ask() -> None:
        ready = FilesReady(lambda: PcFilesStore(root, where, Limits()), lambda: False)
        ready.api_lists = lambda: True
        assert ready()

    def fill(old: bool) -> None:
        for _ in range(1000):
            part = parts / f"{uuid.uuid4()}.part"
            part.write_bytes(b"x")
            if old:
                os.utime(part, (1, 1))

    record_property("places_ms", [timed(lambda: system_places(())) for _ in range(7)])
    record_property("files_1000_ms", [timed(ask) for _ in range(7)])
    fill(old=False)
    record_property("fresh_parts_1000_ms", [timed(ask) for _ in range(7)])
    removals = []
    for _ in range(5):
        fill(old=True)
        removals.append(timed(ask))
    record_property("old_parts_1000_ms", removals)
