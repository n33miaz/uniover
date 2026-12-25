"""The wiring of the files: settings, the question at the PC and when they are offered."""

import tomllib
from pathlib import Path
from typing import Any

import pytest

from uniover_agent.adapters import pc_approval_prompt
from uniover_agent.adapters.pc_dialog import Dialog
from uniover_agent.composition import pc as pc_module
from uniover_agent.composition.pc import FilesApprovalPrompt, FilesReady, PcSetup, files_dialog
from uniover_agent.composition.system import EXIT_OK
from uniover_agent.config import Settings
from uniover_agent.core.pc.files.messages import PC_FILES_CAPABILITY
from uniover_agent.core.pc.files.paths import FileRefusedError
from uniover_agent.main import main

from .support_files import FolderStore
from .test_pc_direct_composition import build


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
