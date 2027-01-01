"""Commands the host sends back to the controller."""

from pathlib import Path
from typing import cast

import pytest

from uniover_agent.adapters import tray_host
from uniover_agent.adapters.tray_controller import TrayController
from uniover_agent.adapters.update_basics import DRILL_ENV
from uniover_agent.core.tray_model import TrayView

from .support_tray_host import (
    _FakeHost,
    host_clock,  # noqa: F401 - autouse fixture
)


@pytest.mark.parametrize(
    ("line", "expected"),
    [
        ("ACTION stop_screen " + "a" * 32, [("stop_screen", "a" * 32)]),
        ("ACTION stop_screen ", [("stop_screen", None)]),
        ("ACTION status", [("status", None)]),
        ("ACTION lock update", [("lock", "update")]),
        ("ACTION files off", [("files", "off")]),
        ("ACTION apagar " + "a" * 32, []),
    ],
)
def test_host_commands_reach_the_controller_with_the_viewing_they_name(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    line: str,
    expected: list[tuple[str, str | None]],
) -> None:
    monkeypatch.setenv(DRILL_ENV, "1")
    monkeypatch.setattr(tray_host, "popen_hidden", lambda *_, **__: _FakeHost("READY", line))
    handled: list[tuple[str, str | None]] = []
    view = TrayView("connected", False, "UniOver")

    class Controller:
        def refresh(self) -> TrayView:
            return view

        def handle(self, action: str, screen_session: str | None = None) -> None:
            handled.append((action, screen_session))

    # A saída falsa acaba depois da linha: o host a trata como queda e devolve o controle.
    assert not tray_host.run_host(
        tmp_path,
        tmp_path,
        view,
        cast(TrayController, Controller()),
        lambda _: None,
        lambda _: None,
        lambda *_: None,
    )
    assert handled == expected
