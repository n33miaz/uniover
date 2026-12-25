"""The wiring of the files: settings, the question at the PC and when they are offered."""

import os
import sys
import time
import tomllib
import uuid
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import pc_approval_prompt
from uniover_agent.adapters.pc_dialog import Dialog
from uniover_agent.adapters.pc_files_store import Limits, PcFilesStore, system_places
from uniover_agent.composition import pc as pc_module
from uniover_agent.composition.connection import API_LISTED_CAPABILITIES
from uniover_agent.composition.pc import FilesApprovalPrompt, FilesReady, PcSetup, files_dialog
from uniover_agent.composition.system import EXIT_OK
from uniover_agent.config import Settings
from uniover_agent.core.pc.files.messages import PC_FILES_CAPABILITY
from uniover_agent.core.pc.files.paths import FileRefusedError, Places
from uniover_agent.main import main

from .support_files import FolderStore
from .test_pc_composition import hello_capabilities
from .test_pc_direct_composition import build

OLDER_API = frozenset({"agent.diagnostics.v1", "pc.rtc.v1"})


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
    assert settings.pc_files_idle_seconds == 40
    assert settings.pc_files_pick_up_seconds == 30


@pytest.mark.parametrize(
    ("settings", "options"),
    [
        (Settings(pc_files=False), {}),
        (Settings(pc_direct=False), {}),
        (Settings(), {"available": False}),
        (Settings(), {"gate": False}),
    ],
)
def test_turned_off_or_without_the_direct_channel_nothing_about_files_exists(
    settings: Settings, options: dict[str, bool]
) -> None:
    built = setup(settings, **options)
    assert built.files is None
    assert PC_FILES_CAPABILITY not in built.capabilities
    assert not [name for name in built.handlers if name.startswith("pc.files.")]


def test_the_capability_waits_for_the_api_even_if_nobody_binds_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(pc_module, "open_own_inbox", lambda _: pytest.fail("opened"))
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


async def test_the_question_is_always_asked_and_is_about_files(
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

    monkeypatch.setattr(pc_module, "show_dialog", show)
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
        monkeypatch.setattr(pc_module, "uses_portuguese", lambda value=portuguese: value)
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


def test_an_api_that_does_not_know_the_capability_never_gets_it() -> None:
    assert PC_FILES_CAPABILITY in API_LISTED_CAPABILITIES


async def test_the_real_hello_offers_the_files_only_to_an_api_that_lists_them(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    store = FolderStore(tmp_path / "inbox")
    monkeypatch.setattr(pc_module, "open_own_inbox", lambda _: store)
    monkeypatch.setattr(pc_module, "runs_privileged", lambda: False)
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

    monkeypatch.setattr(pc_module, "open_own_inbox", open_store)
    monkeypatch.setattr(pc_module, "runs_privileged", lambda: False)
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
