"""Writing the state file while Windows or the host refuses it."""

import json
import os
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any, cast

import pytest

from uniover_agent.adapters import tray_host
from uniover_agent.adapters.tray_controller import TrayController
from uniover_agent.adapters.update_basics import DRILL_ENV
from uniover_agent.core.tray_model import TrayView

from .support_tray_host import (
    _TalkingHost,
    host_clock,  # noqa: F401 - autouse fixture
)


def test_host_state_recovers_when_windows_briefly_locks_the_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    state = tmp_path / "state.json"
    replace = os.replace
    attempts = 0

    def busy_once(source: Path, target: Path) -> None:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise PermissionError("arquivo aberto pelo host")
        replace(source, target)

    monkeypatch.setattr(os, "replace", busy_once)
    view = TrayView("connected", False, "uniover: conectado")
    assert tray_host._write_state(state, view, tmp_path)
    assert attempts == 2
    assert json.loads(state.read_text(encoding="utf-8"))["status"] == "Conectado"


def test_host_state_that_stays_locked_warns_once_without_raising(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    state = tmp_path / "state.json"
    monkeypatch.setattr(os, "replace", _always_locked)
    monkeypatch.setattr("uniover_agent.adapters.tray_host.time.sleep", lambda _: None)
    monkeypatch.setattr(tray_host, "_last_warning", float("-inf"))
    real_write = Path.write_text

    def deny_target(self: Path, *args: Any, **kwargs: Any) -> int:
        if self == state:
            raise PermissionError("negado")
        return real_write(self, *args, **kwargs)

    monkeypatch.setattr(Path, "write_text", deny_target)
    view = TrayView("connected", False, "uniover: conectado")
    recorded: list[tuple[str, str, str]] = []

    with caplog.at_level("WARNING", logger=tray_host.__name__):
        for _ in range(3):
            assert not tray_host._write_state(
                state, view, tmp_path, record=lambda *event: recorded.append(event)
            )

    assert recorded == [("tray.state_write_failed", "warn", "PermissionError")]

    warnings = [record for record in caplog.records if record.levelname == "WARNING"]
    assert len(warnings) == 1
    assert warnings[0].exc_info is None
    assert list(tmp_path.glob("*.new")) == []

    monkeypatch.undo()
    tray_host._write_state(state, view, tmp_path)
    assert json.loads(state.read_text(encoding="utf-8"))["status"] == "Conectado"


def test_denied_swap_falls_back_to_in_place_write_and_is_recorded(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    state = tmp_path / "state.json"
    monkeypatch.setattr(os, "replace", _always_locked)
    monkeypatch.setattr("uniover_agent.adapters.tray_host.time.sleep", lambda _: None)
    recorded: list[tuple[str, str, str]] = []
    view = TrayView("connected", False, "uniover: conectado")

    assert tray_host._write_state(
        state, view, tmp_path, record=lambda *event: recorded.append(event), replace_attempts=2
    )

    assert json.loads(state.read_text(encoding="utf-8"))["status"] == "Conectado"
    assert list(tmp_path.glob("*.new")) == []
    assert recorded == [("tray.state_write_fallback", "warn", "PermissionError")]


def test_failed_in_place_fallback_does_not_raise(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    state = tmp_path / "state.json"
    monkeypatch.setattr(os, "replace", _always_locked)
    monkeypatch.setattr("uniover_agent.adapters.tray_host.time.sleep", lambda _: None)
    monkeypatch.setattr(tray_host, "_last_warning", float("-inf"))
    real = Path.write_text

    def deny_target(self: Path, *args: Any, **kwargs: Any) -> int:
        if self == state:
            raise PermissionError("negado")
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "write_text", deny_target)
    view = TrayView("connected", False, "uniover: conectado")

    assert not tray_host._write_state(state, view, tmp_path)


def _always_locked(source: Path, target: Path) -> None:
    raise PermissionError("[WinError 5] arquivo aberto pelo host")


class _SwapRecorder:
    """Troca de estado falsa: recusa as primeiras gravações que carregam o item vigiado."""

    def __init__(self, field: str, refuse: int) -> None:
        self.field = field
        self.refuse = refuse
        self.attempts: list[tuple[dict[str, str] | None, bool, bool]] = []

    def __call__(  # noqa: PLR0913 - mesma assinatura de `_write_state`
        self,
        path: Path,
        view: TrayView,
        assets: Path,
        *,
        balloon: dict[str, str] | None = None,
        exit_host: bool = False,
        revision: int = 0,
        record: object = None,
    ) -> bool:
        carries = balloon is not None if self.field == "balloon" else exit_host
        ok = not (carries and self.refuse > 0)
        if carries and not ok:
            self.refuse -= 1
        self.attempts.append((balloon, exit_host, ok))
        return ok


def _drive_host(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    swap: _SwapRecorder,
    script: Callable[[Callable[[str, str], bool], Callable[[], None]], Iterator[str]],
) -> None:
    monkeypatch.setenv(DRILL_ENV, "1")
    monkeypatch.setattr(tray_host, "_write_state", swap)
    monkeypatch.setattr(tray_host, "create_tray_wake_event", lambda: None)
    hooks: dict[str, Any] = {}

    def lines() -> Iterator[str]:
        yield "READY\n"
        # O host só entrega os ganchos depois de consumir o READY.
        deadline = time.monotonic() + 5
        while "notify" not in hooks and time.monotonic() < deadline:
            time.sleep(0.005)
        yield from script(hooks["notify"], hooks["stop"])

    monkeypatch.setattr(tray_host, "popen_hidden", lambda *_, **__: _TalkingHost(lines()))
    view = TrayView("connected", False, "UniOver")

    class Controller:
        def refresh(self) -> TrayView:
            return view

        def handle(self, action: str, screen_session: str | None = None) -> None:
            pass

    tray_host.run_host(
        tmp_path,
        tmp_path,
        view,
        cast(TrayController, Controller()),
        lambda stop: hooks.__setitem__("stop", stop),
        lambda notify: hooks.__setitem__("notify", notify) if notify else None,
        lambda *_: None,
    )


def test_a_balloon_survives_a_refused_state_swap(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    swap = _SwapRecorder("balloon", refuse=1)

    def script(notify: Callable[[str, str], bool], stop: Callable[[], None]) -> Iterator[str]:
        notify("mensagem", "titulo")
        yield "TICK\n"
        yield "TICK\n"

    _drive_host(tmp_path, monkeypatch, swap, script)
    delivered = [balloon for balloon, _, ok in swap.attempts if balloon and ok]
    assert delivered == [{"message": "mensagem", "title": "titulo"}]


def test_exit_host_survives_a_refused_state_swap(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    swap = _SwapRecorder("exit", refuse=1)

    def script(notify: Callable[[str, str], bool], stop: Callable[[], None]) -> Iterator[str]:
        stop()
        yield "TICK\n"

    _drive_host(tmp_path, monkeypatch, swap, script)
    assert [ok for _, exit_host, ok in swap.attempts if exit_host] == [False, True]
