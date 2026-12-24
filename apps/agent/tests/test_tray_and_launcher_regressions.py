# ruff: noqa: E501 - PowerShell scripts as text
"""Regressions of the Windows tray host, the launcher and the supervisor scripts."""

import os
import subprocess
import sys
import tomllib
import types
from collections.abc import Callable
from pathlib import Path
from unittest.mock import Mock

import pytest

from uniover_agent.adapters import windows_task_identity

from .test_supervisor_guardrails import wait_for
from .test_tray_comes_back import HOST, POWERSHELL

windows_only = pytest.mark.skipif(not POWERSHELL.is_file(), reason="needs Windows PowerShell")

# Takes Read-StateText out of the host script and stops it with the file still open.
HOLD_STATE_OPEN = r"""
$ErrorActionPreference = 'Stop'
$tokens = $null; $errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:T_HOST, [ref]$tokens, [ref]$errors)
$found = $ast.Find({ param($n) ($n -is [System.Management.Automation.Language.FunctionDefinitionAst]) -and ($n.Name -eq 'Read-StateText') }, $true)
$read = 'return $reader.ReadToEnd()'
if ($null -eq $found -or -not $found.Extent.Text.Contains($read)) { throw 'state reader not found' }
$hold = 'Set-Content -LiteralPath $env:T_OPEN -Value 1; ' +
    'for ($i = 0; $i -lt 600 -and -not (Test-Path -LiteralPath $env:T_GO); $i++) { Start-Sleep -Milliseconds 50 }; '
Invoke-Expression $found.Extent.Text.Replace($read, $hold + $read)
[Console]::Out.Write((Read-StateText $env:T_STATE))
"""


