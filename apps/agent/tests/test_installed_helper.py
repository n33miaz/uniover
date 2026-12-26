"""An installed lock screen helper older than the agent is noticed and the user is told."""

import logging
import shutil
from pathlib import Path

import pytest

from uniover_agent.adapters.installed_helper import (
    HELPER_CHANGE_FILE,
    HELPER_CODE,
    HELPER_SCRIPTS,
    newer_code,
)
from uniover_agent.composition import secure_desktop

AGENT = Path(__file__).parents[1]
WINDOWS_PART = "uniover_agent/adapters/secure_desktop_windows.py"


@pytest.fixture
def app(tmp_path: Path) -> Path:
    """The protected copy, as `install-presence.ps1` leaves it."""
    app = tmp_path / "app"
    for name in HELPER_CODE:
        (app / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(AGENT / "src" / name, app / name)
    (app / "tools").mkdir()
    for name in HELPER_SCRIPTS:
        shutil.copyfile(AGENT / "tools" / name, app / "tools" / name)
    return app


def test_the_copy_of_this_agent_is_up_to_date(app: Path) -> None:
    assert newer_code(AGENT, app) is None


@pytest.mark.parametrize("name", [WINDOWS_PART, "tools/unlock-trust.ps1"])
@pytest.mark.parametrize("gone", [True, False])
def test_a_copy_with_other_code_is_older(app: Path, name: str, gone: bool) -> None:
    if gone:
        (app / name).unlink()
    else:
        (app / name).write_text("# before the fix\n", encoding="utf-8")
    assert newer_code(AGENT, app) is not None


def test_nothing_installed_or_an_unreadable_agent_says_nothing(app: Path, tmp_path: Path) -> None:
    assert newer_code(AGENT, tmp_path / "missing") is None
    assert newer_code(tmp_path / "missing", app) is None


async def test_the_check_leaves_the_note_for_the_tray_and_logs_it_once(
    app: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.WARNING, logger="uniover_agent")
    monkeypatch.setattr(secure_desktop, "agent_source_dir", lambda: AGENT)
    monkeypatch.setattr(secure_desktop, "_installed_app", lambda: app)
    note = tmp_path / "runtime" / HELPER_CHANGE_FILE
    old = (app / WINDOWS_PART).read_bytes()
    (app / WINDOWS_PART).write_bytes(b"# before the fix\n")
    for _ in range(2):
        await secure_desktop.check_helper(note.parent)
    assert note.read_text(encoding="ascii") == newer_code(AGENT, app)
    assert caplog.text.count("uniover-agent secure-desktop install") == 1
    (app / WINDOWS_PART).write_bytes(old)  # installed again
    await secure_desktop.check_helper(note.parent)
    assert not note.exists()


@pytest.mark.parametrize("older", [True, False])
def test_the_status_says_to_install_again(
    older: bool, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(secure_desktop, "_service_state", lambda: "running")
    monkeypatch.setattr(secure_desktop, "_newer_helper", lambda: "a" * 64 if older else None)
    secure_desktop.status()
    assert ("uniover-agent secure-desktop install" in capsys.readouterr().out) is older


async def test_the_watch_checks_the_helper_and_the_lock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked: list[str] = []

    async def helper(_runtime: Path) -> None:
        asked.append("helper")

    async def lock(_runtime: Path) -> None:
        asked.append("lock")

    monkeypatch.setattr(secure_desktop, "check_helper", helper)
    monkeypatch.setattr(secure_desktop, "check_lock", lock)
    await secure_desktop.check_desktop(tmp_path)
    assert asked == ["helper", "lock"]
