"""Starting the real host and falling back when it cannot start."""

import os
import subprocess
import threading
from collections.abc import Callable
from pathlib import Path
from typing import cast

import pytest

from uniover_agent.adapters import tray_host
from uniover_agent.adapters.tray_assets import assets_dir
from uniover_agent.adapters.tray_controller import TrayController
from uniover_agent.adapters.update_basics import DRILL_ENV
from uniover_agent.core.tray_model import TrayView

from .support_tray_host import (
    _VIEW_ID,
    host_clock,  # noqa: F401 - autouse fixture
)
from .test_tray_comes_back import POWERSHELL


def test_missing_host_uses_pystray_without_starting_a_process(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tray_host, "host_script", lambda: tmp_path / "missing.ps1")
    called: list[str] = []
    result = tray_host.run_host(
        tmp_path,
        tmp_path,
        TrayView("connected", False, "uniover: conectado"),
        cast(TrayController, None),  # não é consultado sem script
        lambda _: called.append("stop"),
        lambda _: called.append("notify"),
        lambda *_: called.append("record"),
    )
    assert result is False
    assert called == []


@pytest.mark.skipif(os.name != "nt", reason="host PowerShell do Windows")
def test_host_startup_failure_returns_to_pystray(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(DRILL_ENV, "1")
    incidents: list[str] = []
    result = tray_host.run_host(
        tmp_path,
        tmp_path,  # nao contem o .ico esperado
        TrayView("connected", False, "uniover: conectado"),
        cast(TrayController, None),  # host falha antes de consultar controlador
        lambda _: None,
        lambda _: None,
        lambda kind, *_: incidents.append(kind),
    )
    assert result is False
    assert incidents == ["tray.host_failed"]
    assert not (tmp_path / "runtime" / "tray-host-state.json").exists()


@pytest.mark.skipif(
    os.name != "nt" or os.environ.get("UNIOVER_TRAY_HOST_SMOKE") != "1",
    reason="ensaio visual opt-in no Windows interativo",
)
def test_real_host_opens_and_exits_without_a_console(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(DRILL_ENV, "1")
    alarms: list[str] = []

    class Controller:
        def refresh(self) -> TrayView:
            return TrayView("connected", False, "uniover: conectado")

        def handle(self, action: str, screen_session: str | None = None) -> None:
            alarms.append(action)

    def set_stop(callback: Callable[[], None]) -> None:
        threading.Timer(2.0, callback).start()

    assert tray_host.run_host(
        tmp_path,
        assets_dir(),
        TrayView("connected", False, "uniover: conectado"),
        cast(TrayController, Controller()),  # modelo mínimo de controlador
        set_stop,
        lambda _: None,
        lambda kind, *_: alarms.append(kind),
    )
    assert alarms == []
    assert not (tmp_path / "runtime" / "tray-host-state.json").exists()


@pytest.mark.skipif(
    os.name != "nt" or os.environ.get("UNIOVER_TRAY_HOST_SMOKE") != "1",
    reason="ensaio visual opt-in no Windows interativo",
)
def test_real_host_omits_applied_after_icon_loss_and_registers_again(tmp_path: Path) -> None:
    state = tmp_path / "state.json"
    view = TrayView("connected", False, "Teste da bandeja", screen_session=_VIEW_ID)
    assert tray_host._write_state(state, view, assets_dir())
    host = tray_host.host_script().read_text(encoding="ascii")
    script = tmp_path / "tray-test.ps1"
    # Retira apenas o icone deste teste e simula o WinForms ainda acreditando que ele esta presente.
    tick = "$timer.add_Tick({"
    assert host.count(tick) == 1
    script.write_text(
        host.replace(
            tick,
            """$script:testTick = 0
$timer.add_Tick({
    $script:testTick++
    [Console]::Out.WriteLine("TICK $script:testTick")
    if ($script:testTick -eq 2) {
        $icon.Visible = $false
        $icon.GetType().GetField('visible', $fields).SetValue($icon, $true)
        $icon.GetType().GetField('added', $fields).SetValue($icon, $true)
    }
    if ($script:testTick -eq 4) { $context.ExitThread(); return }
""",
        ),
        encoding="ascii",
    )
    result = subprocess.run(  # noqa: S603 - executavel fixo, script do repositorio
        [
            str(POWERSHELL),
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(script),
            "-StatePath",
            str(state),
            "-Probe",
        ],
        check=False,
        capture_output=True,
        encoding="utf-8",
        timeout=20,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    assert result.returncode == 0, result.stderr
    lines = result.stdout.splitlines()
    assert "READY" in lines
    assert [line for line in lines if line.startswith(("TICK ", "APPLIED "))] == [
        "TICK 1",
        f"APPLIED {_VIEW_ID} 0",
        "TICK 2",
        "TICK 3",
        f"APPLIED {_VIEW_ID} 0",
        "TICK 4",
    ], result