@windows_only
def test_the_tray_host_reads_the_state_without_pinning_the_file_name(tmp_path: Path) -> None:
    """PR #341: the host reads with delete sharing, so the open state can be moved out of the way.

    Replacing over the open file is still refused by Windows; the writer's retry covers that.
    """
    state, new = tmp_path / "state.json", tmp_path / "state.new"
    state.write_text('{"code": "old"}', encoding="utf-8")
    new.write_text('{"code": "new"}', encoding="utf-8")
    script = tmp_path / "hold.ps1"
    script.write_text(HOLD_STATE_OPEN, encoding="ascii")
    opened, go = tmp_path / "opened", tmp_path / "go"
    reader = subprocess.Popen(  # noqa: S603 - fixed executable and a script written by this test
        [str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
        env=os.environ
        | {"T_HOST": str(HOST), "T_STATE": str(state), "T_OPEN": str(opened), "T_GO": str(go)},
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    try:
        assert wait_for(lambda: opened.exists() or reader.poll() is not None, 30)
        assert opened.exists(), reader.communicate()[1]
        os.replace(state, tmp_path / "state.old")
        os.replace(new, state)
    finally:
        go.touch()
        output, errors = reader.communicate(timeout=30)

    assert reader.returncode == 0, errors
    assert output == '{"code": "old"}'
    assert state.read_text(encoding="utf-8") == '{"code": "new"}'


def test_every_read_of_the_state_in_the_tray_host_goes_through_the_shared_reader() -> None:
    """PR #341: both the first read and the timer read must share the file the same way."""
    script = HOST.read_text(encoding="ascii")

    assert "ReadAllText($StatePath" not in script
    assert script.count("Read-StateText $StatePath") == 2


def test_an_unreadable_startup_manifest_falls_back_to_the_product_name(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """PR #308: the fallback must not bring back the old startup entry and task names."""

    def unreadable(_text: str) -> object:
        raise ValueError("truncated manifest")

    monkeypatch.setattr("uniover_agent.adapters.windows_task_identity.json.loads", unreadable)

    assert windows_task_identity._startup_names() == ("uniover", "uniover")


@windows_only
def test_a_bad_vpn_range_does_not_stop_the_tray(monkeypatch: pytest.MonkeyPatch) -> None:
    from uniover_agent.adapters import tray  # noqa: PLC0415 - requires a display outside Windows

    seen: dict[str, str] = {}

    class StopError(Exception):
        pass

    def fake_controller(env: object) -> None:
        seen["site"] = env.site_url  # type: ignore[attr-defined]
        raise StopError

    monkeypatch.setenv("UNIOVER_PC_DIRECT_EXTRA_RANGES", "8.8.8.0/24")
    monkeypatch.setattr(tray, "TrayController", fake_controller)
    with pytest.raises(StopError):
        tray._show(Path("."), Mock(), Mock())
    assert seen["site"] == tray.DEFAULT_SITE


@windows_only
@pytest.mark.parametrize(
    "error",
    [tomllib.TOMLDecodeError("bad", "x", 0), UnicodeDecodeError("utf-8", b"\xff", 0, 1, "bad")],
)
def test_an_unreadable_agent_toml_does_not_stop_the_tray(
    monkeypatch: pytest.MonkeyPatch, error: Exception
) -> None:
    from uniover_agent.adapters import tray  # noqa: PLC0415 - requires a display outside Windows

    seen: dict[str, str] = {}

    class StopError(Exception):
        pass

    def broken_settings() -> None:
        raise error

    def fake_controller(env: object) -> None:
        seen["site"] = env.site_url  # type: ignore[attr-defined]
        raise StopError

    monkeypatch.setattr(tray, "Settings", broken_settings)
    monkeypatch.setattr(tray, "TrayController", fake_controller)
    with pytest.raises(StopError):
        tray._show(Path("."), Mock(), Mock())
    assert seen["site"] == tray.DEFAULT_SITE


class _FakeTrayModule(types.ModuleType):
    """O módulo da bandeja trocado por um de mentira: o pystray precisa de tela."""

    run_tray: Callable[[], int]


def test_a_bad_vpn_range_does_not_stop_the_tray_command(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """Issue #1065: o supervisor roda `uniover-agent tray`; a faixa recusada não apaga o ícone.

    O `main` é o caminho de verdade: a configuração é validada antes do despacho, e era isso que
    fazia o ícone nunca abrir. O módulo da bandeja é trocado aqui dentro para a coleta seguir sem
    tela (o pystray precisa de uma fora do Windows).
    """
    from uniover_agent.main import main  # noqa: PLC0415 - o `conftest` já o importa neste processo

    calls: list[str] = []

    def fake_run_tray() -> int:
        calls.append("tray")
        return 0

    tray = _FakeTrayModule("uniover_agent.adapters.tray")
    tray.run_tray = fake_run_tray
    monkeypatch.setitem(sys.modules, "uniover_agent.adapters.tray", tray)
    monkeypatch.setenv("UNIOVER_PC_DIRECT_EXTRA_RANGES", "8.8.8.0/24")

    logged: list[tuple[str, str | None]] = []
    monkeypatch.setattr(
        "uniover_agent.main.system.configure_logging",
        lambda level, log_file=None: logged.append((level, log_file)),
    )

    assert main(["tray"]) == 0
    assert calls == ["tray"]
    assert logged == [("INFO", os.environ["UNIOVER_LOG_FILE"])]
    assert str(logged[0][1]).endswith("agent.log")
    warning = capsys.readouterr().err
    assert "pc_direct_extra_ranges" in warning
    assert "8.8.8.0/24" not in warning


@pytest.mark.parametrize("content", [b"pc_direct_extra_ranges = [", b"\xff\xfe\x00bad"])
def test_a_broken_agent_toml_does_not_stop_the_tray_command(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    content: bytes,
) -> None:
    """Syntax and encoding errors of agent.toml are a config error too: the tray still opens."""
    from uniover_agent.main import main  # noqa: PLC0415

    calls: list[str] = []

    def fake_run_tray() -> int:
        calls.append("tray")
        return 0

    tray = _FakeTrayModule("uniover_agent.adapters.tray")
    tray.run_tray = fake_run_tray
    monkeypatch.setitem(sys.modules, "uniover_agent.adapters.tray", tray)
    config = tmp_path / "agent.toml"
    config.write_bytes(content)
    monkeypatch.setenv("UNIOVER_CONFIG_FILE", str(config))

    assert main(["tray"]) == 0
    assert calls == ["tray"]
    assert "Aviso" in capsys.readouterr().err


def test_the_tray_does_not_run_inside_the_config_error_handler(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A long-lived tray must not carry the config error as its exception context."""
    from uniover_agent.main import main  # noqa: PLC0415

    active: list[BaseException | None] = []

    def fake_run_tray() -> int:
        active.append(sys.exc_info()[1])
        return 0

    tray = _FakeTrayModule("uniover_agent.adapters.tray")
    tray.run_tray = fake_run_tray
    monkeypatch.setitem(sys.modules, "uniover_agent.adapters.tray", tray)
    monkeypatch.setenv("UNIOVER_PC_DIRECT_EXTRA_RANGES", "8.8.8.0/24")

    assert main(["tray"]) == 0
    assert active == [None]
