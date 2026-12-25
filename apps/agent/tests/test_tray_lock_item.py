"""The lock item outside the controller: the command it runs and the fallback menu."""

import logging
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Literal

import pytest

if sys.platform != "win32":
    pytest.skip("the tray icon only exists on Windows", allow_module_level=True)

from uniover_agent.adapters import tray, tray_icon, windows_service
from uniover_agent.adapters.tray_controller import LOCK_FAILED
from uniover_agent.adapters.update_basics import DRILL_ENV
from uniover_agent.core.tray_model import TrayView

Run = list[tuple[list[str], dict[str, Any]]]


def _command(monkeypatch: pytest.MonkeyPatch, code: int, out: str = "", err: str = "") -> Run:
    runs: Run = []

    def run(args: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        runs.append((args, kwargs))
        return subprocess.CompletedProcess(args, code, out, err)

    monkeypatch.setattr(tray, "run_hidden", run)
    return runs


@pytest.mark.parametrize("state", ["on", "off"])
def test_the_item_runs_the_command_once_with_nothing_but_the_state(
    state: Literal["on", "off"], monkeypatch: pytest.MonkeyPatch
) -> None:
    runs = _command(monkeypatch, 0, "Trava da tela de bloqueio ligada.\n")
    assert tray._switch_lock(state) == ""
    ((args, kwargs),) = runs
    assert args == [
        sys.executable, "-m", "uniover_agent.main", "secure-desktop", f"lock-{state}"
    ]  # fmt: skip
    # Nobody can type into it, and it opens no console.
    assert kwargs["stdin"] == subprocess.DEVNULL


@pytest.mark.parametrize(
    ("code", "out", "err", "said"),
    [
        (9, "O Windows vai pedir.\nNada mudou neste PC.\n", "", "Nada mudou neste PC."),
        (1, "O Windows vai pedir.\n", "motivo\nA trava não mudou.\n", "A trava não mudou."),
        (1, "", "", LOCK_FAILED),
        (1, "", "Traceback (most recent call last):\nOSError: x\n", LOCK_FAILED),
    ],
)
def test_the_last_sentence_of_the_command_is_what_the_tray_says(  # noqa: PLR0913, PLR0917
    code: int,
    out: str,
    err: str,
    said: str,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    _command(monkeypatch, code, out, err)
    assert tray._switch_lock("on") == said
    assert "OSError" not in caplog.text


@pytest.mark.parametrize("state", ["on", "off"])
def test_the_real_command_answers_in_portuguese_without_the_protected_script(
    state: Literal["on", "off"], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Nothing is there to elevate, so the command stops before the request.
    for name in ("ProgramW6432", "ProgramFiles"):
        monkeypatch.setenv(name, str(tmp_path))
    monkeypatch.setenv("UNIOVER_HOME", str(tmp_path))
    said = tray._switch_lock(state)
    assert said.startswith("Não pedi a permissão de administrador: instale ou atualize antes")


@pytest.mark.parametrize(
    ("state", "there"),
    [("running", True), ("stopped", True), ("not_installed", False), ("unknown", False)],
)
def test_the_item_needs_the_service(
    state: str, there: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked: list[str] = []

    def query(name: str) -> str:
        asked.append(name)
        return state

    monkeypatch.setattr(windows_service, "query_state", query)
    assert tray._lock_installed() is there
    assert asked == ["UniOverDesktop"]


def test_the_fallback_menu_shows_the_item_and_sends_what_it_said(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("UNIOVER_HOME", str(tmp_path))
    monkeypatch.setenv(DRILL_ENV, "1")
    monkeypatch.setenv("UNIOVER_TRAY_NATIVE", "0")
    beat: Any = SimpleNamespace(beat=lambda: None, suspend=lambda: None, withdraw=lambda: None)
    recorder: Any = lambda *_: None  # noqa: E731
    views = [
        TrayView("connected", False, "UniOver"),
        *(TrayView("connected", False, "UniOver", lock=step) for step in ("on", "update", "off")),
        TrayView("connected", False, "UniOver"),
    ]
    handled: list[tuple[str, str | None]] = []

    class Controller:
        def refresh(self, announce: bool = True) -> TrayView:
            return views.pop(0)

        def handle(self, action: str, shown: str | None = None) -> None:
            handled.append((action, shown))

    seen: list[list[str]] = []
    threads: list[Callable[[], None]] = []

    class Done(BaseException):
        """Ends the refresh loop."""

    def run(icon: tray_icon.SharpIcon, setup: Callable[[Any], None]) -> None:
        setup(icon)
        with pytest.raises(Done):
            threads[0]()

    def look(icon: tray_icon.SharpIcon) -> None:
        items = [item for item in icon.menu.items if "trava" in str(item.text)]
        seen.append([str(item.text) for item in items])
        for item in items:
            item(icon)

    def thread(target: Callable[[], None], daemon: bool) -> SimpleNamespace:
        threads.append(target)
        return SimpleNamespace(start=lambda: None)

    def sleep(_seconds: float) -> None:
        if not views:
            raise Done

    monkeypatch.setattr(tray, "TrayController", lambda _env: Controller())
    monkeypatch.setattr(tray_icon.SharpIcon, "run", run)
    monkeypatch.setattr(tray_icon.SharpIcon, "visible", False)
    monkeypatch.setattr(tray_icon.SharpIcon, "title", "UniOver")
    monkeypatch.setattr(tray_icon.SharpIcon, "update_menu", look)
    monkeypatch.setattr(tray, "threading", SimpleNamespace(Thread=thread))
    monkeypatch.setattr(tray, "create_tray_wake_event", lambda: None)
    monkeypatch.setattr(tray, "time", SimpleNamespace(sleep=sleep))

    assert tray._show(tmp_path, recorder, beat) == 0
    assert seen == [
        ["Ligar a trava da tela"],
        ["Atualizar a trava da tela"],
        ["Desligar a trava da tela"],
        [],
    ]
    assert handled == [("lock", "on"), ("lock", "update"), ("lock", "off")]
